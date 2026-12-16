import { Database as Sqlite } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { maxStepJson } from "./doc/diff";
import { currentVersion, maxStepBytes, type NodeJson } from "./doc/document";
import { Transform } from "prosemirror-transform";
import { docOf } from "./log";
import { readAt, restoreTab } from "./history";
import {
  acceptSteps,
  applyChanges,
  type Caller,
  type Change,
  type Database,
  parseSteps,
  parseWrite,
  readDoc,
} from "./store";

// The document's rules against a real SQLite database built from the migration files the platform
// applies, in bricole.json's order, seed included.
const root = join(import.meta.dir, "..");
const manifest: { migrations: string[] } = JSON.parse(
  readFileSync(join(root, "bricole.json"), "utf8"),
);
const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));

// Fictional actors in the act_ form.
const editor: Caller = {
  kind: "person",
  id: "act_robinokaforfictional2aaaa",
  can: (action) => ["data.read", "data.write", "artifact.publish"].includes(action),
};
const visitor: Caller = { kind: "anonymous", can: (action) => action === "data.read" };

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

const paragraph = (id: string, text: string): NodeJson => ({
  type: "paragraph",
  attrs: { id, align: null },
  content: [{ type: "text", text }],
});
/** A write as POST api/doc takes it: the body through parseWrite, then applyChanges. */
const write = (rev: number | undefined, ...changes: Change[]) => {
  const parsed = parseWrite({ ...(rev === undefined ? {} : { rev }), changes });
  if (!parsed.ok) return parsed;
  return applyChanges(db, editor, parsed.value, new Date("2026-12-04T12:00:00Z"));
};
/** The same, under the id a page gives each write. */
const writeWithId = (id: string, ...changes: Change[]) => {
  const parsed = parseWrite({ id, changes });
  if (!parsed.ok) return parsed;
  return applyChanges(db, editor, parsed.value, new Date("2026-12-04T12:00:00Z"));
};
const doc = () => {
  const result = readDoc(db, visitor);
  if (!result.ok) throw new Error(result.message);
  return result.value;
};

describe("the seed", () => {
  test("opens, stored as v1, in the current shape with a tab and a sub-tab, every block hashed", () => {
    const value = doc();
    expect(value).toMatchObject({ v: currentVersion, rev: 1, lang: "en" });
    expect(value.tabs.map((tab) => [tab.id, tab.parent])).toEqual([
      ["plan", null],
      ["volunteers", "plan"],
    ]);
    expect(value.tabs[0]?.blocks[0]?.h).toMatch(/^[0-9a-z]{7}$/);
    // A share link's visitor reads no act_ ID.
    expect(JSON.stringify(value)).not.toContain("act_");
  });
});

