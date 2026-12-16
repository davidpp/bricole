import { Database as Sqlite } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Mapping, Step, Transform } from "prosemirror-transform";
import { maxStepJson } from "../doc/diff";
import { fromMarkdown, toMarkdown } from "../doc/markdown";
import { docOf } from "../log";
import { schema } from "../doc/schema";
import { locate } from "./outline";
import { acceptSteps, type Caller, type Database, readDoc } from "../store";
import { answerMcp } from "../server/mcp";
import {
  addRequest,
  closeRequest,
  createDoc as createDocTool,
  editDoc as editDocTool,
  listRequests,
  readDocTool,
  type ToolOutcome,
} from "./store";

// The agent tools against a real SQLite database built from the migrations the platform applies,
// the fictional seed included, as a person's agent and as the people typing in the page.
const root = join(import.meta.dir, "..", "..");
const manifest: { migrations: string[] } = JSON.parse(
  readFileSync(join(root, "bricole.json"), "utf8"),
);

const person = (id: string): Caller => ({
  kind: "person",
  id,
  can: (action) => ["data.read", "data.write", "artifact.publish"].includes(action),
});
// Fictional actors in the act_ form.
const robin = person("act_robinokaforfictional2aaaa");
const sam = person("act_samlindqvistfictional2aaa");
const viewer: Caller = {
  kind: "person",
  id: "act_viewerfictionalperson2aaa",
  can: (action) => action === "data.read",
};

let db: Database;
let sqlite: Sqlite;
beforeEach(() => {
  sqlite = new Sqlite(":memory:");
  for (const path of manifest.migrations)
    for (const statement of readFileSync(join(root, path), "utf8").split(
      "--> statement-breakpoint",
    ))
      sqlite.run(statement);
  db = drizzle(sqlite);
});

const at = new Date("2026-12-04T12:00:00Z");

// Every write names itself; a call that sends opId (even as undefined) keeps what it sent.
let calls = 0;
const named = (args: Record<string, unknown>) =>
  "opId" in args ? args : { ...args, opId: `test-call-${++calls}` };
const createDoc: typeof createDocTool = (on, caller, args, now, me) =>
  createDocTool(on, caller, named(args), now, me);
const editDoc: typeof editDocTool = (on, caller, args, now, me) =>
  editDocTool(on, caller, named(args), now, me);
// oxlint-disable-next-line typescript/no-explicit-any -- tool answers are JSON the tests walk freely
type Value = Record<string, any>;

function ok(outcome: ToolOutcome): Value {
  if (!outcome.ok) throw new Error(`${outcome.refusal.code}: ${outcome.refusal.message}`);
  return outcome.value as Value;
}
function refused(outcome: ToolOutcome): Value {
  if (outcome.ok) throw new Error(`Expected a refusal, got ${JSON.stringify(outcome.value)}`);
  return outcome.refusal as Value;
}

const edit = (args: Value, caller: Caller = robin) => editDoc(db, caller, args, at);
const outline = (args: Value = {}) => ok(readDocTool(db, robin, args));
const leadOf = () => outline()["blocks"][1] as Value;
const rev = () => (sqlite.query("SELECT rev FROM document").get() as { rev: number }).rev;
const stepRows = () => (sqlite.query("SELECT count(*) AS n FROM steps").get() as { n: number }).n;
const plan = () => readDoc(db, robin);
const tabBlocks = (tab: string) => {
  const read = plan();
  if (!read.ok) throw new Error(read.message);
  return read.value.tabs.find((each) => each.id === tab)?.blocks.map((block) => block.node) ?? [];
};
const markdownOf = (tab: string) => toMarkdown(docOf(tabBlocks(tab)));

/** A person typing in the page: steps on the tab's version, as the page posts them. */
function typeAt(caller: Caller, tab: string, change: (tr: Transform) => void) {
  const read = plan();
  if (!read.ok) throw new Error(read.message);
  const now = read.value.tabs.find((each) => each.id === tab);
  if (now === undefined) throw new Error(`no tab ${tab}`);
  const tr = new Transform(docOf(now.blocks.map((block) => block.node)));
  change(tr);
  const posted = acceptSteps(
    db,
    caller,
    {
      tab,
      version: now.version,
      steps: tr.steps.map((step) => step.toJSON()),
      client: "page-fictional-1",
    },
    at,
  );
  if (!posted.ok) throw new Error(posted.message);
  return posted.value.rev;
}

const skeleton = {
  title: "Pantry rota",
  markdown:
    "# Pantry rota\n\nWho stocks the community pantry each week.\n\n<?block s1?>\n\n<?block s2?>\n",
  blocks: {
    s1: { type: "pending", intent: "Schedule: a table of weeks and volunteers" },
    s2: { type: "pending", intent: "Rules: what may be stocked" },
  },
};

