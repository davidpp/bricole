import { Database as Sqlite } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import type { Node } from "prosemirror-model";
import { type Command, EditorState, TextSelection } from "prosemirror-state";
import { history, undo } from "prosemirror-history";
import { Transform } from "prosemirror-transform";
import { rewrite, setSuggesting } from "./ui/suggesting";
import { editDoc, decideTool, readDocTool } from "./agent/store";
import type { NodeJson } from "./doc/document";
import { toMarkdown } from "./doc/markdown";
import { schema } from "./doc/schema";
import {
  rejectInto,
  settled,
  suggestEdit,
  suggestionsIn,
  suggestionVersion,
  typedInDeleted,
} from "./doc/suggest";
import { docOf } from "./log";
import { suggestions, steps } from "./schema";
import { acceptSteps, applyChanges, type Caller, type Database, readDoc } from "./store";
import { restoreTab } from "./history";
import { decideSuggestion } from "./decide";

// Suggestions against a real SQLite database built from the migrations the platform applies: a
// contributor's edits only ever become suggestions, and an editor's accept and reject are steps in
// the log. Fictional actors in the act_ form.
const root = join(import.meta.dir, "..");
const manifest: { migrations: string[] } = JSON.parse(
  readFileSync(join(root, "bricole.json"), "utf8"),
);

const actor = (id: string, actions: string[]): Caller => ({
  kind: "person",
  id,
  can: (action) => actions.includes(action),
});
const editor = actor("act_robinokaforfictional2aaaa", [
  "data.read",
  "data.write",
  "artifact.publish",
]);
const contributor = actor("act_samlindqvistfictional2aaa", ["data.read", "data.write"]);
const other = actor("act_noorhaddadfictional2aaaaa", ["data.read", "data.write"]);
const at = new Date("2026-12-04T12:00:00Z");

let db: Database;
beforeEach(() => {
  const sqlite = new Sqlite(":memory:");
  for (const path of manifest.migrations)
    for (const statement of readFileSync(join(root, path), "utf8").split(
      "--> statement-breakpoint",
    ))
      sqlite.run(statement);
  db = drizzle(sqlite);
  const made = applyChanges(
    db,
    editor,
    {
      changes: [
        { op: "tab", id: "notes", title: "Notes", sort: "m" },
        { op: "content", tab: "notes", blocks: [paragraph("p1", "The beds open on Friday.")] },
      ],
    },
    at,
  );
  if (!made.ok) throw new Error(made.message);
});

function paragraph(id: string, text: string): NodeJson {
  return { type: "paragraph", attrs: { id, align: null }, content: [{ type: "text", text }] };
}

const tab = () => {
  const read = readDoc(db, editor);
  if (!read.ok) throw new Error(read.message);
  const found = read.value.tabs.find((each) => each.id === "notes");
  if (found === undefined) throw new Error("no notes tab");
  return {
    rev: read.value.rev,
    version: found.version,
    doc: docOf(found.blocks.map((b) => b.node)),
  };
};

/** The same doc with the day replaced by `word`, as a plain edit. */
const replaced = (doc: Node, word: string) => {
  const day = /\w+day/.exec(doc.textContent);
  if (day === null) throw new Error("no day");
  const from = day.index + 1;
  return new Transform(doc).replaceWith(from, from + day[0].length, schema.text(word));
};

/** Posts steps as the page does. */
const post = (caller: Caller, version: number, list: readonly { toJSON(): unknown }[]) =>
  acceptSteps(
    db,
    caller,
    { tab: "notes", version, steps: list.map((step) => step.toJSON()), client: "page-testclient1" },
    at,
  );

/** A contributor's suggestion, made the way the page makes one, posted as steps. */
function suggest(caller: Caller, word: string): string {
  const { doc, version } = tab();
  const made = suggestEdit(doc, replaced(doc, word).doc, { mine: () => true });
  if (typeof made === "string") throw new Error(made);
  const saved = post(caller, version, made.steps);
  if (!saved.ok) throw new Error(saved.message);
  const [id] = made.ids;
  if (id === undefined) throw new Error("no suggestion id");
  return id;
}