describe("the write path", () => {
  test("replaces a tab's blocks and moves the rev", () => {
    expect(write(1, { op: "content", tab: "plan", blocks: [paragraph("p1", "Hello")] })).toEqual({
      ok: true,
      value: { rev: 2 },
    });
    const plan = doc().tabs.find((tab) => tab.id === "plan");
    expect(plan?.rev).toBe(2);
    expect(plan?.blocks.map((block) => block.node)).toEqual([paragraph("p1", "Hello")]);
    expect(doc().tabs.find((tab) => tab.id === "volunteers")?.rev).toBe(1);
  });

  test("lands a whole-tab write on the tab as it is, as steps in its log", () => {
    write(1, { op: "content", tab: "plan", blocks: [paragraph("p1", "First")] });
    expect(write(2, { op: "content", tab: "plan", blocks: [paragraph("p1", "Second")] })).toEqual({
      ok: true,
      value: { rev: 3 },
    });
    expect(doc().tabs[0]?.blocks[0]?.node.content?.[0]?.text).toBe("Second");
    expect(doc().tabs[0]?.version).toBeGreaterThanOrEqual(2);
  });

  test("refuses a reader's write", () => {
    const refused = applyChanges(
      db,
      visitor,
      { changes: [{ op: "settings", wide: true }] },
      new Date(),
    );
    expect(refused).toMatchObject({ ok: false, error: "forbidden" });
  });

  test("is all or nothing: one bad change refuses the rest", () => {
    const result = write(
      1,
      { op: "settings", wide: true },
      { op: "content", tab: "plan", blocks: [{ type: "paragraph", attrs: { id: null } }] },
    );
    expect(result.ok).toBe(false);
    expect(doc()).toMatchObject({ rev: 1, wide: false });
  });

  test("keeps block ids unique across tabs", () => {
    const volunteers = doc().tabs.find((tab) => tab.id === "volunteers");
    const taken = String(volunteers?.blocks[0]?.node.attrs?.["id"]);
    expect(
      write(1, { op: "content", tab: "plan", blocks: [paragraph(taken, "Copy")] }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("twice"),
    });
    // Moving a block between tabs in one write is fine.
    expect(
      write(
        1,
        { op: "content", tab: "plan", blocks: [paragraph(taken, "Moved here")] },
        { op: "content", tab: "volunteers", blocks: [paragraph("left", "Left behind")] },
      ).ok,
    ).toBe(true);
  });

  test("adds, renames, nests and deletes tabs; sub-tabs of a deleted tab rise to the top", () => {
    expect(
      write(
        1,
        { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
        { op: "content", tab: "budget", blocks: [paragraph("bud1", "Seeds: 120")] },
        { op: "tab", id: "plan", title: "Spring plan" },
      ).ok,
    ).toBe(true);
    expect(write(2, { op: "deleteTab", id: "plan" }).ok).toBe(true);
    const tabs = doc().tabs;
    expect(tabs.map((tab) => [tab.id, tab.parent])).toEqual([
      ["volunteers", null],
      ["budget", null],
    ]);
    // A tab needs its content, and a document keeps one tab.
    expect(write(3, { op: "tab", id: "empty", title: "Empty", sort: "z", parent: null }).ok).toBe(
      false,
    );
    expect(
      write(3, { op: "deleteTab", id: "volunteers" }, { op: "deleteTab", id: "budget" }),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("one tab"),
    });
  });

  test("refuses a sub-tab of a sub-tab", () => {
    expect(write(1, { op: "tab", id: "plan", parent: "volunteers" }).ok).toBe(false);
  });

  test("changes settings", () => {
    expect(write(1, { op: "settings", lang: "fr-CA", textFont: "serif", wide: true }).ok).toBe(
      true,
    );
    expect(doc()).toMatchObject({
      lang: "fr-CA",
      textFont: "serif",
      headingFont: "funnel",
      wide: true,
    });
  });

  test("parses a body for form only", () => {
    expect(parseWrite({ changes: [] }).ok).toBe(false);
    expect(parseWrite({ rev: 1, changes: [{ op: "rewrite" }] }).ok).toBe(false);
    expect(parseWrite({ rev: 1, changes: [{ op: "settings", textFont: "comic" }] }).ok).toBe(false);
    expect(parseWrite({ rev: 1, changes: [{ op: "settings", wide: true }] }).ok).toBe(true);
  });
});

const cell = (text: string, attrs: Record<string, unknown> = {}): NodeJson => ({
  type: "table_cell",
  attrs: { colspan: 1, rowspan: 1, colwidth: null, background: null, align: null, ...attrs },
  content: [paragraph(`c${text}`, text)],
});
const table = (...rows: NodeJson[][]): NodeJson => ({
  type: "table",
  attrs: { id: "t1", width: "normal" },
  content: rows.map((content) => ({ type: "table_row", content })),
});
const nestedList: NodeJson = {
  type: "bullet_list",
  attrs: { id: "list1" },
  content: [
    {
      type: "list_item",
      attrs: { id: "item1", checked: null },
      content: [paragraph("nested1", "Bring gloves")],
    },
  ],
};
/** The steps a page would post to put `blocks` at the start of `tab`. */
const prepending = (tab: string, blocks: NodeJson[]) => {
  const found = doc().tabs.find((each) => each.id === tab);
  if (found === undefined) throw new Error(`No tab ${tab}.`);
  const before = docOf(found.blocks.map((block) => block.node));
  const tr = new Transform(before).insert(0, docOf(blocks).content);
  const post = {
    tab,
    version: found.version,
    steps: tr.steps.map((step) => step.toJSON()),
    client: "page-fictional1",
  };
  return () => acceptSteps(db, editor, post, new Date("2026-12-04T12:00:00Z"));
};
const prepend = (tab: string, blocks: NodeJson[]) => prepending(tab, blocks)();

const content = (block: NodeJson) =>
  write(doc().rev, { op: "content", tab: "plan", blocks: [block] });