describe("the tool list", () => {
  test("tools/list names every tool with the action it needs, without a caller or a database", async () => {
    const response = await answerMcp(
      new Request("http://build.invalid/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      async () => {
        throw new Error("no call");
      },
    );
    const body = (await response.json()) as { result: { tools: Value[] } };
    expect(
      body.result.tools.map((tool) => [tool["name"], tool["_meta"]["bricole/action"]]),
    ).toEqual([
      ["read_doc", "data.read"],
      ["create_doc", "data.write"],
      ["edit_doc", "data.write"],
      ["decide_suggestion", "data.write"],
      ["list_requests", "data.read"],
      ["close_request", "data.write"],
      ["upload_file", "data.write"],
      ["export_doc", "data.read"],
    ]);
  });

  test("a refusal is an error result carrying its code", async () => {
    const response = await answerMcp(
      new Request("http://x/mcp", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "edit_doc", arguments: { ops: [] } },
        }),
      }),
      async (_name, args) => {
        const outcome = editDoc(db, robin, args, at);
        return outcome.ok
          ? { ok: true, value: outcome.value }
          : { ok: false, refusal: outcome.refusal };
      },
    );
    const body = (await response.json()) as { result: Value };
    expect(body.result["isError"]).toBe(true);
    expect(body.result["structuredContent"]["refused"]).toMatchObject({
      code: "bad_request",
      see: "references/refusals.md#bad_request",
    });
  });
});

describe("create_doc", () => {
  test("on the document as published, the skeleton takes the first tab and the starting tabs go", () => {
    const made = ok(createDoc(db, robin, { ...skeleton, opId: "create-pantry-1" }, at));
    expect(made["rev"]).toBe(2);
    expect(made["tab"]).toEqual({ id: "plan", title: "Pantry rota" });
    expect(made["pending"].map((each: Value) => each["intent"])).toEqual([
      "Schedule: a table of weeks and volunteers",
      "Rules: what may be stocked",
    ]);
    const read = outline();
    expect(read["tabs"]).toEqual([{ id: "plan", title: "Pantry rota", parent: null }]);
    expect(read["blocks"].map((block: Value) => block["type"])).toEqual([
      "heading",
      "paragraph",
      "pending",
      "pending",
    ]);
    // The skeleton arrived as steps in the log, like any edit, by the agent's person.
    expect(sqlite.query("SELECT DISTINCT author FROM steps WHERE rev = 2").all()).toEqual([
      { author: robin.kind === "person" ? robin.id : "" },
    ]);
    // The same call again changes nothing and answers its first answer.
    const again = ok(createDoc(db, robin, { ...skeleton, opId: "create-pantry-1" }, at));
    expect(again).toEqual({ ...made, replayed: true });
    expect(rev()).toBe(2);
  });

  test("on a document people wrote in, it is refused unless it starts a new tab", () => {
    typeAt(sam, "plan", (tr) => tr.insert(1, schema.text("Hello ")));
    expect(refused(createDoc(db, robin, skeleton, at))).toMatchObject({ code: "exists" });
    const made = ok(
      createDoc(db, robin, { title: "Minutes", template: "meeting-notes", newTab: true }, at),
    );
    expect(made["pending"]).toHaveLength(4);
    expect(outline()["tabs"].map((tab: Value) => tab["title"])).toEqual([
      "Plan",
      "Volunteers",
      "Minutes",
    ]);
  });

  test("a viewer's agent cannot start it", () => {
    expect(refused(createDoc(db, viewer, skeleton, at))).toMatchObject({ code: "forbidden" });
  });

  test("a <?block key?> with no entry, or an entry never placed, is refused", () => {
    expect(
      refused(createDoc(db, robin, { title: "X", markdown: "# X\n\n<?block s9?>\n" }, at)),
    ).toMatchObject({ code: "bad_request" });
    expect(
      refused(
        createDoc(
          db,
          robin,
          { title: "X", markdown: "# X\n", blocks: { s1: { type: "pending", intent: "Later" } } },
          at,
        ),
      ),
    ).toMatchObject({ code: "bad_request" });
  });
});

describe("filling a skeleton", () => {
  test("a pending block's fill needs no guard, retires its id and lands as steps open pages can apply", () => {
    const made = ok(createDoc(db, robin, skeleton, at));
    const [first] = made["pending"] as Value[];
    const filled = edit({
      ops: [
        {
          op: "replace",
          target: { kind: "blocks", ids: [first?.["id"]] },
          with: {
            as: "markdown",
            content: "## Schedule\n\n| Week | Volunteer |\n| --- | --- |\n| 1 | Ada |",
          },
        },
      ],
    });
    const value = ok(filled);
    expect(value["rev"]).toBe(3);
    expect(value["ops"][0]["wrote"].map((block: Value) => block["type"])).toEqual([
      "heading",
      "table",
    ]);
    expect(value["ops"][0]["removed"]).toEqual([first?.["id"]]);
    expect(value["pending"]).toHaveLength(1);
    // One tab changed alone: the live event carries its steps.
    if (!filled.ok) throw new Error("refused");
    expect(filled.post).toMatchObject({ tab: "plan", version: expect.any(Number) });
    expect(filled.post?.steps.length).toBeGreaterThan(0);
    expect(markdownOf("plan")).toMatch(/\| 1 +\| Ada +\|/);
    expect(markdownOf("plan")).toContain("## Schedule");
  });
});