/** A suggestion's version as a page holding every tab reads it. */
const versionOf = (id: string) => {
  const read = readDoc(db, editor);
  if (!read.ok) throw new Error(read.message);
  return suggestionVersion(
    read.value.tabs.map((each) => [each.id, docOf(each.blocks.map((b) => b.node))] as const),
    id,
  );
};

/** Decides as the card does: naming the version the page holds now. */
const decide = (caller: Caller, id: string, decision: string) =>
  decideSuggestion(db, caller, id, decision, versionOf(id), at);

const logged = () =>
  db.select().from(steps).where(eq(steps.tab, "notes")).orderBy(desc(steps.version)).all();

describe("making a suggestion", () => {
  test("a replace in Suggesting mode strikes the old words and inserts the new ones", () => {
    const { doc } = tab();
    const made = suggestEdit(doc, replaced(doc, "Monday").doc, { mine: () => true });
    if (typeof made === "string") throw new Error(made);
    expect(suggestionsIn(made.doc)).toMatchObject([{ inserted: "Monday", deleted: "Friday" }]);
    expect(made.doc.textContent).toBe("The beds open on FridayMonday.");
    // Everything outside the editor reads the tab as before the suggestion.
    expect(settled(made.doc).eq(doc)).toBe(true);
    expect(toMarkdown(made.doc)).toBe("The beds open on Friday.\n");
  });

  test("deleting your own suggested words takes them out; a new block can't be suggested", () => {
    const { doc } = tab();
    const first = suggestEdit(doc, replaced(doc, "Monday").doc, { mine: () => true });
    if (typeof first === "string") throw new Error(first);
    const from = first.doc.textContent.indexOf("Monday") + 1;
    const again = suggestEdit(first.doc, new Transform(first.doc).delete(from, from + 6).doc, {
      mine: () => true,
    });
    if (typeof again === "string") throw new Error(again);
    expect(again.doc.textContent).toBe("The beds open on Friday.");
    expect(suggestionsIn(again.doc)).toMatchObject([{ inserted: "", deleted: "Friday" }]);
    const split = new Transform(doc).split(5).doc;
    expect(suggestEdit(doc, split, { mine: () => true })).toBeTypeOf("string");
  });
});

