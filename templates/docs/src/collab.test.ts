import { Database as Sqlite } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { collab, sendableSteps } from "prosemirror-collab";
import { closeHistory, history, redo, undo } from "prosemirror-history";
import { Fragment, Slice } from "prosemirror-model";
import { EditorState, type Plugin, TextSelection, type Transaction } from "prosemirror-state";
import { diffBlocks, maxStepJson } from "./doc/diff";
import type { NodeJson } from "./doc/document";
import { fromMarkdown, sourceSteps, toMarkdown } from "./doc/markdown";
import { schema } from "./doc/schema";
import { deltaSince, historyOf, readAt, restoreTab } from "./history";
import { snapshotEvery } from "./log";
import { snapshots, steps } from "./schema";
import {
  acceptSteps,
  applyChanges,
  type Caller,
  type Database,
  type LiveEvent,
  liveEvent,
  parseSteps,
  parseWrite,
  readDoc,
  stepsSince,
} from "./store";
import { closeSource, Collab, lostMarkdown, Refused, type Transport } from "./ui/collab";
import { chooseOption } from "./ui/commands";
import { blockIds } from "./ui/plugins";
import { rewrite, setSuggesting } from "./ui/suggesting";

// Two pages editing one document, each with prosemirror-collab and this app's own sync engine,
// against the real store on a SQLite database built from the migrations the platform applies. The
// transport calls the store as src/server/index.ts does; scripts/collab.ts drives the same engine
// over HTTP against a running host.
const root = join(import.meta.dir, "..");
const manifest: { migrations: string[] } = JSON.parse(
  readFileSync(join(root, "bricole.json"), "utf8"),
);

// Fictional actors in the act_ form.
const writer = (id: string): Caller => ({
  kind: "person",
  id,
  can: (action) => ["data.read", "data.write", "artifact.publish"].includes(action),
});
const robin = writer("act_robinokaforfictional2aaaa");
const sam = writer("act_samlindqvistfictional3bbb");
const visitor: Caller = { kind: "anonymous", can: (action) => action === "data.read" };

let db: Database;
let events: LiveEvent[];
const now = new Date("2026-12-04T12:00:00Z");

beforeEach(() => {
  const sqlite = new Sqlite(":memory:");
  for (const path of manifest.migrations)
    for (const statement of readFileSync(join(root, path), "utf8").split(
      "--> statement-breakpoint",
    ))
      sqlite.run(statement);
  db = drizzle(sqlite);
  events = [];
});

function ok<T>(outcome: { ok: true; value: T } | { ok: false; message: string }): T {
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.value;
}

/**
 * The store as the server's routes call it, bodies through the same parsers, with a count of
 * conflicts. Bodies go through JSON as they do over HTTP.
 */
function transport(caller: Caller, conflicts = { count: 0 }): Transport {
  return {
    read: async () => ok(readDoc(db, caller)),
    since: async (rev) => ok(stepsSince(db, caller, rev)),
    postChanges: async (write) => {
      const parsed = parseWrite(JSON.parse(JSON.stringify(write)));
      if (!parsed.ok) throw new Refused(parsed.message, 400);
      const saved = applyChanges(db, caller, parsed.value, now);
      if (!saved.ok) throw new Refused(saved.message, saved.error === "conflict" ? 409 : 400);
      events.push(liveEvent(saved.value.rev));
      return saved.value;
    },
    postSteps: async (body) => {
      const parsed = parseSteps(JSON.parse(JSON.stringify(body)));
      if (!parsed.ok)
        return {
          ok: false,
          status: parsed.error === "too-large" ? 413 : 400,
          message: parsed.message,
        };
      const { since, ...post } = parsed.value;
      const saved = acceptSteps(db, caller, post, now);
      if (saved.ok) events.push(liveEvent(saved.value.rev, post));
      else if (saved.error === "conflict") conflicts.count++;
      else return { ok: false, status: 400, message: saved.message };
      const catchUp = ok(stepsSince(db, caller, since));
      return saved.ok
        ? { ok: true, catchUp }
        : { ok: false, status: 409, message: saved.message, catchUp };
    },
  };
}

function page(
  caller: Caller,
  client: string,
  conflicts?: { count: number },
  wrap = (each: Transport) => each,
  plugins: Plugin[] = [],
) {
  const refused: string[] = [];
  const conflicted: string[] = [];
  const engine = new Collab(
    {
      client,
      transport: wrap(transport(caller, conflicts)),
      make: (blocks, version) =>
        EditorState.create({
          doc: schema.nodeFromJSON({ type: "doc", content: blocks }),
          plugins: [history(), collab({ version, clientID: client }), ...plugins],
        }),
      onRefused: (message) => refused.push(message),
      onConflict: (_tab, ids) => conflicted.push(...ids),
    },
    ok(readDoc(db, caller)),
  );
  /** Types at the end of the tab's first block, as a person would. */
  const type = (tab: string, text: string, block = 0) => {
    const state = engine.states.get(tab);
    if (!state) throw new Error(`No tab ${tab}.`);
    let pos = 0;
    for (let at = 0; at <= block; at++) pos += state.doc.child(at).nodeSize;
    engine.states.set(tab, state.apply(state.tr.insertText(text, pos - 1)));
  };
  const json = (tab: string) => engine.states.get(tab)?.doc.toJSON();
  engine.close(); // No timers in tests: each test sends and catches up by hand.
  /** Types right after the first `after` in the tab's text. */
  const typeAfter = (tab: string, after: string, text: string) => {
    const state = engine.states.get(tab);
    if (!state) throw new Error(`No tab ${tab}.`);
    let at: number | undefined;
    state.doc.descendants((node, pos) => {
      const found = node.isText ? (node.text ?? "").indexOf(after) : -1;
      if (at === undefined && found >= 0) at = pos + found + after.length;
      return at === undefined;
    });
    if (at === undefined) throw new Error(`No ${after} in ${tab}.`);
    engine.states.set(tab, state.apply(state.tr.insertText(text, at)));
  };
  return { engine, type, typeAfter, json, refused, conflicted };
}

/** The largest step row in the log, in bytes. */
const largest = () =>
  Math.max(
    ...db
      .select({ step: steps.step })
      .from(steps)
      .all()
      .map((row) => new TextEncoder().encode(row.step).length),
  );

const serverTab = (tab: string) =>
  ok(readDoc(db, visitor))
    .tabs.find((each) => each.id === tab)
    ?.blocks.map((block) => block.node);
const textOf = (blocks: NodeJson[] | undefined) =>
  JSON.stringify(blocks)
    .match(/"text":"[^"]*"/g)
    ?.join("") ?? "";

const p = (id: string, text: string): NodeJson => ({
  type: "paragraph",
  attrs: { id, align: null },
  content: [{ type: "text", text }],
});

/** Where `word` starts in a state's text. */
function wordAt(state: EditorState, word: string): number {
  let at = -1;
  state.doc.descendants((node, pos) => {
    const found = node.isText ? (node.text ?? "").indexOf(word) : -1;
    if (at < 0 && found >= 0) at = pos + found;
    return at < 0;
  });
  if (at < 0) throw new Error(`No ${word}.`);
  return at;
}

/** Puts b's caret at `word` with bold toggled on, as Cmd-B with nothing selected does. */
function boldCaret(b: ReturnType<typeof page>, word: string) {
  const state = b.engine.states.get("plan")!;
  const caret = wordAt(state, word);
  const tr = state.tr.setSelection(TextSelection.create(state.doc, caret));
  b.engine.states.set("plan", state.apply(tr.setStoredMarks([schema.marks.strong.create()])));
  return caret;
}
const storedMarks = (b: ReturnType<typeof page>) =>
  b.engine.states.get("plan")!.storedMarks?.map((mark) => mark.type.name) ?? null;