describe("what every write path refuses", () => {
  test("a nested block id already used in another tab", () => {
    expect(write(1, { op: "content", tab: "volunteers", blocks: [nestedList] }).ok).toBe(true);
    // A whole-tab write, a step post and a restore all see the id inside the other tab's list.
    expect(
      write(2, { op: "content", tab: "plan", blocks: [paragraph("nested1", "Copy")] }),
    ).toMatchObject({ ok: false, message: expect.stringContaining("nested1 is used twice") });
    expect(prepend("plan", [paragraph("item1", "Copy")])).toMatchObject({
      ok: false,
      message: expect.stringContaining("item1 is used twice"),
    });
    // A new id is fine, by either path.
    expect(prepend("plan", [paragraph("fresh1", "New")]).ok).toBe(true);
  });

  test("a restore never brings back an id another tab took since, however deep", () => {
    expect(write(1, { op: "content", tab: "plan", blocks: [nestedList] }).ok).toBe(true);
    expect(write(2, { op: "content", tab: "plan", blocks: [paragraph("p1", "Later")] }).ok).toBe(
      true,
    );
    expect(write(3, { op: "content", tab: "volunteers", blocks: [nestedList] }).ok).toBe(true);
    expect(restoreTab(db, editor, "plan", 2, new Date()).ok).toBe(true);
    // The document still reads, so every id in it is used once, and the restored list is back.
    const plan = doc()
      .tabs.find((tab) => tab.id === "plan")
      ?.blocks.map((block) => block.node);
    const ids = JSON.stringify(plan).match(/"id":"[^"]+"/g) ?? [];
    expect(ids).toHaveLength(3);
    expect(ids.some((id) => ["list1", "item1", "nested1"].includes(id.slice(6, -1)))).toBe(false);
    expect(JSON.stringify(plan)).toContain("Bring gloves");
  });

  test("a table that is not a rectangle, or whose spans or widths do not hold", () => {
    expect(content(table([cell("a"), cell("b")], [cell("c"), cell("d")])).ok).toBe(true);
    for (const bad of [
      table([cell("a"), cell("b")], [cell("c")]),
      table([cell("a", { colspan: 2 }), cell("b")], [cell("c"), cell("d")]),
      table([cell("a", { rowspan: 3 })], [cell("c")]),
      table([cell("a", { colspan: 0 })]),
      table([cell("a", { colwidth: [120, 80] })]),
      table([cell("a", { colwidth: [-4] })]),
      // A column one cell gives 120 pixels and another none.
      table([cell("a", { colwidth: [120] })], [cell("c")]),
      table([cell("a", { colwidth: [120] })], [cell("c", { colwidth: [80] })]),
    ])
      expect(content(bad)).toMatchObject({ ok: false, error: "invalid-request" });
    expect(doc().rev).toBe(2);
  });

  test("an irregular table stored before the check still reads, and its tab stays writable", () => {
    // A table with a missing cell and a column of two widths, as an earlier release accepted it.
    const irregular = table(
      [cell("a", { colwidth: [120] }), cell("b")],
      [cell("c", { colwidth: [90] })],
    );
    sqlite.run(
      "UPDATE blocks SET id = 't1', node = ? WHERE id = (SELECT id FROM blocks WHERE tab = 'plan' LIMIT 1)",
      [JSON.stringify(irregular)],
    );
    expect(JSON.stringify(doc().tabs[0]?.blocks)).toContain('"id":"t1"');
    // Typing elsewhere in the tab, and a whole-tab write that keeps the table as it is, go through.
    expect(prepend("plan", [paragraph("typed1", "Typed")]).ok).toBe(true);
    const kept = doc().tabs[0]?.blocks.map((block) => block.node) ?? [];
    expect(
      write(doc().rev, { op: "content", tab: "plan", blocks: [...kept, paragraph("p9", "End")] })
        .ok,
    ).toBe(true);
    // A change to the table itself must leave it regular.
    const changed = structuredClone(irregular);
    const first = changed.content?.[0]?.content?.[1]?.content?.[0]?.content?.[0];
    if (first === undefined) throw new Error("fixture");
    first.text = "B";
    expect(content(changed)).toMatchObject({ ok: false, error: "invalid-request" });
  });

  test("anything while the stored document is in a shape newer than this release writes", () => {
    const post = prepending("plan", [paragraph("fresh1", "New")]);
    sqlite.run(`UPDATE document SET v = ${currentVersion + 1}`);
    const newer = {
      ok: false,
      error: "unavailable",
      message: expect.stringContaining(`v${currentVersion + 1}`),
    };
    expect(write(1, { op: "settings", wide: true })).toMatchObject(newer);
    expect(post()).toMatchObject(newer);
    expect(restoreTab(db, editor, "plan", 1, new Date())).toMatchObject(newer);
    expect(sqlite.query("SELECT v, rev, wide FROM document").get()).toEqual({
      v: currentVersion + 1,
      rev: 1,
      wide: 0,
    });
  });
});