describe("a contributor only suggests", () => {
  test("their steps that make a suggestion are logged, and the server records them as its author", () => {
    const before = logged().length;
    const id = suggest(contributor, "Monday");
    expect(logged().length).toBeGreaterThan(before);
    expect(db.select().from(suggestions).where(eq(suggestions.id, id)).get()).toMatchObject({
      author: contributor.kind === "person" ? contributor.id : null,
      state: "open",
      tab: "notes",
    });
  });

  test("their plain edit is refused, and so is a change to someone else's suggestion", () => {
    const { doc, version } = tab();
    const plain = post(contributor, version, replaced(doc, "Monday").steps);
    expect(plain).toMatchObject({ ok: false, error: "forbidden" });

    suggest(other, "Monday");
    const now = tab();
    // Taking back Noor's suggestion is an editor's decision, not Sam's.
    const taken = new Transform(now.doc);
    rejectInto(taken, () => true);
    expect(post(contributor, now.version, taken.steps)).toMatchObject({
      ok: false,
      error: "forbidden",
    });
  });

  test("their suggestion can't lie over someone else's: not by steps, edit_doc or a whole-tab write", () => {
    const noors = suggest(other, "Monday");
    const { doc, version, rev } = tab();
    const inserted = suggestionsIn(doc).find((each) => each.id === noors);
    if (inserted === undefined) throw new Error("no suggestion");
    const from = doc.textContent.indexOf("Monday") + 1;

    // Crafted steps: Sam's deletion mark struck across Noor's inserted words.
    const crafted = new Transform(doc).addMark(
      from,
      from + "Monday".length,
      schema.marks["suggest_delete"]!.create({ id: "ssamcrafted", part: 0 }),
    );
    expect(post(contributor, version, crafted.steps)).toMatchObject({
      ok: false,
      error: "forbidden",
    });

    // The editor's own path: striking Noor's words is refused with a sentence.
    const struck = new Transform(doc).delete(from, from + "Monday".length).doc;
    expect(suggestEdit(doc, struck, { mine: (id) => id !== noors })).toBeTypeOf("string");

    // A contributor's agent replacing Noor's inserted words.
    const edited = editDoc(
      db,
      contributor,
      {
        opId: "over-noor-1",
        tab: "notes",
        ops: [
          {
            op: "replace",
            target: { kind: "find", text: "Monday" },
            with: { as: "text", content: "Tuesday" },
          },
        ],
      },
      at,
    );
    expect(edited).toMatchObject({ ok: false, refusal: { code: "suggest_shape" } });

    // A whole-tab write that leaves Noor's words out.
    const written = applyChanges(
      db,
      contributor,
      {
        rev,
        changes: [
          { op: "content", tab: "notes", blocks: [paragraph("p1", "The beds open on Friday.")] },
        ],
      },
      at,
    );
    expect(written).toMatchObject({ ok: false, error: "forbidden" });
    expect(tab().doc.eq(doc)).toBe(true);
  });

  test("an overlap already in the tab can shrink but not move onto other words of theirs", () => {
    const noors = suggest(other, "Monday");
    // Sam's own suggestion: taking out "beds ".
    const start = tab();
    const bedsAt = start.doc.textContent.indexOf("beds") + 1;
    const sams = suggestEdit(start.doc, new Transform(start.doc).delete(bedsAt, bedsAt + 5).doc, {
      mine: (id) => id !== noors,
    });
    if (typeof sams === "string") throw new Error(sams);
    const samsId = [...sams.ids][0];
    if (samsId === undefined) throw new Error("no suggestion id");
    expect(post(contributor, start.version, sams.steps)).toMatchObject({ ok: true });

    // An overlap from before the check: Sam's deletion struck across "Mo" of Noor's "Monday".
    const seeded = tab();
    const from = seeded.doc.textContent.indexOf("Monday") + 1;
    const strike = schema.marks["suggest_delete"]!.create({ id: samsId, part: 0 });
    const seed = new Transform(seeded.doc).addMark(from, from + 2, strike);
    expect(post(editor, seeded.version, seed.steps)).toMatchObject({ ok: true });

    // Moving it onto "nd", the same length over the same suggestion of Noor's, is refused.
    const now = tab();
    const moved = new Transform(now.doc)
      .removeMark(from, from + 2, strike)
      .addMark(from + 2, from + 4, strike);
    expect(post(contributor, now.version, moved.steps)).toMatchObject({
      ok: false,
      error: "forbidden",
    });
    expect(tab().doc.eq(now.doc)).toBe(true);

    // Taking it back off Noor's words is Sam's to do.
    const shrunk = new Transform(now.doc).removeMark(from, from + 2, strike);
    expect(post(contributor, now.version, shrunk.steps)).toMatchObject({ ok: true });
  });

  test("their whole-tab write becomes one suggestion", () => {
    const { rev } = tab();
    const written = applyChanges(
      db,
      contributor,
      {
        rev,
        changes: [
          { op: "content", tab: "notes", blocks: [paragraph("p1", "The beds open on Monday.")] },
        ],
      },
      at,
    );
    expect(written.ok).toBe(true);
    const { doc } = tab();
    expect(suggestionsIn(doc)).toMatchObject([{ inserted: "Monday", deleted: "Friday" }]);
    expect(settled(doc).textContent).toBe("The beds open on Friday.");
    // Tabs and settings are not theirs to change.
    expect(
      applyChanges(db, contributor, { changes: [{ op: "settings", wide: true }] }, at),
    ).toMatchObject({ ok: false, error: "forbidden" });
  });
});