/** Sends from both pages in turn and catches both up, until neither has anything to send. */
async function settle(...pages: ReturnType<typeof page>[]) {
  for (let round = 0; round < 10; round++) {
    for (const each of pages) {
      await each.engine.send();
      await each.engine.catchUp();
    }
    if (pages.every((each) => !each.engine.pending)) {
      for (const each of pages) await each.engine.catchUp();
      return;
    }
  }
  throw new Error("The pages did not settle.");
}

describe("two pages editing one tab", () => {
  test("concurrent steps converge, and the stale post is refused and rebased", async () => {
    const conflicts = { count: 0 };
    const a = page(robin, "page-robin-01", conflicts);
    const b = page(sam, "page-sam-0001", conflicts);
    a.type("plan", " Robin was here.");
    b.type("plan", " Sam too.", 1);
    a.type("plan", " Again.");
    await settle(a, b);
    expect(conflicts.count).toBeGreaterThan(0);
    expect(a.json("plan")).toEqual(b.json("plan"));
    expect({ type: "doc", content: serverTab("plan") }).toEqual(a.json("plan"));
    const text = textOf(serverTab("plan"));
    expect(text).toContain("Robin was here. Again.");
    expect(text).toContain("Sam too.");
  });

  test("many interleaved rounds end identical", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    for (let round = 0; round < 30; round++) {
      a.type("plan", `a${round} `, round % 2);
      b.type("plan", `b${round} `, (round + 1) % 2);
      if (round % 2 === 0) await a.engine.send();
      if (round % 3 === 0) await b.engine.send();
    }
    await settle(a, b);
    expect(a.json("plan")).toEqual(b.json("plan"));
    const text = textOf(serverTab("plan"));
    for (let round = 0; round < 30; round++) {
      expect(text).toContain(`a${round} `);
      expect(text).toContain(`b${round} `);
    }
  });

  test("a page that missed events catches up on reconnect, and a skipped rev fetches", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.type("plan", " One.");
    await a.engine.send();
    a.type("plan", " Two.");
    await a.engine.send();
    // b got no event at all; an event two revs ahead is a gap, which reads the steps since.
    const last = events.at(-1);
    expect(last && "steps" in last).toBe(true);
    b.engine.event(last);
    await b.engine.catchUp();
    expect(b.json("plan")).toEqual(a.json("plan"));
    expect(b.engine.rev).toBe(a.engine.rev);
  });

  test("an event right after the page's rev applies its steps without a read", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.type("plan", " Live.");
    await a.engine.send();
    let reads = 0;
    const since = Reflect.get(b.engine, "options").transport.since;
    Reflect.get(b.engine, "options").transport.since = (rev: number) => {
      reads++;
      return since(rev);
    };
    b.engine.event(events.at(-1));
    expect(reads).toBe(0);
    expect(b.json("plan")).toEqual(a.json("plan"));
  });

  test("undo takes back this page's typing, not the other page's", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.type("plan", " Mine.");
    await settle(a, b);
    b.type("plan", " Theirs.");
    await settle(a, b);
    const state = a.engine.states.get("plan");
    if (!state) throw new Error("No plan.");
    let undone = state;
    undo(state, (tr) => {
      undone = state.apply(tr);
    });
    a.engine.states.set("plan", undone);
    await settle(a, b);
    const text = textOf(serverTab("plan"));
    expect(text).not.toContain("Mine.");
    expect(text).toContain("Theirs.");
    expect(a.json("plan")).toEqual(b.json("plan"));
  });

  for (const forward of [true, false])
    test(`this page's selection keeps its edges as others type against them (${forward ? "forward" : "backward"})`, async () => {
      const a = page(robin, "page-robin-01");
      const b = page(sam, "page-sam-0001");
      a.type("plan", " Time to meet now.");
      await settle(a, b);
      const before = b.engine.states.get("plan")!;
      const from = wordAt(before, "meet");
      const [anchor, head] = forward ? [from, from + 4] : [from + 4, from];
      b.engine.states.set(
        "plan",
        before.apply(before.tr.setSelection(TextSelection.create(before.doc, anchor, head))),
      );
      // An edit of b's own still unsent, so the steps received are rebased over it.
      b.type("plan", " Sam.", 1);
      a.typeAfter("plan", "to ", "pre");
      a.typeAfter("plan", "meet", "ing");
      await a.engine.send();
      await b.engine.catchUp();
      const after = b.engine.states.get("plan")!;
      const { selection } = after;
      expect(after.doc.textBetween(selection.from, selection.to)).toBe("meet");
      expect(selection.anchor < selection.head).toBe(forward);
    });

  test("this page's caret stays after what others type at it", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.type("plan", " Time to meet now.");
    await settle(a, b);
    const before = b.engine.states.get("plan")!;
    const caret = wordAt(before, "meet");
    b.engine.states.set(
      "plan",
      before.apply(before.tr.setSelection(TextSelection.create(before.doc, caret))),
    );
    a.typeAfter("plan", "to ", "pre");
    await a.engine.send();
    await b.engine.catchUp();
    expect(b.engine.states.get("plan")!.selection.head).toBe(caret + 3);
  });

  test("bold toggled at this page's caret survives the acknowledgement of its own save", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.type("plan", " Time to meet now.");
    await settle(a, b);
    b.type("plan", " Sam.", 1);
    const caret = boldCaret(b, "meet");
    await b.engine.send();
    expect(sendableSteps(b.engine.states.get("plan")!)).toBeNull();
    expect(b.engine.states.get("plan")!.selection.head).toBe(caret);
    expect(storedMarks(b)).toEqual(["strong"]);
  });

  test("bold toggled at this page's caret survives steps others typed elsewhere", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.type("plan", " Time to meet now.");
    await settle(a, b);
    const caret = boldCaret(b, "meet");
    a.typeAfter("plan", "to ", "pre");
    await a.engine.send();
    await b.engine.catchUp();
    expect(b.engine.states.get("plan")!.selection.head).toBe(caret + 3);
    expect(storedMarks(b)).toEqual(["strong"]);
  });

  test("steps refused for what they do stay on the page, and nothing more is sent", async () => {
    let posts = 0;
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      postSteps: async (body) => {
        posts++;
        return each.postSteps(body);
      },
    }));
    const saved = serverTab("plan");
    const taken = String(serverTab("volunteers")?.[0]?.attrs?.["id"]);
    const state = a.engine.states.get("plan");
    if (!state) throw new Error("No plan.");
    const block = schema.nodes["paragraph"]?.create({ id: taken }, schema.text("Copy"));
    if (!block) throw new Error("No paragraph.");
    a.engine.states.set("plan", state.apply(state.tr.insert(0, block)));
    a.type("plan", " Kept.", 1);
    await a.engine.send();
    expect(a.refused[0]).toContain("twice");
    expect(a.engine.failed).toContain("twice");
    expect(posts).toBe(1);
    // The editor keeps every edit; the server has none of them.
    expect(JSON.stringify(a.json("plan"))).toContain("Copy");
    expect(JSON.stringify(a.json("plan"))).toContain(" Kept.");
    expect(serverTab("plan")).toEqual(saved);
    // Later edits, sends and catch-ups post nothing, and lose nothing.
    a.type("plan", " More.", 1);
    a.engine.edited();
    await a.engine.send();
    await a.engine.catchUp();
    expect(posts).toBe(1);
    expect(a.engine.pending).toBe(true);
    expect(JSON.stringify(a.json("plan"))).toContain(" Kept. More.");
  });

  test("a rename of a tab another page deleted is dropped, and the rest still saves", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    b.engine.change([{ op: "deleteTab", id: "volunteers" }]);
    await settle(b);
    // A was away: it renames the tab B deleted and types in another.
    a.engine.change([{ op: "tab", id: "volunteers", title: "Helpers" }]);
    a.type("plan", " Written while away.");
    await settle(a);
    expect(a.engine.failed).toBeUndefined();
    expect(textOf(serverTab("plan"))).toContain("Written while away.");
    expect(serverTab("volunteers")).toBeUndefined();
  });

  test("a deletion whose answer was lost is sent again and lands as done", async () => {
    let lose = true;
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      postChanges: async (write) => {
        const saved = await each.postChanges(write);
        if (lose) {
          lose = false;
          throw new Error("The connection dropped.");
        }
        return saved;
      },
    }));
    a.engine.change([{ op: "deleteTab", id: "volunteers" }]);
    a.type("plan", " Kept.");
    await settle(a);
    expect(a.engine.failed).toBeUndefined();
    expect(textOf(serverTab("plan"))).toContain("Kept.");
  });

  test("a refused tab change stays on the page too, its new tab and content kept", async () => {
    const a = page(robin, "page-robin-01");
    a.engine.change([
      { op: "tab", id: "budget", title: "x".repeat(500), sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [p("bud1", "Seeds:")] },
    ]);
    a.type("budget", " 120");
    await a.engine.send();
    expect(a.engine.failed).toBeDefined();
    expect(serverTab("budget")).toBeUndefined();
    expect(textOf(a.json("budget")?.content)).toContain("Seeds: 120");
    expect(a.engine.shownTabs().map((tab) => tab.id)).toContain("budget");
  });

  test("a tab deleted while its creation is being saved stays deleted", async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      postChanges: async (write) => {
        await held;
        return each.postChanges(write);
      },
    }));
    a.engine.change([
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      {
        op: "content",
        tab: "budget",
        blocks: [{ type: "paragraph", attrs: { id: "bud1", align: null } }],
      },
    ]);
    const sending = a.engine.send();
    a.engine.change([{ op: "deleteTab", id: "budget" }]);
    release();
    await sending;
    await settle(a);
    expect(serverTab("budget")).toBeUndefined();
    expect(a.engine.states.has("budget")).toBe(false);
    expect(a.engine.shownTabs().map((tab) => tab.id)).toEqual(["plan", "volunteers"]);
  });

  test("a tab made on one page appears on the other, and a deleted one goes", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.engine.change([
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      {
        op: "content",
        tab: "budget",
        blocks: [{ type: "paragraph", attrs: { id: "bud1", align: null } }],
      },
    ]);
    a.type("budget", "Seeds: 120");
    await settle(a, b);
    expect(b.json("budget")).toEqual(a.json("budget"));
    expect(textOf(serverTab("budget"))).toContain("Seeds: 120");
    b.engine.change([{ op: "deleteTab", id: "volunteers" }]);
    await settle(a, b);
    expect(a.engine.states.has("volunteers")).toBe(false);
    expect(a.engine.shownTabs().map((tab) => tab.id)).toEqual(["plan", "budget"]);
  });
});