describe("guards", () => {
  test("a whole-block replace without guards is refused; with its h and the read's rev it lands", () => {
    ok(createDoc(db, robin, skeleton, at));
    const read = outline();
    const block = read["blocks"][1] as Value;
    const target = { kind: "blocks", ids: [block["id"]] };
    const replace = (extra: Value) =>
      edit({
        ops: [
          {
            op: "replace",
            target,
            with: { as: "text", content: "Who stocks the pantry, week by week." },
            ...extra,
          },
        ],
      });
    expect(refused(replace({}))).toMatchObject({ code: "missing_guard", op: 0 });
    expect(refused(replace({ ifHash: "0000000" }))).toMatchObject({ code: "guard_mismatch" });
    expect(refused(replace({ ifHash: block["h"] }))).toMatchObject({ code: "missing_guard" });
    const landed = ok(replace({ ifHash: block["h"], ifRev: read["rev"] }));
    expect(landed["ops"][0]["wrote"][0]).toMatchObject({
      id: block["id"],
      text: "Who stocks the pantry, week by week.",
    });
  });

  test("someone's edit after the read refuses the old guard and shows the block as it stands", () => {
    ok(createDoc(db, robin, skeleton, at));
    const read = outline();
    const block = read["blocks"][1] as Value;
    typeAt(sam, "plan", (tr) => {
      const found = docOf(tabBlocks("plan"));
      let pos = 0;
      found.forEach((node, offset) => {
        if (node.attrs["id"] === block["id"]) pos = offset + 1;
      });
      tr.insert(pos, schema.text("Sam: "));
    });
    const outcome = refused(
      edit({
        ops: [
          {
            op: "delete",
            target: { kind: "blocks", ids: [block["id"]] },
            ifHash: block["h"],
            ifRev: read["rev"],
          },
        ],
      }),
    );
    expect(outcome).toMatchObject({
      code: "guard_mismatch",
      data: { block: block["id"], now: { text: expect.stringContaining("Sam: ") } },
    });
    // ifRev alone, or force alone, cannot overwrite words someone else wrote last.
    expect(
      refused(
        edit({
          ops: [{ op: "delete", target: { kind: "blocks", ids: [block["id"]] }, ifRev: rev() }],
        }),
      ),
    ).toMatchObject({ code: "rev_alone" });
    expect(
      refused(
        edit({
          ops: [{ op: "delete", target: { kind: "blocks", ids: [block["id"]] }, force: true }],
        }),
      ),
    ).toMatchObject({ code: "force_over_another" });
    // With the guards the refusal hands back, it lands.
    expect(
      ok(
        edit({
          ops: [
            {
              op: "delete",
              target: { kind: "blocks", ids: [block["id"]] },
              ifHash: outcome["data"]["h"],
              ifRev: outcome["data"]["rev"],
            },
          ],
        }),
      )["ops"][0]["removed"],
    ).toEqual([block["id"]]);
  });

  test("force over a block only the caller changed lands", () => {
    ok(createDoc(db, robin, skeleton, at));
    const block = leadOf();
    ok(
      edit({
        ops: [
          {
            op: "replace",
            target: { kind: "find", text: "community" },
            with: { as: "text", content: "shared" },
          },
        ],
      }),
    );
    expect(
      ok(
        edit({
          ops: [
            {
              op: "replace",
              target: { kind: "blocks", ids: [block["id"]] },
              with: { as: "text", content: "Forced." },
              force: true,
            },
          ],
        }),
      )["rev"],
    ).toBe(4);
  });

  test("a call is all or nothing: a refused op leaves the earlier ones unwritten", () => {
    ok(createDoc(db, robin, skeleton, at));
    const before = rev();
    const outcome = refused(
      edit({
        ops: [
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: { as: "markdown", content: "Kept?" },
          },
          {
            op: "replace",
            target: { kind: "find", text: "not in the doc" },
            with: { as: "text", content: "x" },
          },
        ],
      }),
    );
    expect(outcome).toMatchObject({ code: "find_none", op: 1 });
    expect(rev()).toBe(before);
    expect(markdownOf("plan")).not.toContain("Kept?");
  });
});