describe("deciding a suggestion", () => {
  test("an editor's accept and reject are server-made steps in the log", () => {
    const accepted = suggest(contributor, "Monday");
    const before = logged()[0]?.version ?? 0;
    const decided = decide(editor, accepted, "accept");
    expect(decided.ok).toBe(true);
    const after = logged();
    expect(after[0]?.version).toBeGreaterThan(before);
    expect(after[0]?.client).toStartWith("server-");
    expect(after[0]?.author).toBe(editor.kind === "person" ? editor.id : "");
    expect(tab().doc.textContent).toBe("The beds open on Monday.");
    expect(suggestionsIn(tab().doc)).toEqual([]);
    expect(db.select().from(suggestions).where(eq(suggestions.id, accepted)).get()?.state).toBe(
      "accepted",
    );

    const rejected = suggest(contributor, "Sunday");
    expect(decide(editor, rejected, "reject").ok).toBe(true);
    expect(tab().doc.textContent).toBe("The beds open on Monday.");
    expect(suggestionsIn(tab().doc)).toEqual([]);
  });

  test("a contributor neither accepts nor rejects, and withdraws only their own", () => {
    const id = suggest(contributor, "Monday");
    expect(decide(contributor, id, "accept")).toMatchObject({
      ok: false,
      error: "forbidden",
    });
    expect(decide(other, id, "withdraw")).toMatchObject({
      ok: false,
      error: "forbidden",
    });
    expect(decideSuggestion(db, contributor, id, "withdraw", undefined, at).ok).toBe(true);
    expect(tab().doc.textContent).toBe("The beds open on Friday.");
  });

  test("an accept is refused while someone's words sit inside what it deletes", () => {
    const id = suggest(contributor, "Monday");
    const { doc, version } = tab();
    // The editor types inside the struck "Friday", in editing mode: their words carry no mark.
    const inside = doc.textContent.indexOf("Friday") + 1 + 3;
    const typed = new Transform(doc).insert(inside, schema.text("!"));
    expect(post(editor, version, typed.steps).ok).toBe(true);
    expect(typedInDeleted(tab().doc, id)).toBe(true);
    expect(decide(editor, id, "accept")).toMatchObject({
      ok: false,
      error: "conflict",
    });
    expect(decide(editor, id, "reject").ok).toBe(true);
  });
});

describe("a decision names the suggestion it reviewed", () => {
  test("a suggestion revised after it was read is refused with what it says now", () => {
    const id = suggest(contributor, "Monday");
    const read = versionOf(id);
    // Its author revises it: their own inserted word goes, another takes its place.
    const { doc, version } = tab();
    const from = doc.textContent.indexOf("Monday") + 1;
    const revised = suggestEdit(
      doc,
      new Transform(doc).replaceWith(from, from + 6, schema.text("Sunday")).doc,
      { mine: (each) => each === id },
    );
    if (typeof revised === "string") throw new Error(revised);
    expect(post(contributor, version, revised.steps).ok).toBe(true);
    expect(suggestionsIn(tab().doc)).toMatchObject([{ id, inserted: "Sunday" }]);

    expect(decideSuggestion(db, editor, id, "accept", read, at)).toMatchObject({
      ok: false,
      error: "conflict",
      reason: "changed",
      current: {
        id,
        version: versionOf(id),
        parts: [
          { tab: "notes", title: "Notes", block: "p1", inserted: "Sunday", deleted: "Friday" },
        ],
      },
    });
    expect(tab().doc.textContent).toContain("Sunday");
    expect(decide(editor, id, "accept").ok).toBe(true);
    expect(tab().doc.textContent).toBe("The beds open on Sunday.");
  });

  test("a deletion shortened under the editor's eyes is a new version too", () => {
    const { doc, version } = tab();
    const strike = new Transform(doc).delete(1, 1 + "The beds ".length).doc;
    const made = suggestEdit(doc, strike, { mine: () => true });
    if (typeof made === "string") throw new Error(made);
    expect(post(contributor, version, made.steps).ok).toBe(true);
    const [id] = made.ids;
    if (id === undefined) throw new Error("no id");
    const read = versionOf(id);
    // An editor takes "beds " out of the struck words directly: the accept would now strike less.
    const now = tab();
    const beds = now.doc.textContent.indexOf("beds") + 1;
    expect(post(editor, now.version, new Transform(now.doc).delete(beds, beds + 5).steps).ok).toBe(
      true,
    );
    expect(typedInDeleted(tab().doc, id)).toBe(false);
    expect(decideSuggestion(db, editor, id, "accept", read, at)).toMatchObject({
      ok: false,
      reason: "changed",
      current: { parts: [{ tab: "notes", deleted: "The " }] },
    });
  });

  test("the same words in another tab are another version", () => {
    const id = suggest(contributor, "Monday");
    const { doc } = tab();
    // A block moved to another tab, words and block id unchanged, is not what the editor read.
    expect(suggestionVersion([["plots", doc]], id)).not.toBe(
      suggestionVersion([["notes", doc]], id),
    );
  });
});