/** A dropdown chip as the store holds it, in a column whose list is "To do" and "Done". */
const statusChip = (value: string | null): NodeJson => ({
  type: "dropdown",
  attrs: { value, options: ["To do", "Done"] },
});
const tableCell = (id: string, ...content: NodeJson[]): NodeJson => ({
  type: "table_cell",
  content: [{ type: "paragraph", attrs: { id, align: null }, content }],
});
/** Each dropdown in a tab, where it is and its attributes. */
const dropdownsIn = (state: EditorState) => {
  const found: { pos: number; attrs: unknown }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "dropdown") found.push({ pos, attrs: node.attrs });
    return true;
  });
  return found;
};

describe("no edit is lost or undone", () => {
  test("one page adds an option to a column while the other picks a value: both land", async () => {
    const table = schema
      .nodeFromJSON({
        type: "table",
        attrs: { id: "tasks1" },
        content: [
          { type: "table_row", content: [tableCell("c1", statusChip(null)), tableCell("c2")] },
          { type: "table_row", content: [tableCell("c3", statusChip(null)), tableCell("c4")] },
        ],
      })
      .toJSON() as NodeJson;
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.engine.change([
      { op: "tab", id: "tasks", title: "Tasks", sort: "r", parent: null },
      { op: "content", tab: "tasks", blocks: [table] },
    ]);
    await settle(a, b);
    const choose = (on: ReturnType<typeof page>, which: number, value: string, added?: string) => {
      const state = on.engine.states.get("tasks");
      const pos = state && dropdownsIn(state)[which]?.pos;
      if (!state || pos === undefined) throw new Error("No dropdown.");
      const tr = chooseOption(state, pos, value, added);
      if (typeof tr === "string") throw new Error(tr);
      on.engine.states.set("tasks", state.apply(tr));
    };
    // Robin adds "Blocked" from the first chip; Sam picks "Done" on the second, and saves first.
    choose(a, 0, "Blocked", "Blocked");
    choose(b, 1, "Done");
    await settle(b);
    await settle(a, b);
    const both = [
      { value: "Blocked", options: ["To do", "Done", "Blocked"] },
      { value: "Done", options: ["To do", "Done", "Blocked"] },
    ];
    for (const each of [a, b]) {
      const state = each.engine.states.get("tasks");
      if (!state) throw new Error("No tasks.");
      expect(dropdownsIn(state).map((found) => found.attrs)).toEqual(both);
    }
    expect(a.json("tasks")).toEqual(b.json("tasks"));
    expect(JSON.stringify(serverTab("tasks"))).toContain(JSON.stringify(both[1]));
    expect([...a.conflicted, ...b.conflicted, ...a.refused, ...b.refused]).toEqual([]);
  });

  test("closing Markdown source applies only this page's edit, over the other page's", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    // Robin opens the source of plan; Sam then types into its second block.
    const base = a.engine.states.get("plan")?.doc;
    if (!base) throw new Error("No plan.");
    const start = toMarkdown(base);
    b.type("plan", " Sam meanwhile.", 1);
    await settle(a, b);
    const current = a.engine.states.get("plan");
    if (!current) throw new Error("No plan.");
    // Closing it unchanged makes no steps, so Sam's edit stays.
    expect(sourceSteps(base, current.doc, start, start)).toEqual([]);
    // Closing it with the first block edited changes that block alone.
    const firstLine = start.split("\n")[0] ?? "";
    const edited = start.replace(firstLine, `${firstLine} Robin in source.`);
    const tr = current.tr;
    for (const step of sourceSteps(base, current.doc, start, edited)) tr.step(step);
    a.engine.states.set("plan", current.apply(tr));
    await settle(a, b);
    const text = textOf(serverTab("plan"));
    expect(text).toContain("Robin in source.");
    expect(text).toContain("Sam meanwhile.");
    expect(a.json("plan")).toEqual(b.json("plan"));
  });

  test("a catch-up older than the one applied changes no tab, setting or pending edit", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    // An answer read now, which arrives late.
    const late = ok(stepsSince(db, robin, a.engine.rev));
    b.engine.change([{ op: "settings", wide: true }]);
    await settle(b);
    a.engine.change([
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [p("bud1", "Seeds:")] },
    ]);
    await a.engine.send();
    a.type("budget", " 120");
    expect(a.engine.shownSettings().wide).toBe(true);
    await a.engine.ingest(late);
    expect(a.engine.shownSettings().wide).toBe(true);
    expect(a.engine.shownTabs().map((tab) => tab.id)).toContain("budget");
    expect(a.engine.pending).toBe(true);
    await settle(a);
    expect(textOf(serverTab("budget"))).toContain("Seeds: 120");
  });

  test("a catch-up older than the one applied brings back no deleted tab", async () => {
    let reads = 0;
    const late = { catchUp: ok(stepsSince(db, robin, 0)), read: ok(readDoc(db, robin)) };
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      read: async () => {
        reads++;
        return late.read;
      },
    }));
    a.engine.change([{ op: "deleteTab", id: "volunteers" }]);
    await settle(a);
    expect(a.engine.states.has("volunteers")).toBe(false);
    // Both read before the deletion, answered after it.
    await a.engine.ingest(late.catchUp);
    expect(reads).toBe(0);
    expect(a.engine.states.has("volunteers")).toBe(false);
    expect(a.engine.shownTabs().map((tab) => tab.id)).toEqual(["plan"]);
  });

  test("a catch-up read before this page's new tab landed does not drop it", async () => {
    const held = Promise.withResolvers<void>();
    let hold = true;
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      since: async (rev) => {
        // Read now, answered after the creation below has landed.
        const answer = await each.since(rev);
        if (hold) {
          hold = false;
          await held.promise;
        }
        return answer;
      },
    }));
    const reading = a.engine.catchUp();
    a.engine.change([
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [p("bud1", "Seeds:")] },
    ]);
    a.type("budget", " 120");
    const sending = a.engine.send();
    await Bun.sleep(10);
    held.resolve();
    await Promise.all([reading, sending]);
    await settle(a);
    expect(textOf(serverTab("budget"))).toContain("Seeds: 120");
    expect(a.engine.shownTabs().map((tab) => tab.id)).toContain("budget");
  });

  test("a refused size splits only between transactions, a split with its id fix whole", async () => {
    // A server with a far smaller body limit, refusing any post over 2 KB as too large.
    const sizes: number[] = [];
    const a = page(
      robin,
      "page-robin-01",
      undefined,
      (each) => ({
        ...each,
        postSteps: async (body) => {
          const bytes = JSON.stringify(body.steps).length;
          if (bytes > 2048) return { ok: false, status: 413, message: "Too large." };
          sizes.push(body.steps.length);
          return each.postSteps(body);
        },
      }),
      [blockIds],
    );
    // Enter in the middle of a paragraph: the split copies its id, and blockIds fixes the copy's
    // in a transaction of its own. A post cut between them would leave two blocks with one id.
    const split = () => {
      const state = a.engine.states.get("plan");
      if (!state) throw new Error("No plan.");
      const end = state.doc.child(0).nodeSize - 1;
      a.engine.states.set("plan", state.applyTransaction(state.tr.split(end - 2)).state);
    };
    for (let at = 0; at < 120; at++) {
      a.type("plan", "s");
      if (at % 3 === 0) split();
    }
    const unsent = a.engine.states.get("plan");
    expect(unsent && sendableSteps(unsent)?.steps.length).toBeGreaterThan(120);
    await settle(a);
    expect(a.refused).toEqual([]);
    expect(sizes.length).toBeGreaterThan(1);
    expect({ type: "doc", content: serverTab("plan") }).toEqual(a.json("plan"));
  });

  test("one transaction larger than a post stays on the page", async () => {
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      postSteps: async (body) =>
        JSON.stringify(body.steps).length > 100
          ? { ok: false, status: 413, message: "Too large." }
          : each.postSteps(body),
    }));
    a.type(
      "plan",
      " A sentence longer than the hundred bytes this server takes in one post, typed at once.",
    );
    await a.engine.send();
    expect(a.engine.failed).toBe("Too large.");
    expect(textOf(a.json("plan")?.content)).toContain("typed at once.");
  });

  test("a paste or deletion of many blocks goes block by block, and undo and redo of it too", async () => {
    // 40 blocks of about 60 KB, 2.4 MB in one paste: past a step row, and past the assumed 2 MB.
    setSuggesting(null);
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    const edit = (make: (state: EditorState) => Transaction | undefined) => {
      const state = a.engine.states.get("plan");
      if (!state) throw new Error("No plan.");
      const tr = make(state);
      if (!tr) throw new Error("Nothing to do.");
      const made = rewrite(state, tr);
      if (!made) throw new Error("Refused.");
      a.engine.states.set("plan", state.apply(made));
    };
    const command = (run: typeof undo) =>
      edit((state) => {
        let out: Transaction | undefined;
        run(state, (tr) => {
          out = tr;
        });
        return out;
      });
    const pasted = Array.from({ length: 40 }, (_, at) =>
      schema.nodeFromJSON(p(`paste${at}`, `${at} ${"v".repeat(60_000)}`)),
    );
    // Pasted in the middle of the first block, as a slice open at both ends.
    edit((state) =>
      state.tr
        .setSelection(TextSelection.create(state.doc, 3))
        .replaceSelection(new Slice(Fragment.fromArray(pasted), 1, 1)),
    );
    const before = a.json("plan");
    await settle(a, b);
    expect(a.refused).toEqual([]);
    expect(textOf(serverTab("plan"))).toContain("39 vvv");
    expect(largest()).toBeLessThanOrEqual(maxStepJson);
    expect(b.json("plan")).toEqual(before);

    // Every whole pasted block deleted at once (the first and last merged with the first block's
    // text): the undo puts them back.
    edit((state) => {
      const from = state.doc.child(0).nodeSize;
      let to = from;
      for (let at = 1; at < 39; at++) to += state.doc.child(at).nodeSize;
      // Its own undo event: within the history's half second, it would join the paste's.
      return closeHistory(state.tr).delete(from, to);
    });
    await settle(a, b);
    expect(textOf(serverTab("plan"))).not.toContain("20 vvv");
    command(undo);
    await settle(a, b);
    expect(a.refused).toEqual([]);
    expect(textOf(serverTab("plan"))).toContain("20 vvv");
    command(redo);
    await settle(a, b);
    expect(textOf(serverTab("plan"))).not.toContain("20 vvv");
    // The other page types, and the undo still takes back only this page's deletion.
    b.type("plan", " Sam's line.");
    await settle(a, b);
    command(undo);
    await settle(a, b);
    expect(a.refused).toEqual([]);
    expect(textOf(serverTab("plan"))).toContain("20 vvv");
    expect(textOf(serverTab("plan"))).toContain("Sam's line.");
    expect(a.json("plan")).toEqual(b.json("plan"));
    expect({ type: "doc", content: serverTab("plan") }).toEqual(a.json("plan"));
    expect(largest()).toBeLessThanOrEqual(maxStepJson);
  });

  test("a paste of many small blocks goes in runs that fit a row, and its undo too", async () => {
    setSuggesting(null);
    const a = page(robin, "page-robin-01");
    const edit = (make: (state: EditorState) => Transaction | undefined) => {
      const state = a.engine.states.get("plan");
      const tr = state && make(state);
      const made = state && tr && rewrite(state, tr);
      if (!state || !made) throw new Error("No edit.");
      a.engine.states.set("plan", state.apply(made));
    };
    // 1,500 paragraphs of about 300 bytes, 450 KB in one paste.
    const pasted = Array.from({ length: 1500 }, (_, at) =>
      schema.nodeFromJSON(p(`small${at}`, `${at} ${"s".repeat(250)}`)),
    );
    edit((state) => state.tr.insert(state.doc.child(0).nodeSize, Fragment.fromArray(pasted)));
    await a.engine.send();
    expect(a.refused).toEqual([]);
    expect(textOf(serverTab("plan"))).toContain("1499 sss");
    const size = pasted.reduce((sum, node) => sum + node.nodeSize, 0);
    edit((state) =>
      closeHistory(state.tr).delete(
        state.doc.child(0).nodeSize,
        state.doc.child(0).nodeSize + size,
      ),
    );
    await a.engine.send();
    edit((state) => {
      let out: Transaction | undefined;
      undo(state, (tr) => {
        out = tr;
      });
      return out;
    });
    await a.engine.send();
    expect(a.refused).toEqual([]);
    expect(textOf(serverTab("plan"))).toContain("1499 sss");
    expect(largest()).toBeLessThanOrEqual(maxStepJson);
  });

  test("a step larger than a row is refused for good, not as a post to send in turns", () => {
    const tab = serverTab("plan");
    const step = {
      stepType: "replace",
      from: 1,
      to: 1,
      slice: { content: [p("huge1", "w".repeat(maxStepJson))] },
    };
    const post = parseSteps({
      tab: "plan",
      version: 0,
      steps: [step],
      client: "page-fictional1",
      since: 0,
    });
    expect(post).toMatchObject({ ok: false, error: "invalid-request" });
    expect(serverTab("plan")).toEqual(tab);
  });

  test("a step past a row that the page could not split keeps the edit and says it couldn't be saved", async () => {
    const a = page(robin, "page-robin-01");
    const tab = serverTab("plan");
    // Two blocks of 40 KB in one step, applied as is: past a step's row, though each block fits.
    const state = a.engine.states.get("plan");
    if (!state) throw new Error("No plan.");
    const both = [p("big1", "x".repeat(40_000)), p("big2", "y".repeat(40_000))].map((each) =>
      schema.nodeFromJSON(each),
    );
    a.engine.states.set("plan", state.apply(state.tr.insert(0, Fragment.fromArray(both))));
    await a.engine.send();
    expect(a.engine.failed).toContain(`One step carries at most ${maxStepJson} bytes`);
    expect(a.refused).toEqual([a.engine.failed as string]);
    expect(textOf(a.json("plan")?.content)).toContain("x".repeat(40_000));
    expect(serverTab("plan")).toEqual(tab);
  });

  test("a split paste keeps what another page typed in that paragraph before it was taken", async () => {
    setSuggesting(null);
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    const state = a.engine.states.get("plan");
    if (!state) throw new Error("No plan.");
    // Ten blocks of 20 KB without ids, as a paste from elsewhere brings them, inside "Riverside".
    const pasted = Array.from({ length: 10 }, (_, at) =>
      schema.nodeFromJSON({
        type: "paragraph",
        content: [{ type: "text", text: `${at} ${"q".repeat(20_000)}` }],
      }),
    );
    let at = 0;
    state.doc.descendants((node, pos) => {
      if (at === 0 && node.isText && node.text?.startsWith("Riverside"))
        at = pos + "Riverside".length;
      return at === 0;
    });
    const made = rewrite(
      state,
      state.tr
        .setSelection(TextSelection.create(state.doc, at))
        .replaceSelection(new Slice(Fragment.fromArray(pasted), 1, 1)),
    );
    if (!made) throw new Error("Refused.");
    expect(made.steps.length).toBeGreaterThan(1);
    a.engine.states.set("plan", state.apply(made));
    // Before the paste's post is taken, the other page types before it and after it.
    b.typeAfter("plan", "Riv", "[before]");
    b.typeAfter("plan", "spring plan", " [after]");
    await b.engine.send();
    await settle(a, b);
    expect(a.refused).toEqual([]);
    const text = textOf(serverTab("plan"));
    expect(text).toContain("Riv[before]erside0 qqq");
    expect(text).toContain(`9 ${"q".repeat(20_000)} garden: spring plan [after]`);
    expect(a.json("plan")).toEqual(b.json("plan"));
    expect({ type: "doc", content: serverTab("plan") }).toEqual(a.json("plan"));
    expect(largest()).toBeLessThanOrEqual(maxStepJson);
  });

  test("a paste larger than one post goes in posts of whole steps", async () => {
    setSuggesting(null);
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    const state = a.engine.states.get("plan");
    if (!state) throw new Error("No plan.");
    // 80 blocks of about 60 KB without ids, 4.8 MB in one paste: past the 4 MiB a post carries.
    const pasted = Array.from({ length: 80 }, (_, at) =>
      schema.nodeFromJSON({
        type: "paragraph",
        content: [{ type: "text", text: `${at} ${"r".repeat(60_000)}` }],
      }),
    );
    const made = rewrite(
      state,
      state.tr
        .setSelection(TextSelection.create(state.doc, 3))
        .replaceSelection(new Slice(Fragment.fromArray(pasted), 1, 1)),
    );
    if (!made) throw new Error("Refused.");
    a.engine.states.set("plan", state.apply(made));
    await settle(a, b);
    expect(a.refused).toEqual([]);
    expect(textOf(serverTab("plan"))).toContain(`79 ${"r".repeat(60_000)}`);
    expect(b.json("plan")).toEqual(a.json("plan"));
    expect(largest()).toBeLessThanOrEqual(maxStepJson);
  });

  // Open, as a paste from inside a quote comes, it is cut along its shape; closed, its first and
  // last quote do not fit one step together, and it goes block by block instead.
  for (const open of [1, 0])
    test(`a paste of large quotes inside a paragraph leaves each post a doc the server takes (open ${open})`, async () => {
      setSuggesting(null);
      const a = page(robin, "page-robin-01");
      const b = page(sam, "page-sam-0001");
      const state = a.engine.states.get("plan");
      if (!state) throw new Error("No plan.");
      // 80 quotes of about 60 KB without ids, inside the first paragraph: no two fit one step, so
      // each must carry its ids itself, whichever post it lands in.
      const pasted = Array.from({ length: 80 }, (_, at) =>
        schema.nodeFromJSON({
          type: "blockquote",
          content: [
            { type: "paragraph", content: [{ type: "text", text: `${at} ${"t".repeat(60_000)}` }] },
          ],
        }),
      );
      const made = rewrite(
        state,
        state.tr
          .setSelection(TextSelection.create(state.doc, 3))
          .replaceSelection(new Slice(Fragment.fromArray(pasted), open, open)),
      );
      if (!made) throw new Error("Refused.");
      a.engine.states.set("plan", state.apply(made));
      await settle(a, b);
      expect(a.refused).toEqual([]);
      expect(textOf(serverTab("plan"))).toContain(`79 ${"t".repeat(60_000)}`);
      expect(b.json("plan")).toEqual(a.json("plan"));
      expect({ type: "doc", content: serverTab("plan") }).toEqual(a.json("plan"));
      // The paragraph the paste split keeps its id; its second half takes a new one.
      const ids = (serverTab("plan") ?? []).map((block) => block.attrs?.["id"]);
      expect(ids[0]).toBe(state.doc.child(0).attrs["id"]);
      expect(new Set(ids).size).toBe(ids.length);
      expect(largest()).toBeLessThanOrEqual(maxStepJson);
    });

  test("a creation whose answer was lost is sent again without undoing edits made since", async () => {
    let lose = true;
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      postChanges: async (write) => {
        const saved = await each.postChanges(write);
        if (lose) {
          lose = false;
          throw new Error("The connection dropped.");
        }
        return saved;
      },
    }));
    const b = page(sam, "page-sam-0001");
    a.engine.change([
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [p("bud1", "Seeds:")] },
    ]);
    await a.engine.send();
    await b.engine.catchUp();
    b.type("budget", " 120");
    await settle(b);
    await settle(a, b);
    expect(textOf(serverTab("budget"))).toContain("Seeds: 120");
    expect(a.json("budget")).toEqual(b.json("budget"));
  });

  test("a tab deleted after its creation's answer was lost stays deleted", async () => {
    let lose = true;
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      postChanges: async (write) => {
        const saved = await each.postChanges(write);
        if (lose) {
          lose = false;
          throw new Error("The connection dropped.");
        }
        return saved;
      },
    }));
    a.engine.change([
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [p("bud1", "Seeds:")] },
    ]);
    await a.engine.send();
    // The server has the tab; the page does not know it.
    expect(serverTab("budget")).toBeDefined();
    a.engine.change([{ op: "deleteTab", id: "budget" }]);
    await settle(a);
    expect(serverTab("budget")).toBeUndefined();
    expect(a.engine.shownTabs().map((tab) => tab.id)).toEqual(["plan", "volunteers"]);
  });

  test("a creation sent again after its answer was lost leaves a newer rename alone", async () => {
    let lose = true;
    const posted: unknown[] = [];
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      postChanges: async (write) => {
        posted.push(JSON.parse(JSON.stringify(write)));
        const saved = await each.postChanges(write);
        if (lose) {
          lose = false;
          throw new Error("The connection dropped.");
        }
        return saved;
      },
    }));
    const b = page(sam, "page-sam-0001");
    a.engine.change([
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [p("bud1", "Seeds:")] },
      { op: "tab", id: "budget", title: "First rename" },
    ]);
    await a.engine.send();
    // Meanwhile, on the page that never lost anything, a later rename; and A renames something
    // else, which must not ride along with the retry.
    await b.engine.catchUp();
    b.engine.change([{ op: "tab", id: "budget", title: "Newer rename" }]);
    await settle(b);
    a.engine.change([{ op: "tab", id: "plan", title: "The plan" }]);
    await settle(a, b);
    expect(posted[1]).toEqual(posted[0]);
    expect(serverTab("budget")).toBeDefined();
    const titles = ok(readDoc(db, visitor)).tabs.map((tab) => tab.title);
    expect(titles).toEqual(["The plan", "Volunteers", "Newer rename"]);
    expect(a.engine.shownTabs().find((tab) => tab.id === "budget")?.title).toBe("Newer rename");
  });

  test("edits to a tab deleted elsewhere are kept aside when the post is refused", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    a.type("volunteers", " Unsaved by Robin.");
    a.type("plan", " Saved by Robin.");
    b.engine.change([{ op: "deleteTab", id: "volunteers" }]);
    await settle(b);
    // A sends its steps; the server answers 409 and the catch-up shows the tab gone. The deletion
    // stands, A's other tab still saves, and A's text for the deleted one is kept aside.
    await settle(a);
    expect(a.engine.pending).toBe(false);
    expect(a.engine.states.has("volunteers")).toBe(false);
    expect(a.refused).toEqual([]);
    expect(serverTab("volunteers")).toBeUndefined();
    expect(textOf(serverTab("plan"))).toContain("Saved by Robin.");
    expect(a.engine.lost.map((tab) => tab.title)).toEqual(["Volunteers"]);
    expect(a.engine.lost[0]?.doc.textContent).toContain("Unsaved by Robin.");

    // Restored, it is a new tab with that text, on the server and on the other page.
    const id = a.engine.restore(a.engine.lost[0]?.id ?? "");
    expect(id).toBeDefined();
    expect(a.engine.lost).toEqual([]);
    await settle(a, b);
    const restored = ok(readDoc(db, visitor)).tabs.find((tab) => tab.id === id);
    expect(restored?.title).toBe("Volunteers");
    expect(textOf(restored?.blocks.map((block) => block.node))).toContain("Unsaved by Robin.");
    expect(b.json(id ?? "")).toEqual(a.json(id ?? ""));
  });

  test("edits to a tab deleted elsewhere are kept aside when a catch-up comes first", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    b.engine.change([{ op: "tab", id: "volunteers", title: "Helpers" }]);
    await settle(b);
    await a.engine.catchUp();
    a.type("volunteers", " Unsaved by Robin.");
    b.engine.change([{ op: "deleteTab", id: "volunteers" }]);
    await settle(b);
    await a.engine.catchUp();
    expect(a.engine.pending).toBe(false);
    expect(a.engine.lost.map((tab) => tab.title)).toEqual(["Helpers"]);
    expect(a.engine.lost[0]?.doc.textContent).toContain("Unsaved by Robin.");
    a.engine.drop(a.engine.lost[0]?.id ?? "");
    expect(a.engine.lost).toEqual([]);
  });

  test("Markdown source text for a tab deleted elsewhere is kept aside, over its edits", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    // Robin types in the editor, then opens the tab's source and edits it; Sam deletes the tab.
    a.type("volunteers", " Unsaved by Robin.");
    const base = a.engine.states.get("volunteers")?.doc;
    if (!base) throw new Error("No volunteers.");
    // Syntax the parser normalizes: what Robin typed is what the download holds, word for word.
    const source = `${toMarkdown(base)}\n\n* Typed in source by Robin, with __strong__ words.\n`;
    expect(toMarkdown(fromMarkdown(source))).not.toContain(source.trim());
    b.engine.change([{ op: "deleteTab", id: "volunteers" }]);
    await settle(b);
    await settle(a);
    expect(a.engine.states.has("volunteers")).toBe(false);
    expect(a.engine.lost[0]?.doc.textContent).not.toContain("Typed in source");
    // Leaving the source view keeps its text in place of the editor's version.
    a.engine.lose({ id: "volunteers", title: "Volunteers", doc: fromMarkdown(source), source });
    expect(a.engine.lost.map((tab) => tab.title)).toEqual(["Volunteers"]);
    const [kept] = a.engine.lost;
    if (!kept) throw new Error("Nothing kept.");
    expect(lostMarkdown(kept)).toBe(`# Volunteers\n\n${source}`);
    const id = a.engine.restore("volunteers");
    await settle(a, b);
    const restored = ok(readDoc(db, visitor)).tabs.find((tab) => tab.id === id);
    const text = textOf(restored?.blocks.map((block) => block.node));
    expect(text).toContain("Unsaved by Robin.");
    expect(text).toContain("Typed in source by Robin, with ");
    expect(serverTab("volunteers")).toBeUndefined();
  });

  test("a tab deleted elsewhere with nothing unsaved here just goes", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    b.engine.change([{ op: "deleteTab", id: "volunteers" }]);
    await settle(a, b);
    expect(a.engine.lost).toEqual([]);
  });

  test("more than a write's worth of tab changes goes in turns, a new tab whole", async () => {
    const a = page(robin, "page-robin-01");
    for (let at = 0; at < 63; at++) a.engine.change([{ op: "settings", wide: at % 2 === 0 }]);
    a.engine.change([
      { op: "tab", id: "budget", title: "Budget", sort: "r", parent: null },
      { op: "content", tab: "budget", blocks: [p("bud1", "Seeds:")] },
    ]);
    await settle(a);
    expect(a.refused).toEqual([]);
    expect(textOf(serverTab("budget"))).toContain("Seeds:");
    expect(ok(readDoc(db, visitor)).wide).toBe(true);
  });

  test("a failed send waits before trying again, and closing then opening sends again", async () => {
    let posts = 0;
    let down = true;
    const a = page(robin, "page-robin-01", undefined, (each) => ({
      ...each,
      postSteps: async (body) => {
        posts++;
        if (down) throw new Error("Offline.");
        return each.postSteps(body);
      },
    }));
    a.engine.open();
    a.type("plan", " Offline edit.");
    await a.engine.send();
    await Bun.sleep(300);
    expect(posts).toBe(1);
    // As StrictMode does on mount: close, then open again.
    a.engine.close();
    down = false;
    Reflect.set(a.engine, "retryAt", 0);
    a.engine.open();
    await Bun.sleep(100);
    a.engine.close();
    expect(textOf(serverTab("plan"))).toContain("Offline edit.");
  });
});