describe("whole-content writes", () => {
  test("replace a tab only from the rev it was read at; a stale one is a conflict", () => {
    // A page types into plan after an agent read the document at rev 1.
    expect(prepend("plan", [paragraph("typed1", "Typed meanwhile")]).ok).toBe(true);
    const stale = write(1, { op: "content", tab: "plan", blocks: [paragraph("p1", "Agent")] });
    expect(stale).toMatchObject({ ok: false, error: "conflict" });
    expect(JSON.stringify(doc().tabs[0]?.blocks)).toContain("Typed meanwhile");
    // Read again, write again: accepted. Another tab's change since does not make it stale.
    expect(prepend("volunteers", [paragraph("typed2", "Elsewhere")]).ok).toBe(true);
    expect(
      write(2, { op: "content", tab: "plan", blocks: [paragraph("p1", "Agent")] }),
    ).toMatchObject({ ok: true, value: { rev: 4 } });
    expect(write(9, { op: "settings", wide: true })).toMatchObject({
      ok: false,
      error: "invalid-request",
    });
  });

  test("an S1 body, {rev, changes}, still writes", () => {
    const body = {
      rev: 1,
      changes: [
        { op: "settings", lang: "fr-CA" },
        { op: "tab", id: "plan", title: "Le plan" },
        { op: "content", tab: "plan", blocks: [paragraph("p1", "Bonjour")] },
      ],
    };
    const parsed = parseWrite(body);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(applyChanges(db, editor, parsed.value, new Date()).ok).toBe(true);
    expect(doc()).toMatchObject({ rev: 2, lang: "fr-CA" });
    expect(doc().tabs[0]).toMatchObject({ title: "Le plan", rev: 2 });
    expect(parseWrite({ rev: -1, changes: body.changes }).ok).toBe(false);
  });

  test("a creation posted again under its id changes nothing in the tab it made", () => {
    const creation: Change[] = [
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [paragraph("bud1", "Seeds:")] },
    ];
    expect(writeWithId("wbudgetcreate1", ...creation)).toMatchObject({
      ok: true,
      value: { rev: 2 },
    });
    expect(prepend("budget", [paragraph("bud2", "Tools: 12")]).ok).toBe(true);
    // The first answer was lost; the page sends the same creation again.
    expect(writeWithId("wbudgetcreate1", ...creation)).toEqual({
      ok: true,
      value: { rev: 2, replayed: true },
    });
    expect(JSON.stringify(doc().tabs.find((tab) => tab.id === "budget")?.blocks)).toContain(
      "Tools: 12",
    );
  });

  test("a deletion posted again is done already", () => {
    expect(write(undefined, { op: "deleteTab", id: "volunteers" }).ok).toBe(true);
    expect(write(undefined, { op: "deleteTab", id: "volunteers" }).ok).toBe(true);
    expect(doc().tabs.map((tab) => tab.id)).toEqual(["plan"]);
  });

  test("a creation posted again without an id is refused and changes nothing", () => {
    const creation: Change[] = [
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [paragraph("bud1", "Seeds:")] },
      { op: "tab", id: "budget", title: "First rename" },
    ];
    expect(write(undefined, ...creation).ok).toBe(true);
    expect(
      write(undefined, { op: "tab", id: "budget", title: "Costs", sort: "b", parent: "plan" }).ok,
    ).toBe(true);
    // Nothing tells this from a new write: its content names no rev, so it is refused whole.
    expect(write(undefined, ...creation)).toMatchObject({ ok: false, error: "conflict" });
    expect(doc().tabs.find((tab) => tab.id === "budget")).toMatchObject({
      title: "Costs",
      sort: "b",
      parent: "plan",
    });
  });

  test("a write sent again under its id is a full no-op", () => {
    const batch = {
      id: "wcreatebudget01",
      changes: [
        { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
        { op: "content", tab: "budget", blocks: [paragraph("bud1", "Seeds:")] },
        { op: "tab", id: "budget", title: "First rename" },
      ] satisfies Change[],
    };
    const post = () => {
      const parsed = parseWrite(JSON.parse(JSON.stringify(batch)));
      if (!parsed.ok) return parsed;
      return applyChanges(db, editor, parsed.value, new Date("2026-12-04T13:00:00Z"));
    };
    expect(post()).toMatchObject({ ok: true, value: { rev: 2 } });
    expect(write(undefined, { op: "tab", id: "budget", title: "Newer rename" }).ok).toBe(true);
    const before = doc();
    expect(post()).toEqual({ ok: true, value: { rev: 2, replayed: true } });
    expect(doc()).toEqual(before);
    expect(doc().tabs.find((tab) => tab.id === "budget")?.title).toBe("Newer rename");
    // Even once the tab it made is deleted, the same write again is done, not refused.
    expect(write(undefined, { op: "deleteTab", id: "budget" }).ok).toBe(true);
    expect(post()).toMatchObject({ ok: true, value: { replayed: true } });
    expect(doc().tabs.map((tab) => tab.id)).toEqual(["plan", "volunteers"]);
  });

  test("a write with an id replaces an existing tab's content only with a rev", () => {
    const parsed = parseWrite({
      id: "wcontentplan01",
      changes: [{ op: "content", tab: "plan", blocks: [paragraph("p1", "Gone?")] }],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(applyChanges(db, editor, parsed.value, new Date()).ok).toBe(false);
    expect(parseWrite({ id: "no", changes: [{ op: "settings", wide: true }] }).ok).toBe(false);
  });

  test("a tab larger than a row holds stays writable, and its history reads", () => {
    // An S1 tab: blocks written before the log, so it has no snapshot yet. 140 blocks of about
    // 60 KB each, 8.4 MB in all: past the platform's 2 MB (assumed) and 8 MB (documented) a row.
    sqlite.run("DELETE FROM blocks WHERE tab = 'plan'");
    const insert = sqlite.prepare(
      "INSERT INTO blocks (id, tab, position, node) VALUES (?, 'plan', ?, ?)",
    );
    const big: NodeJson[] = [];
    for (let at = 0; at < 140; at++) {
      const node = paragraph(`big${at}`, `${at} ${"x".repeat(60_000)}`);
      big.push(node);
      insert.run(`big${at}`, at, JSON.stringify(node));
    }
    const typed = prepend("plan", [paragraph("typed1", "On top")]);
    expect(typed).toMatchObject({ ok: true, value: { rev: 2 } });
    const largest = sqlite
      .query(
        "SELECT max(n) AS n FROM (SELECT length(CAST(blocks AS BLOB)) AS n FROM snapshots UNION ALL SELECT length(CAST(node AS BLOB)) FROM snapshot_blocks)",
      )
      .get() as { n: number };
    expect(largest.n).toBeLessThan(64 * 1024);
    const before = readAt(db, visitor, 1, "plan");
    if (!before.ok) throw new Error(before.message);
    expect(before.value.tabs[0]?.blocks.map((block) => block.node)).toEqual(big);
    expect(doc().tabs.find((tab) => tab.id === "plan")?.blocks).toHaveLength(141);
  });

  test("a whole-tab write that changes a large tab's first and last block keeps each step to a block", () => {
    // 140 blocks of about 60 KB, 8.4 MB in all: one step from the first block to the last would
    // pass the platform's 2 MB (assumed) and 8 MB (documented) a row.
    sqlite.run("DELETE FROM blocks WHERE tab = 'plan'");
    const insert = sqlite.prepare(
      "INSERT INTO blocks (id, tab, position, node) VALUES (?, 'plan', ?, ?)",
    );
    const big: NodeJson[] = [];
    for (let at = 0; at < 140; at++) {
      const node = paragraph(`big${at}`, `${at} ${"x".repeat(60_000)}`);
      big.push(node);
      insert.run(`big${at}`, at, JSON.stringify(node));
    }
    const next = big.map((node, at) =>
      at === 0 || at === 139 ? paragraph(`big${at}`, `${at} changed ${"y".repeat(60_000)}`) : node,
    );
    expect(write(1, { op: "content", tab: "plan", blocks: next })).toEqual({
      ok: true,
      value: { rev: 2 },
    });
    const largest = sqlite
      .query("SELECT max(length(CAST(step AS BLOB))) AS n FROM steps")
      .get() as { n: number };
    expect(largest.n).toBeLessThanOrEqual(maxStepJson);
    expect(
      doc()
        .tabs.find((tab) => tab.id === "plan")
        ?.blocks.map((block) => block.node),
    ).toEqual(next);
    // An agent's rewrite under all new ids: every block goes and every block comes.
    const rewritten = big.map((_, at) => paragraph(`new${at}`, `${at} new ${"z".repeat(60_000)}`));
    expect(write(2, { op: "content", tab: "plan", blocks: rewritten })).toEqual({
      ok: true,
      value: { rev: 3 },
    });
    const after = sqlite.query("SELECT max(length(CAST(step AS BLOB))) AS n FROM steps").get() as {
      n: number;
    };
    expect(after.n).toBeLessThanOrEqual(maxStepJson);
    expect(
      doc()
        .tabs.find((tab) => tab.id === "plan")
        ?.blocks.map((block) => block.node),
    ).toEqual(rewritten);
    const at1 = readAt(db, visitor, 1, "plan");
    const at2 = readAt(db, visitor, 2, "plan");
    if (!at1.ok || !at2.ok) throw new Error("History does not read.");
    expect(at1.value.tabs[0]?.blocks.map((block) => block.node)).toEqual(big);
    expect(at2.value.tabs[0]?.blocks.map((block) => block.node)).toEqual(next);
  });
});

describe("the log's shape", () => {
  test("each step and snapshot names the shape it was written in; a newer one does not replay", () => {
    expect(prepend("plan", [paragraph("typed1", "On top")]).ok).toBe(true);
    expect(prepend("plan", [paragraph("typed2", "Higher")]).ok).toBe(true);
    expect(
      sqlite.query("SELECT DISTINCT v FROM steps UNION SELECT DISTINCT v FROM snapshots").all(),
    ).toEqual([{ v: currentVersion }]);
    expect(sqlite.query("SELECT v FROM document").get()).toEqual({ v: currentVersion });
    expect(readAt(db, visitor, 2, "plan").ok).toBe(true);
    // A step a newer release wrote, before a rollback: history stops short of it.
    sqlite.run(`UPDATE steps SET v = ${currentVersion + 1} WHERE rev = 3`);
    expect(readAt(db, visitor, 3, "plan")).toMatchObject({ ok: false });
    expect(readAt(db, visitor, 2, "plan").ok).toBe(true);
  });
});

test("bricole.json lists drizzle-kit's SQL in the journal's order, with no transaction", () => {
  const journal: { entries: { idx: number; tag: string }[] } = read("drizzle/meta/_journal.json");
  expect(manifest.migrations).toEqual(
    journal.entries.toSorted((a, b) => a.idx - b.idx).map((entry) => `drizzle/${entry.tag}.sql`),
  );
  for (const path of manifest.migrations) {
    const sql = readFileSync(join(root, path), "utf8");
    expect(sql).not.toMatch(/\b(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/i);
    expect(sql).not.toMatch(/__new_/);
  }
});

describe("step posts", () => {
  test("are checked once, as the whole post leaves the tab: an id doubled midway is fine", () => {
    const plan = doc().tabs.find((tab) => tab.id === "plan");
    if (plan === undefined) throw new Error("No plan.");
    const before = docOf(plan.blocks.map((block) => block.node));
    const first = before.child(0);
    const taken = String(first.attrs["id"]);
    // As a split does: a copy of the first block, id and all, then the copy's id fixed.
    const tr = new Transform(before).insert(0, first.type.create(first.attrs, first.content));
    tr.setNodeAttribute(0, "id", "fresh1");
    expect(String(tr.doc.child(1).attrs["id"])).toBe(taken);
    const post = parseSteps({
      tab: "plan",
      version: plan.version,
      steps: tr.steps.map((step) => step.toJSON()),
      client: "page-fictional1",
      since: 0,
    });
    if (!post.ok) throw new Error(post.message);
    const { since: _, ...steps } = post.value;
    expect(acceptSteps(db, editor, steps, new Date("2026-12-04T12:00:00Z")).ok).toBe(true);
    expect(doc().tabs.find((tab) => tab.id === "plan")?.blocks[0]?.node.attrs?.["id"]).toBe(
      "fresh1",
    );
  });

  test("are capped by bytes, not count, and a size refusal says so", () => {
    const step = { stepType: "replace", from: 1, to: 1 };
    const body = (count: number) => ({
      tab: "plan",
      version: 0,
      steps: Array.from({ length: count }, () => step),
      client: "page-fictional1",
      since: 0,
    });
    expect(parseSteps(body(5000)).ok).toBe(true);
    const over = Math.ceil(maxStepBytes / JSON.stringify(step).length) + 1;
    expect(parseSteps(body(over))).toMatchObject({ ok: false, error: "too-large" });
  });
});