/** One agent call by the contributor that changes Friday in both tabs: one suggestion. */
const suggestBoth = () => {
  const edited = editDoc(
    db,
    contributor,
    {
      opId: "both-tabs-1",
      ops: ["notes", "plots"].map((each) => ({
        op: "replace",
        tab: each,
        target: { kind: "find", text: "Friday" },
        with: { as: "text", content: "Monday" },
      })),
    },
    at,
  );
  if (!edited.ok) throw new Error(edited.refusal.message);
  return String(edited.value["suggestion"]);
};
const docIn = (each: string) => {
  const read = readDoc(db, editor);
  if (!read.ok) throw new Error(read.message);
  const found = read.value.tabs.find((t) => t.id === each);
  return docOf(found?.blocks.map((b) => b.node) ?? []);
};

describe("a suggestion over several tabs", () => {
  beforeEach(() => {
    const made = applyChanges(
      db,
      editor,
      {
        changes: [
          { op: "tab", id: "plots", title: "Plots", sort: "n" },
          { op: "content", tab: "plots", blocks: [paragraph("q1", "Water on Friday.")] },
        ],
      },
      at,
    );
    if (!made.ok) throw new Error(made.message);
  });

  test("is accepted in every tab in one rev", () => {
    const id = suggestBoth();
    expect(suggestionsIn(docIn("plots"))).toMatchObject([{ id }]);
    const rev = tab().rev;
    const decided = decide(editor, id, "accept");
    expect(decided).toMatchObject({ ok: true, value: { rev: rev + 1 } });
    if (decided.ok) expect(decided.value.tabs.toSorted()).toEqual(["notes", "plots"]);
    expect(docIn("notes").textContent).toBe("The beds open on Monday.");
    expect(docIn("plots").textContent).toBe("Water on Monday.");
    expect(suggestionsIn(docIn("notes"))).toEqual([]);
    expect(suggestionsIn(docIn("plots"))).toEqual([]);
  });

  test("reads in every tab it changes, from whichever tab the agent reads", () => {
    const id = suggestBoth();
    for (const each of ["notes", "plots"]) {
      const read = readDocTool(db, editor, { tab: each });
      if (!read.ok) throw new Error(read.refusal.message);
      expect(read.value["suggestions"]).toEqual([
        expect.objectContaining({
          id,
          version: versionOf(id),
          parts: [
            { tab: "notes", title: "Notes", block: "p1", inserted: "Monday", deleted: "Friday" },
            { tab: "plots", title: "Plots", block: "q1", inserted: "Monday", deleted: "Friday" },
          ],
        }),
      ]);
    }
  });

  test("a stale decision is answered with each tab's part, as the read lists them", () => {
    const id = suggestBoth();
    const decided = decideSuggestion(db, editor, id, "accept", "stale", at);
    expect(decided).toMatchObject({ ok: false, reason: "changed" });
    if (decided.ok) return;
    expect(decided.current?.parts.toSorted((a, b) => a.tab.localeCompare(b.tab))).toEqual([
      { tab: "notes", title: "Notes", block: "p1", inserted: "Monday", deleted: "Friday" },
      { tab: "plots", title: "Plots", block: "q1", inserted: "Monday", deleted: "Friday" },
    ]);
  });

  test("is refused whole when one tab has words inside what it strikes", () => {
    const id = suggestBoth();
    const plots = readDoc(db, editor);
    if (!plots.ok) throw new Error(plots.message);
    const version = plots.value.tabs.find((t) => t.id === "plots")?.version ?? 0;
    const doc = docIn("plots");
    const inside = doc.textContent.indexOf("Friday") + 1 + 3;
    const typed = new Transform(doc).insert(inside, schema.text("!"));
    const saved = acceptSteps(
      db,
      editor,
      {
        tab: "plots",
        version,
        steps: typed.steps.map((step) => step.toJSON()),
        client: "page-testclient1",
      },
      at,
    );
    expect(saved.ok).toBe(true);
    const before = docIn("notes");
    expect(decide(editor, id, "accept")).toMatchObject({ ok: false, reason: "typed_in_deleted" });
    expect(docIn("notes").eq(before)).toBe(true);
    expect(suggestionsIn(docIn("notes"))).toMatchObject([{ id }]);
  });
});