describe("history", () => {
  test("reads a tab at an earlier rev, lists who wrote, and restores as new steps", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    const original = serverTab("plan");
    a.type("plan", " Robin's line.");
    await settle(a, b);
    const afterRobin = a.engine.rev;
    b.type("plan", " Sam's line.");
    await settle(a, b);

    expect(ok(readAt(db, visitor, 1, "plan")).tabs[0]?.blocks.map((x) => x.node)).toEqual(original);
    expect(
      textOf(ok(readAt(db, visitor, afterRobin, "plan")).tabs[0]?.blocks.map((x) => x.node)),
    ).not.toContain("Sam's line.");

    const written = ok(historyOf(db, robin, "plan"));
    expect(written.start).toBe(1);
    expect(written.entries.map((entry) => entry.author)).toEqual([
      "act_samlindqvistfictional3bbb",
      "act_robinokaforfictional2aaaa",
    ]);
    // A share link's visitor reads when, not who.
    expect(JSON.stringify(ok(historyOf(db, visitor, "plan")))).not.toContain("act_");

    const restored = ok(restoreTab(db, robin, "plan", afterRobin, now));
    expect(restored.post).toBeDefined();
    if (restored.post) events.push(liveEvent(restored.rev, restored.post));
    expect(textOf(serverTab("plan"))).not.toContain("Sam's line.");
    expect(textOf(serverTab("plan"))).toContain("Robin's line.");
    // Both pages take the restore like any other edit.
    b.engine.event(events.at(-1));
    await settle(a, b);
    expect(a.json("plan")).toEqual(b.json("plan"));
    expect({ type: "doc", content: serverTab("plan") }).toEqual(b.json("plan"));
    expect(ok(historyOf(db, robin, "plan")).entries[0]?.rev).toBe(restored.rev);
  });

  test("a restore of a tab larger than a row rebases over another page's typing", async () => {
    // 140 blocks of about 60 KB, 8.4 MB in all, whose first and last blocks change and come back.
    const content = (blocks: NodeJson[]) => {
      const rev = ok(readDoc(db, robin)).rev;
      const parsed = ok(parseWrite({ rev, changes: [{ op: "content", tab: "plan", blocks }] }));
      return ok(applyChanges(db, robin, parsed, now)).rev;
    };
    const big = Array.from({ length: 140 }, (_, at) =>
      p(`big${at}`, `${at} ${"x".repeat(60_000)}`),
    );
    const restoreTo = content(big);
    content(
      big.map((node, at) => (at === 0 || at === 139 ? p(`big${at}`, `${at} changed`) : node)),
    );
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    b.type("plan", " Sam, unsent.", 70);

    const restored = ok(restoreTab(db, robin, "plan", restoreTo, now));
    if (restored.post) events.push(liveEvent(restored.rev, restored.post));
    b.engine.event(events.at(-1));
    await settle(a, b);
    expect(textOf(serverTab("plan"))).toContain("Sam, unsent.");
    expect(textOf(serverTab("plan"))).not.toContain("changed");
    expect(a.json("plan")).toEqual(b.json("plan"));
    expect({ type: "doc", content: serverTab("plan") }).toEqual(b.json("plan"));
    expect(largest()).toBeLessThanOrEqual(maxStepJson);
  });

  test("snapshots keep old reads to a short replay, and stay right", async () => {
    const a = page(robin, "page-robin-01");
    const seen: string[] = [];
    for (let round = 0; round < snapshotEvery + 20; round++) {
      a.type("plan", `${round},`);
      await a.engine.send();
      seen.push(textOf(serverTab("plan")));
    }
    expect(db.select().from(snapshots).all().length).toBeGreaterThan(1);
    for (const round of [0, 50, snapshotEvery - 1, snapshotEvery + 5]) {
      const rev = round + 2;
      const read = ok(readAt(db, visitor, rev, "plan")).tabs[0]?.blocks.map((x) => x.node);
      expect(textOf(read)).toBe(seen[round] ?? "");
    }
  });

  test("a delta since a rev names the changed blocks and the removed ones", async () => {
    const a = page(robin, "page-robin-01");
    const start = a.engine.rev;
    a.type("plan", " Changed.", 1);
    const state = a.engine.states.get("plan");
    if (!state) throw new Error("No plan.");
    const last = state.doc.child(state.doc.childCount - 1);
    a.engine.states.set(
      "plan",
      state.apply(state.tr.delete(state.doc.content.size - last.nodeSize, state.doc.content.size)),
    );
    await settle(a);
    const delta = ok(deltaSince(db, robin, start));
    const plan = delta.tabs.find((tab) => tab.id === "plan");
    expect(plan?.whole).toBe(false);
    expect(plan?.blocks.map((block) => block.position)).toEqual([1]);
    expect(plan?.removed).toEqual([String(last.attrs["id"])]);
    expect(delta.tabs.some((tab) => tab.id === "volunteers")).toBe(false);
  });

  test("diffBlocks marks blocks added, changed, moved and removed where they stood", () => {
    const changes = diffBlocks(
      [p("a", "A"), p("b", "B"), p("c", "C"), p("d", "D")],
      [p("a", "A"), p("c", "C!"), p("n", "New"), p("d", "D")],
    );
    expect(changes.map((change) => `${change.kind}:${change.node.attrs?.["id"]}`)).toEqual([
      "same:a",
      "removed:b",
      "changed:c",
      "added:n",
      "same:d",
    ]);
  });
});