describe("ops", () => {
  beforeEach(() => {
    ok(
      createDoc(
        db,
        robin,
        {
          title: "Pantry rota",
          markdown:
            "# Pantry rota\n\nStock rice and beans. Rice first.\n\n## Rules\n\nNo glass.\n\n## Later\n\nEnd.\n\n| Week | Volunteer |\n| --- | --- |\n| 1 | Ada |\n| 2 | Ben |\n",
        },
        at,
      ),
    );
  });

  test("quoted words: one place, nth, every place, none, crowded", () => {
    expect(
      refused(
        edit({
          ops: [
            {
              op: "replace",
              target: { kind: "find", text: "Rice", caseSensitive: false },
              with: { as: "text", content: "Oats" },
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "crowded", data: { total: 2 } });
    ok(
      edit({
        ops: [
          {
            op: "replace",
            target: { kind: "find", text: "Rice", nth: 1 },
            with: { as: "text", content: "Oats" },
          },
        ],
      }),
    );
    expect(markdownOf("plan")).toContain("Stock rice and beans. Oats first.");
    ok(
      edit({
        ops: [{ op: "format", target: { kind: "find", text: "beans" }, add: [{ type: "bold" }] }],
      }),
    );
    expect(markdownOf("plan")).toContain("**beans**");
    const all = ok(
      edit({
        ops: [
          {
            op: "delete",
            target: {
              kind: "find",
              text: "n",
              allowMultiple: true,
              within: { kind: "blocks", ids: [outline()["blocks"][1]["id"]] },
            },
          },
        ],
      }),
    );
    expect(all["ops"][0]["places"]).toBe(2);
    expect(
      refused(
        edit({
          ops: [
            {
              op: "replace",
              target: { kind: "find", text: "Rice", nth: 3 },
              with: { as: "text", content: "x" },
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "find_none" });
  });

  test("insert at the end of a heading's section, at the root, after a block, with a lid the next op names", () => {
    const rules = outline()["blocks"].find((block: Value) => block["text"] === "Rules");
    ok(
      edit({
        ops: [
          {
            op: "insert",
            target: { kind: "blocks", ids: [rules["id"]] },
            side: "end",
            source: { as: "markdown", content: "- No open jars" },
            lid: "jars",
          },
          { op: "set", target: { kind: "blocks", ids: ["$lid:jars"] }, attrs: { kind: "check" } },
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: { as: "text", content: "Signed, the committee." },
          },
        ],
      }),
    );
    const text = markdownOf("plan");
    expect(text).toContain("No glass.\n\n- [ ] No open jars\n\n## Later");
    expect(text.trimEnd().endsWith("Signed, the committee.")).toBe(true);
  });

  test("an insert of more than a row goes in steps of about a block each", () => {
    // 40 paragraphs of about 60 KB, 2.4 MB of Markdown in one op.
    const content = Array.from({ length: 40 }, (_, n) => `${n} ${"m".repeat(60_000)}`).join("\n\n");
    ok(
      edit({
        ops: [
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: { as: "markdown", content },
          },
        ],
      }),
    );
    const largest = sqlite
      .query("SELECT max(length(CAST(step AS BLOB))) AS n FROM steps")
      .get() as { n: number };
    expect(largest.n).toBeLessThanOrEqual(maxStepJson);
    expect(markdownOf("plan")).toContain(`39 ${"m".repeat(60_000)}`);
  });

  test("a block past a row made by one op and removed by the next is refused, not stored", () => {
    const was = rev();
    const rows = stepRows();
    expect(
      refused(
        edit({
          ops: [
            {
              op: "insert",
              target: { kind: "root" },
              side: "end",
              lid: "huge",
              source: { as: "text", content: "h".repeat(maxStepJson) },
            },
            {
              op: "insert",
              target: { kind: "root" },
              side: "end",
              source: { as: "text", content: "Kept." },
            },
            { op: "delete", target: { kind: "blocks", ids: ["$lid:huge"] }, force: true },
          ],
        }),
      ),
    ).toMatchObject({ code: "too_large" });
    expect(rev()).toBe(was);
    expect(stepRows()).toBe(rows);
  });

  test("a short id or an unknown lid is refused", () => {
    expect(
      refused(
        edit({ ops: [{ op: "delete", target: { kind: "blocks", ids: [".12"] }, force: true }] }),
      ),
    ).toMatchObject({ code: "relative_id" });
    expect(
      refused(
        edit({
          ops: [{ op: "delete", target: { kind: "blocks", ids: ["$lid:nope"] }, force: true }],
        }),
      ),
    ).toMatchObject({ code: "lid_none" });
  });

  test("cells by position, guarded by ifRev; rows and columns", () => {
    const read = outline();
    const table = read["blocks"].find((block: Value) => block["type"] === "table");
    expect(table).toMatchObject({ rows: 3, cols: 2, header: ["Week", "Volunteer"] });
    const cell = { kind: "cell", table: table["id"], row: -1, col: 1 };
    expect(
      refused(
        edit({ ops: [{ op: "replace", target: cell, with: { as: "text", content: "Cy" } }] }),
      ),
    ).toMatchObject({ code: "missing_guard" });
    expect(
      refused(
        edit({
          ops: [
            {
              op: "replace",
              target: { ...cell, row: 9 },
              ifRev: read["rev"],
              with: { as: "text", content: "Cy" },
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "cell_none", data: { rows: 3, cols: 2 } });
    ok(
      edit({
        ops: [
          { op: "replace", target: cell, ifRev: read["rev"], with: { as: "text", content: "Cy" } },
        ],
      }),
    );
    ok(
      edit({
        ops: [
          {
            op: "insert",
            target: { kind: "row", table: table["id"], row: -1 },
            side: "after",
            cells: ["3", "Dee"],
          },
        ],
      }),
    );
    expect(markdownOf("plan")).toContain("| 3 | Dee |");
    // The table gained a row after that read: a cell by position from it is refused.
    expect(
      refused(
        edit({
          ops: [
            {
              op: "replace",
              target: cell,
              ifRev: read["rev"],
              with: { as: "text", content: "Eve" },
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "guard_mismatch", data: { why: "table_moved", rows: 4 } });
    ok(
      edit({
        ops: [
          {
            op: "insert",
            target: { kind: "column", table: table["id"], col: -1 },
            side: "after",
            cells: ["Shift"],
          },
        ],
      }),
    );
    expect(markdownOf("plan")).toContain("| Week | Volunteer | Shift |");
    ok(
      edit({
        ops: [
          { op: "delete", target: { kind: "column", table: table["id"], col: 2 }, ifRev: rev() },
        ],
      }),
    );
    ok(
      edit({
        ops: [
          {
            op: "set",
            target: { kind: "cell", table: table["id"], row: 0, col: 0 },
            attrs: { background: "green" },
          },
        ],
      }),
    );
  });

  test("move, wrap, unwrap, join and delete; a tab keeps its last block", () => {
    const blocks = outline()["blocks"] as Value[];
    const [title, lead, rules, glass] = blocks;
    ok(
      edit({
        ops: [
          {
            op: "move",
            target: { kind: "blocks", ids: [glass?.["id"]] },
            to: { target: { kind: "blocks", ids: [title?.["id"]] }, side: "after" },
          },
        ],
      }),
    );
    expect(outline()["blocks"][1]["text"]).toBe("No glass.");
    ok(
      edit({
        ops: [
          {
            op: "wrap",
            target: { kind: "blocks", ids: [glass?.["id"], lead?.["id"]] },
            in: { type: "callout", tone: "warning" },
            lid: "box",
          },
        ],
      }),
    );
    expect(markdownOf("plan")).toContain("> [!WARNING]\n> No glass.");
    const box = outline()["blocks"][1];
    ok(edit({ ops: [{ op: "unwrap", target: { kind: "blocks", ids: [box["id"]] } }] }));
    ok(
      edit({
        ops: [{ op: "join", target: { kind: "blocks", ids: [glass?.["id"], lead?.["id"]] } }],
      }),
    );
    expect(markdownOf("plan")).toContain("No glass.Stock rice and beans.");
    expect(
      ok(
        edit({
          ops: [
            {
              op: "set",
              target: { kind: "blocks", ids: [rules?.["id"]] },
              attrs: { heading: null },
            },
          ],
        }),
      )["ops"][0]["wrote"][0],
    ).toMatchObject({ type: "paragraph", id: rules?.["id"] });
    const all = (outline()["blocks"] as Value[]).map((block) => block["id"]);
    expect(
      refused(
        edit({ ops: [{ op: "delete", target: { kind: "blocks", ids: all }, ifRev: rev() }] }),
      ),
    ).toMatchObject({ code: "last_block" });
  });

  test("restore rewinds the tab only when the call names the rev now", () => {
    const start = rev();
    ok(
      edit({
        ops: [
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: { as: "text", content: "Oops." },
          },
        ],
      }),
    );
    expect(refused(edit({ ops: [{ op: "restore", rev: start }] }))).toMatchObject({
      code: "stale_rev",
    });
    ok(edit({ ifRev: rev(), ops: [{ op: "restore", rev: start }] }));
    expect(markdownOf("plan")).not.toContain("Oops.");
  });

  test("addTab makes a tab the next op writes into", () => {
    const made = ok(
      edit({
        ops: [
          { op: "addTab", title: "Sources", lid: "src" },
          {
            op: "insert",
            tab: "$lid:src",
            target: { kind: "root" },
            side: "end",
            source: { as: "markdown", content: "- [Food bank](https://example.org/food)" },
          },
        ],
      }),
    );
    const tab = made["ops"][0]["tab"];
    expect(outline({ tab })["blocks"]).toHaveLength(2);
    expect(outline()["tabs"].map((each: Value) => each["title"])).toEqual([
      "Pantry rota",
      "Sources",
    ]);
  });

  test("the same opId again is a replay, not a second write", () => {
    const call = {
      opId: "fill-once-123",
      ops: [
        {
          op: "insert",
          target: { kind: "root" },
          side: "end",
          source: { as: "text", content: "Once." },
        },
      ],
    };
    const first = ok(edit(call));
    expect(ok(edit(call))).toEqual({ ...first, replayed: true });
    expect(markdownOf("plan").match(/Once\./g)).toHaveLength(1);
  });

  test("a viewer's agent reads and cannot write", () => {
    expect(ok(readDocTool(db, viewer, {}))["blocks"].length).toBeGreaterThan(0);
    expect(
      refused(
        edit(
          {
            ops: [{ op: "insert", target: { kind: "root" }, source: { as: "text", content: "x" } }],
          },
          viewer,
        ),
      ),
    ).toMatchObject({ code: "forbidden" });
  });
});

describe("read_doc", () => {
  test("outline, view, search, since a rev and at a rev; instructions come first", () => {
    ok(
      createDoc(
        db,
        robin,
        {
          title: "Garden",
          markdown:
            "# Garden\n\n> [!AGENT]\n> Write in plain English. Keep dates as YYYY-MM-DD.\n\nWater the beds daily.\n",
        },
        at,
      ),
    );
    const read = outline();
    expect(read["instructions"]).toEqual([
      {
        tab: "plan",
        id: expect.any(String),
        markdown: "> [!AGENT]\n> Write in plain English. Keep dates as YYYY-MM-DD.",
      },
    ]);
    const since = read["rev"];
    const water = read["blocks"][2];
    expect(
      ok(readDocTool(db, robin, { kind: "view", ids: [water["id"]] }))["blocks"][0],
    ).toMatchObject({ markdown: "Water the beds daily.", h: water["h"] });
    expect(ok(readDocTool(db, robin, { kind: "search", text: "beds" }))["hits"]).toEqual([
      {
        tab: "plan",
        block: water["id"],
        top: water["id"],
        start: 10,
        end: 14,
        text: "Water the beds daily.",
      },
    ]);
    ok(
      edit({
        ops: [
          {
            op: "replace",
            target: { kind: "find", text: "daily" },
            with: { as: "text", content: "at dawn" },
          },
        ],
      }),
    );
    const delta = ok(readDocTool(db, robin, { sinceRev: since }));
    expect(delta["tabs"][0]["changed"]).toEqual([
      expect.objectContaining({ id: water["id"], text: "Water the beds at dawn." }),
    ]);
    const old = ok(readDocTool(db, robin, { atRev: since, tab: "plan" }));
    expect(old).toMatchObject({ rev: since, latest: since + 1 });
    expect(old["tabs"][0]["blocks"][2]["text"]).toBe("Water the beds daily.");
  });
});

describe("requests from the page", () => {
  test("a person's request reaches only their own agent, which answers it in place", () => {
    const made = ok(createDoc(db, robin, skeleton, at));
    const pending = made["pending"][1] as Value;
    const asked = ok(
      addRequest(
        db,
        robin,
        {
          kind: "write",
          text: "Rules: what may be stocked",
          tab: "plan",
          block: pending["id"],
          context: { mode: "write", tab: "plan", rev: 2 },
        },
        at,
      ),
    );
    expect(asked).toMatchObject({ kind: "write", state: "open", block: pending["id"] });
    expect(ok(listRequests(db, sam, {}))["requests"]).toEqual([]);
    const mine = ok(listRequests(db, robin, {}))["requests"] as Value[];
    expect(mine).toHaveLength(1);
    expect(mine[0]?.["now"]).toMatchObject({
      type: "pending",
      intent: "Rules: what may be stocked",
    });
    const answered = ok(
      edit({
        answering: asked["id"],
        ops: [
          {
            op: "replace",
            target: { kind: "blocks", ids: [pending["id"]] },
            with: { as: "markdown", content: "## Rules\n\nDry goods only." },
          },
        ],
      }),
    );
    expect(answered["answered"]).toBe(asked["id"]);
    expect(ok(listRequests(db, robin, {}))["requests"]).toEqual([]);
    expect(ok(listRequests(db, robin, { state: "all" }))["requests"][0]).toMatchObject({
      state: "done",
      answeredRev: answered["rev"],
    });
  });

  test("an edit request carries the selection; another person cannot close it", () => {
    ok(createDoc(db, robin, skeleton, at));
    const lead = outline()["blocks"][1] as Value;
    const asked = ok(
      addRequest(
        db,
        robin,
        {
          kind: "edit",
          text: "Make it shorter",
          preset: "shorter",
          tab: "plan",
          block: lead["id"],
          quote: "community pantry",
          start: 15,
          end: 31,
          context: { mode: "write" },
        },
        at,
      ),
    );
    expect(asked).toMatchObject({
      preset: "shorter",
      quote: "community pantry",
      start: 15,
      end: 31,
    });
    expect(refused(closeRequest(db, sam, { id: asked["id"] }, at))).toMatchObject({
      code: "request_none",
    });
    expect(
      ok(
        closeRequest(
          db,
          robin,
          { id: asked["id"], state: "declined", note: "It is short already." },
          at,
        ),
      ),
    ).toEqual({ id: asked["id"], state: "declined" });
    expect(
      refused(
        addRequest(db, viewer, { kind: "write", text: "x", tab: "plan", block: lead["id"] }, at),
      ),
    ).toMatchObject({ code: "forbidden" });
  });
});

describe("Markdown for the new blocks", () => {
  test("a pending block and agent instructions round-trip", () => {
    const source =
      "> [!AGENT]\n> Cite every number.\n\n<!-- pending: Budget: a table of costs -->\n";
    expect(toMarkdown(fromMarkdown(source))).toBe(source);
    const doc = fromMarkdown(source);
    expect([doc.child(0).type.name, doc.child(1).type.name]).toEqual(["instructions", "pending"]);
  });
});

const blocksOf = () => outline()["blocks"] as Value[];
/** Where a block's words start in the tab now, for a person typing into it. */
const inside = (id: string) => {
  const found = locate(docOf(tabBlocks("plan")), id);
  if (found === undefined) throw new Error(`no block ${id}`);
  return found.pos + 1;
};
const insertText = (content: string) => ({
  op: "insert",
  target: { kind: "root" },
  side: "end",
  source: { as: "text", content },
});

// An agent's edit never writes over what a person wrote since its read, and never undoes their
// unsent typing: each case through the real tool handlers on the real store.
describe("concurrent safety", () => {
  beforeEach(() => {
    ok(
      createDoc(
        db,
        robin,
        {
          title: "Pantry rota",
          markdown:
            "# Pantry rota\n\nStock rice and beans.\n\nNo glass jars.\n\nOpen on Saturdays.\n\n- Rice\n- Beans\n\n| Week | Volunteer |\n| --- | --- |\n| 1 | Ada |\n| 2 | Ben |\n",
        },
        at,
      ),
    );
  });

  test("a range replace or delete quotes its words; moved words are found again, changed ones refused", () => {
    const lead = blocksOf()[1] as Value;
    const chars = (start: number, end: number, text?: string) => ({
      kind: "chars",
      block: lead["id"],
      start,
      end,
      ...(text === undefined ? {} : { text }),
    });
    expect(refused(edit({ ops: [{ op: "delete", target: chars(6, 10) }] }))).toMatchObject({
      code: "missing_guard",
      data: { text: "Stock rice and beans." },
    });
    // Sam types in front of the words the agent read at 6 to 10: the quote finds them again.
    typeAt(sam, "plan", (tr) => tr.insert(inside(lead["id"]), schema.text("Please ")));
    ok(
      edit({
        ops: [
          { op: "replace", target: chars(6, 10, "rice"), with: { as: "text", content: "pasta" } },
        ],
      }),
    );
    expect(markdownOf("plan")).toContain("Please Stock pasta and beans.");
    // Words no longer there are refused with the block as it stands, not written over.
    expect(refused(edit({ ops: [{ op: "delete", target: chars(6, 10, "rice") }] }))).toMatchObject({
      code: "guard_mismatch",
      data: { text: "Please Stock pasta and beans." },
    });
    // Words that stand twice, and not where they were read, are refused as crowded.
    typeAt(sam, "plan", (tr) => tr.insert(inside(lead["id"]), schema.text("beans and ")));
    expect(refused(edit({ ops: [{ op: "delete", target: chars(1, 6, "beans") }] }))).toMatchObject({
      code: "crowded",
      data: { places: [{ start: 0 }, { start: 33 }] },
    });
    expect(markdownOf("plan")).toContain("beans and Please Stock pasta and beans.");
  });

  test("a quote that stands twice, overlapping, is refused as crowded, not written at the first", () => {
    const lead = blocksOf()[1] as Value;
    const start = inside(lead["id"]);
    // The agent reads Xaaa; Sam makes it YXaaaa, where aaa stands at 2 and at 3.
    typeAt(sam, "plan", (tr) =>
      tr.replaceWith(start, start + "Stock rice and beans.".length, schema.text("Xaaa")),
    );
    typeAt(sam, "plan", (tr) =>
      tr.insert(start + 4, schema.text("a")).insert(start, schema.text("Y")),
    );
    const target = { kind: "chars", block: lead["id"], start: 1, end: 4, text: "aaa" };
    expect(refused(edit({ ops: [{ op: "delete", target }] }))).toMatchObject({
      code: "crowded",
      data: { total: 2, places: [{ start: 2 }, { start: 3 }] },
    });
    expect(markdownOf("plan")).toContain("YXaaaa");
  });

  test("a batch is logged as a step per change, so a person's unsent typing between them survives", () => {
    const [, lead, glass, open] = blocksOf() as Value[];
    const read = plan();
    if (!read.ok) throw new Error(read.message);
    const version = read.value.tabs[0]?.version as number;
    // Sam types into the middle block; the page has not sent it yet.
    const unsent = new Transform(docOf(tabBlocks("plan")));
    unsent.insert(inside(glass?.["id"]) + 3, schema.text("broken "));
    const edited = edit({
      ops: [
        {
          op: "replace",
          target: { kind: "find", text: "rice" },
          with: { as: "text", content: "pasta" },
        },
        {
          op: "replace",
          target: { kind: "find", text: "Saturdays" },
          with: { as: "text", content: "Sundays" },
        },
      ],
    });
    if (!edited.ok) throw new Error(edited.refusal.message);
    const logged = sqlite
      .query("SELECT step FROM steps WHERE rev = ? ORDER BY version")
      .all(edited.rev as number) as { step: string }[];
    expect(logged).toHaveLength(2);
    expect(edited.post?.steps).toHaveLength(2);
    // The page rebases its step over the agent's, as prosemirror-collab does, and sends it again.
    const mapping = new Mapping(
      (edited.post?.steps ?? []).map((json) => Step.fromJSON(schema, json).getMap()),
    );
    const rebased = unsent.steps.map((step) => step.map(mapping));
    expect(rebased.every((step) => step !== null)).toBe(true);
    const posted = acceptSteps(
      db,
      sam,
      {
        tab: "plan",
        version: version + 2,
        steps: rebased.map((step) => (step as Step).toJSON()),
        client: "page-fictional-2",
      },
      at,
    );
    expect(posted.ok).toBe(true);
    const text = markdownOf("plan");
    expect(text).toContain("Stock pasta and beans.");
    expect(text).toContain("No broken glass jars.");
    expect(text).toContain("Open on Sundays.");
    expect([lead, open].every((block) => block !== undefined)).toBe(true);
  });

  test("force on several blocks is refused when someone else changed any of them last", () => {
    const [, lead, glass] = blocksOf() as Value[];
    typeAt(sam, "plan", (tr) => tr.insert(inside(glass?.["id"]), schema.text("Sam: ")));
    expect(
      refused(
        edit({
          ops: [
            {
              op: "delete",
              target: { kind: "blocks", ids: [lead?.["id"], glass?.["id"]] },
              force: true,
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "force_over_another", data: { block: glass?.["id"] } });
    expect(markdownOf("plan")).toContain("Sam: No glass jars.");
  });

  test("deleting a row or column refuses an ifRev that is not a rev, or one not made yet", () => {
    const table = blocksOf().find((block) => block["type"] === "table") as Value;
    const drop = (ifRev: unknown) =>
      edit({ ops: [{ op: "delete", target: { kind: "row", table: table["id"], row: 1 }, ifRev }] });
    expect(refused(drop(rev() + 5))).toMatchObject({ code: "bad_request" });
    expect(refused(drop(-1))).toMatchObject({ code: "bad_request" });
    expect(refused(drop("2"))).toMatchObject({ code: "bad_request" });
    expect(markdownOf("plan")).toMatch(/\| 1 +\| Ada/);
    ok(drop(rev()));
    expect(markdownOf("plan")).not.toMatch(/\| 1 +\| Ada/);
  });

  test("a block named twice, or a container with what it holds, is refused before anything goes", () => {
    const blocks = blocksOf();
    const lead = blocks[1] as Value;
    const list = blocks.find((block) => block["type"] === "bullet_list") as Value;
    const before = markdownOf("plan");
    expect(
      refused(
        edit({
          ops: [
            {
              op: "delete",
              target: { kind: "blocks", ids: [lead["id"], lead["id"]] },
              force: true,
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "bad_request" });
    expect(
      refused(
        edit({
          ops: [
            {
              op: "delete",
              target: { kind: "blocks", ids: [list["id"], list["items"][0]["id"]] },
              force: true,
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "bad_request", data: { block: list["items"][0]["id"] } });
    expect(markdownOf("plan")).toBe(before);
  });

  test("a match without case keeps the words' own offsets when a letter lowers longer", () => {
    ok(
      edit({
        ops: [
          {
            op: "insert",
            target: { kind: "root" },
            side: "end",
            source: { as: "text", content: "İstanbul and Paris." },
          },
        ],
      }),
    );
    const hits = ok(readDocTool(db, robin, { kind: "search", text: "paris" }))["hits"] as Value[];
    expect(hits[0]).toMatchObject({ start: 13, end: 18, text: "İstanbul and Paris." });
    ok(
      edit({
        ops: [
          {
            op: "replace",
            target: { kind: "find", text: "paris", caseSensitive: false },
            with: { as: "text", content: "Lyon" },
          },
        ],
      }),
    );
    expect(markdownOf("plan")).toContain("İstanbul and Lyon.");
  });

  test("a request already closed is not answered again, and the edit with it does not land", () => {
    const lead = blocksOf()[1] as Value;
    const asked = ok(
      addRequest(
        db,
        robin,
        { kind: "write", text: "More detail", tab: "plan", block: lead["id"], context: {} },
        at,
      ),
    );
    ok(closeRequest(db, robin, { id: asked["id"], state: "declined", note: "Fine as is." }, at));
    const before = rev();
    expect(
      refused(
        edit({
          answering: asked["id"],
          ops: [
            {
              op: "replace",
              target: { kind: "find", text: "rice" },
              with: { as: "text", content: "pasta" },
            },
          ],
        }),
      ),
    ).toMatchObject({ code: "request_none", data: { state: "declined" } });
    expect(rev()).toBe(before);
    expect(refused(closeRequest(db, robin, { id: asked["id"] }, at))).toMatchObject({
      code: "request_none",
    });
    expect(ok(listRequests(db, robin, { state: "all" }))["requests"][0]).toMatchObject({
      state: "declined",
      note: "Fine as is.",
    });
  });

  test("a write needs an opId, and an opId sent again with other arguments is refused", () => {
    expect(refused(edit({ opId: undefined, ops: [insertText("No id.")] }))).toMatchObject({
      code: "bad_request",
    });
    expect(
      refused(createDoc(db, robin, { opId: undefined, title: "X", newTab: true }, at)),
    ).toMatchObject({ code: "bad_request" });
    const first = ok(edit({ opId: "add-line-0001", ops: [insertText("Once.")] }));
    expect(ok(edit({ opId: "add-line-0001", ops: [insertText("Once.")] }))).toEqual({
      ...first,
      replayed: true,
    });
    expect(refused(edit({ opId: "add-line-0001", ops: [insertText("Twice.")] }))).toMatchObject({
      code: "bad_request",
      data: { rev: first["rev"] },
    });
    expect(
      refused(createDoc(db, robin, { opId: "add-line-0001", title: "X", newTab: true }, at)),
    ).toMatchObject({ code: "bad_request" });
    const text = markdownOf("plan");
    expect(text.match(/Once\./g)).toHaveLength(1);
    expect(text).not.toContain("Twice.");
    expect(text).not.toContain("No id.");
  });

  test("closing a request takes write access, even for the person who asked", () => {
    const lead = blocksOf()[1] as Value;
    const asked = ok(
      addRequest(
        db,
        robin,
        { kind: "write", text: "More detail", tab: "plan", block: lead["id"], context: {} },
        at,
      ),
    );
    const readOnly: Caller = {
      kind: "person",
      id: robin.kind === "person" ? robin.id : "",
      can: (action) => action === "data.read",
    };
    expect(refused(closeRequest(db, readOnly, { id: asked["id"] }, at))).toMatchObject({
      code: "forbidden",
    });
    expect(ok(listRequests(db, robin, {}))["requests"]).toHaveLength(1);
  });
});