describe("restoring a revision with a decided suggestion", () => {
  test("opens its record again, still its author's, to be decided again", () => {
    const id = suggest(contributor, "Monday");
    const suggested = tab().rev;
    expect(decide(editor, id, "accept").ok).toBe(true);
    const record = () => db.select().from(suggestions).where(eq(suggestions.id, id)).get();
    expect(record()?.state).toBe("accepted");

    const restored = restoreTab(db, editor, "notes", suggested, at);
    expect(restored).toMatchObject({ ok: true, value: { reopened: true } });
    expect(suggestionsIn(tab().doc)).toMatchObject([{ id, inserted: "Monday", deleted: "Friday" }]);
    expect(record()).toMatchObject({
      state: "open",
      author: contributor.kind === "person" ? contributor.id : "",
      decidedBy: null,
      decidedAt: null,
    });
    expect(decide(editor, id, "reject").ok).toBe(true);
    expect(tab().doc.textContent).toBe("The beds open on Friday.");
  });
});

describe("an agent's suggestion", () => {
  test("edit_doc with suggest is one card an editor decides with decide_suggestion", () => {
    const edited = editDoc(
      db,
      contributor,
      {
        opId: "suggest-call-1",
        tab: "notes",
        ops: [
          {
            op: "replace",
            target: { kind: "find", text: "Friday" },
            with: { as: "text", content: "Saturday" },
          },
        ],
      },
      at,
    );
    if (!edited.ok) throw new Error(edited.refusal.message);
    const id = edited.value["suggestion"];
    expect(id).toBeTypeOf("string");
    expect(suggestionsIn(tab().doc)).toMatchObject([
      { id, inserted: "Saturday", deleted: "Friday" },
    ]);
    // The answer outlines the block as stored, so its hash guards the next call.
    const wrote = (edited.value["ops"] as { wrote: { h: string }[] }[])[0]?.wrote[0];
    const stored = readDoc(db, editor);
    if (!stored.ok) throw new Error(stored.message);
    const p1 = stored.value.tabs.find((each) => each.id === "notes")?.blocks[0];
    expect(wrote?.h).toBe(p1?.h);

    // An editor's agent cannot overwrite the words while the suggestion is open.
    const over = editDoc(
      db,
      editor,
      {
        opId: "direct-call-1",
        tab: "notes",
        ops: [
          {
            op: "replace",
            target: { kind: "find", text: "beds" },
            with: { as: "text", content: "plots" },
          },
        ],
      },
      at,
    );
    expect(over).toMatchObject({ ok: false, refusal: { code: "suggestion_pending" } });

    // Without the version it read, the decision is refused; with it, it lands.
    expect(decideTool(db, editor, { id, decision: "accept" }, at)).toMatchObject({
      ok: false,
      refusal: { code: "bad_request" },
    });
    const outline = readDocTool(db, editor, { tab: "notes" });
    if (!outline.ok) throw new Error(outline.refusal.message);
    const [listed] = outline.value["suggestions"] as { id: string; version: string }[];
    expect(listed).toMatchObject({ id, version: versionOf(id as string) });
    expect(
      decideTool(db, editor, { id, decision: "accept", version: listed?.version }, at).ok,
    ).toBe(true);
    expect(tab().doc.textContent).toBe("The beds open on Saturday.");
  });

  test("a contributor's agent revises its own suggestion; the old version's decision is refused", () => {
    const replace = (find: string, content: string) =>
      editDoc(
        db,
        contributor,
        {
          opId: `revise-${find}`,
          tab: "notes",
          ops: [
            { op: "replace", target: { kind: "find", text: find }, with: { as: "text", content } },
          ],
        },
        at,
      );
    const first = replace("Friday", "Saturday");
    if (!first.ok) throw new Error(first.refusal.message);
    const id = first.value["suggestion"] as string;
    const read = versionOf(id);

    const revised = replace("Saturday", "Sunday");
    if (!revised.ok) throw new Error(revised.refusal.message);
    const { doc } = tab();
    expect(doc.textContent).not.toContain("Saturday");
    expect(
      suggestionsIn(doc)
        .map((each) => each.inserted)
        .join(""),
    ).toBe("Sunday");
    expect(settled(doc).textContent).toBe("The beds open on Friday.");

    expect(decideTool(db, editor, { id, decision: "accept", version: read }, at)).toMatchObject({
      ok: false,
      refusal: { code: "suggestion_changed" },
    });
  });

  test("a contributor's whole-tab write revises their own suggestion", () => {
    const write = (text: string) =>
      applyChanges(
        db,
        contributor,
        {
          rev: tab().rev,
          changes: [{ op: "content", tab: "notes", blocks: [paragraph("p1", text)] }],
        },
        at,
      );
    expect(write("The beds open on Monday.").ok).toBe(true);
    expect(write("The beds open on Tuesday.").ok).toBe(true);
    const { doc } = tab();
    expect(doc.textContent).not.toContain("Monday");
    expect(settled(doc).textContent).toBe("The beds open on Friday.");
  });
});