const blocksOf = (blocks: NodeJson[] | undefined) =>
  (blocks ?? []).map((block) => {
    const node = schema.nodeFromJSON(block);
    return `${String(node.attrs["id"])} ${node.textContent}`;
  });
const cell = (type: string, id: string, text: string): NodeJson => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null, background: null, align: null },
  content: [p(id, text)],
});
const row = (...cells: NodeJson[]): NodeJson => ({ type: "table_row", content: cells });
const item = (id: string, text: string, k: number): NodeJson => ({
  type: "list_item",
  attrs: { id, checked: false },
  content: [p(`p${k}`, text)],
});

describe("closing Markdown source never drops anyone's text", () => {
  type Page = ReturnType<typeof page>;
  /** A tab both pages hold, with these blocks. */
  async function notes(a: Page, b: Page, blocks: NodeJson[]) {
    a.engine.change([
      { op: "tab", id: "notes", title: "Notes", sort: "r", parent: null },
      { op: "content", tab: "notes", blocks },
    ]);
    await settle(a, b);
  }
  /** Opens the tab's Markdown source on a page, as App.tsx does; close() applies it, unsent. */
  function openSource(at: Page) {
    const base = at.engine.states.get("notes")?.doc;
    if (!base) throw new Error("No notes.");
    const start = toMarkdown(base);
    return {
      start,
      close(source: string) {
        const state = at.engine.states.get("notes");
        if (!state) throw new Error("No notes.");
        const { tr, conflicts } = closeSource(state, base, start, source);
        at.engine.states.set("notes", state.apply(tr));
        return conflicts;
      },
    };
  }

  test("a block moved in source keeps what the other page types in it, before and after", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    await notes(a, b, [p("n1", "Alpha first"), p("n2", "Beta second"), p("n3", "Gamma third")]);
    const source = openSource(a);
    // Sam types in Gamma while Robin moves it to the front in the source.
    b.type("notes", " (Sam, before)", 2);
    await settle(b);
    await a.engine.catchUp();
    expect(source.close("Gamma third\n\nAlpha first\n\nBeta second\n")).toEqual([]);
    // Sam types in it again before Robin's move reaches the server.
    b.type("notes", " (Sam, after)", 2);
    await b.engine.send();
    await a.engine.catchUp();
    await settle(a, b);
    expect(blocksOf(serverTab("notes"))).toEqual([
      "n3 Gamma third (Sam, before) (Sam, after)",
      "n1 Alpha first",
      "n2 Beta second",
    ]);
    expect(a.json("notes")).toEqual(b.json("notes"));
    expect([...a.refused, ...b.refused]).toEqual([]);
  });

  test("typing not yet sent in a block the source moved survives the move landing first", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    await notes(a, b, [p("n1", "Alpha first"), p("n2", "Beta second"), p("n3", "Gamma third")]);
    const source = openSource(a);
    source.close("Gamma third\n\nAlpha first\n\nBeta second\n");
    // Sam's typing waits on his page while Robin's move reaches the server.
    b.type("notes", " (Sam, unsent)", 2);
    await a.engine.send();
    await settle(a, b);
    expect(blocksOf(serverTab("notes"))).toEqual([
      "n3 Gamma third (Sam, unsent)",
      "n1 Alpha first",
      "n2 Beta second",
    ]);
    expect(a.json("notes")).toEqual(b.json("notes"));
  });

  test("a long paragraph merges disjoint edits to the character", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    const sentences = Array.from(
      { length: 40 },
      (_, k) => `Bed ${k + 1} gets compost, then seedlings, then a label in the morning.`,
    );
    const long = sentences.join(" ");
    expect(long.length).toBeGreaterThan(2000);
    await notes(a, b, [p("n1", long)]);
    const source = openSource(a);
    // Robin's edits at both ends span the paragraph; Sam's typing lies between them.
    b.typeAfter("notes", "Bed 18 gets compost", " [Sam, before]");
    await settle(b);
    await a.engine.catchUp();
    const edited = source.start
      .replace("Bed 2 gets", "Bed 2 (Robin) gets")
      .replace("Bed 39 gets", "Bed 39 (Robin) gets");
    expect(source.close(edited)).toEqual([]);
    b.typeAfter("notes", "Bed 20 gets compost", " [Sam, after]");
    await b.engine.send();
    await a.engine.catchUp();
    await settle(a, b);
    const text = textOf(serverTab("notes"));
    for (const each of [
      "Bed 2 (Robin) gets",
      "Bed 39 (Robin) gets",
      "Bed 18 gets compost [Sam, before]",
      "Bed 20 gets compost [Sam, after]",
    ])
      expect(text).toContain(each);
    expect(serverTab("notes")).toHaveLength(1);
    expect(a.json("notes")).toEqual(b.json("notes"));
  });

  for (const when of ["before", "after", "unsent while it lands"] as const)
    test(`a table resized in source while a cell is edited ${when} the close keeps both`, async () => {
      const a = page(robin, "page-robin-01");
      const b = page(sam, "page-sam-0001");
      await notes(a, b, [
        {
          type: "table",
          attrs: { id: "t1", width: "normal" },
          content: [
            row(cell("table_header", "h1", "Item"), cell("table_header", "h2", "Who")),
            row(cell("table_cell", "c1", "Seeds"), cell("table_cell", "c2", "Sam")),
          ],
        },
      ]);
      const source = openSource(a);
      const resized = "| Item | Who | When |\n| --- | --- | --- |\n| Seeds | Sam | May |\n";
      if (when === "before") {
        b.typeAfter("notes", "Seeds", " and bulbs");
        await settle(b);
        await a.engine.catchUp();
        expect(source.close(resized)).toHaveLength(1);
      } else if (when === "after") {
        expect(source.close(resized)).toEqual([]);
        b.typeAfter("notes", "Seeds", " and bulbs");
        await b.engine.send();
        await a.engine.catchUp();
        expect(a.conflicted).toHaveLength(1);
      } else {
        expect(source.close(resized)).toEqual([]);
        b.typeAfter("notes", "Seeds", " and bulbs");
        await a.engine.send();
        await b.engine.catchUp();
        expect(b.conflicted).toHaveLength(1);
      }
      await settle(a, b);
      const tables = serverTab("notes") ?? [];
      // The version that reached the server first stays, with its id; the other follows it under
      // new ids.
      const [first, second] =
        when === "unsent while it lands" ? ["May", "Seeds and bulbs"] : ["Seeds and bulbs", "May"];
      expect(tables.map((table) => table.attrs?.["id"])).toEqual([
        "t1",
        expect.stringMatching(/^b/),
      ]);
      expect(textOf([tables[0] as NodeJson])).toContain(first);
      expect(textOf([tables[1] as NodeJson])).toContain(second);
      expect(a.json("notes")).toEqual(b.json("notes"));
      expect([...a.refused, ...b.refused]).toEqual([]);
    });

  test("a short item inserted next to an edited one never takes the edited one's id", async () => {
    const a = page(robin, "page-robin-01");
    const b = page(sam, "page-sam-0001");
    await notes(a, b, [
      {
        type: "bullet_list",
        attrs: { id: "l1" },
        content: [item("i1", "Order seeds", 1), item("i2", "Rake the beds", 2)],
      },
    ]);
    const source = openSource(a);
    // A rewrite of the first item, and a new short one before it: the shared "- [ ] " is no
    // likeness, and the rewrite is too unlike "Order seeds" to keep its id either.
    source.close(
      source.start.replace("- [ ] Order seeds", "- [ ] Sow\n- [ ] Seeds from the co-op"),
    );
    // A small edit keeps the item's id though a short item lands before it.
    await settle(a, b);
    const next = openSource(a);
    next.close(next.start.replace("- [ ] Rake the beds", "- [ ] Hoe\n- [ ] Rake the beds today"));
    await settle(a, b);
    const list = schema.nodeFromJSON((serverTab("notes") ?? [])[0] as NodeJson);
    const items: string[] = [];
    list.forEach((each) => items.push(`${String(each.attrs["id"])} ${each.textContent}`));
    expect(items.map((each) => each.replace(/^b\w+/, "new"))).toEqual([
      "new Sow",
      "new Seeds from the co-op",
      "new Hoe",
      "i2 Rake the beds today",
    ]);
    expect(a.json("notes")).toEqual(b.json("notes"));
  });
});