// What a browser's Backspace and Delete do in a paragraph: one character, the caret mapped.
const deleteCharBackward: Command = (s, dispatch) => {
  const head = s.selection.head;
  dispatch?.(s.tr.delete(head - 1, head));
  return true;
};
const deleteCharForward: Command = (s, dispatch) => {
  const head = s.selection.head;
  dispatch?.(s.tr.delete(head, head + 1));
  return true;
};

const start = () =>
  EditorState.create({
    doc: docOf([paragraph("p1", "The beds open on Friday.")]),
    plugins: [history()],
  });
const run = (state: EditorState, command: Command): EditorState => {
  let next = state;
  command(state, (tr) => {
    const out = rewrite(state, tr);
    if (out !== null) next = state.apply(out);
  });
  return next;
};

const caretAfter = (state: EditorState, text: string) =>
  run(state, (s, dispatch) => {
    dispatch?.(
      s.tr.setSelection(
        TextSelection.create(s.doc, s.doc.textContent.indexOf(text) + 1 + text.length),
      ),
    );
    return true;
  });

describe("Suggesting mode in the editor", () => {
  const made = new Set<string>();
  setSuggesting({
    on: true,
    mine: (id) => made.has(id),
    made: (ids) => ids.forEach((id) => made.add(id)),
    refused: () => undefined,
  });
  /** Dispatches as the editor does: the rewritten transaction, or nothing. */

  test("typing, Backspace and Delete become one suggestion, and undo takes it back", () => {
    let state = caretAfter(start(), "Friday");
    state = run(state, (s, dispatch) => (dispatch?.(s.tr.insertText("!")), true));
    expect(suggestionsIn(state.doc)).toMatchObject([{ inserted: "!" }]);
    // Backspace twice: the "!" was the person's own and goes; then "y" is struck, the caret before it.
    state = run(state, deleteCharBackward);
    expect(suggestionsIn(state.doc)).toEqual([]);
    state = run(state, deleteCharBackward);
    state = run(state, deleteCharBackward);
    expect(suggestionsIn(state.doc)).toMatchObject([{ deleted: "ay" }]);
    expect(state.selection.head).toBe(state.doc.textContent.indexOf("Friday") + 1 + 4);
    // Undo takes back the person's own steps, as suggestions they are.
    for (let k = 0; k < 6; k++) state = run(state, undo);
    expect(state.doc.textContent).toBe("The beds open on Friday.");
    expect(suggestionsIn(state.doc)).toEqual([]);
  });

  test("Delete moves past the words it struck; Enter is refused", () => {
    let state = caretAfter(start(), "open ");
    state = run(state, deleteCharForward);
    state = run(state, deleteCharForward);
    expect(suggestionsIn(state.doc)).toMatchObject([{ deleted: "on" }]);
    expect(state.selection.head).toBe(state.doc.textContent.indexOf("on F") + 1 + 2);
    const split = run(state, (s, dispatch) => (dispatch?.(s.tr.split(s.selection.head)), true));
    expect(split.doc.eq(state.doc)).toBe(true);
  });

  test("words in a code block can't be suggested", () => {
    const code: NodeJson = {
      type: "code_block",
      attrs: { id: "c1", language: null },
      content: [{ type: "text", text: "x = 1" }],
    };
    const before = docOf([code]);
    const after = new Transform(before).insert(6, schema.text("2")).doc;
    expect(suggestEdit(before, after, { mine: () => true })).toBeTypeOf("string");
  });
});
