import { expect, test } from "bun:test";
import { collab, getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import { EditorState, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { maxOptions, schema } from "../doc/schema";
import {
  type BlockKind,
  chooseOption,
  columnDropdowns,
  fitCrop,
  newDropdown,
  placeBlock,
  sharedOptions,
  turnInto,
} from "./commands";

const start = () => {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", { id: "kept1", align: "center" }, schema.text("Spring plan")),
  ]);
  return EditorState.create({ doc, selection: TextSelection.create(doc, 3) });
};
const turn = (state: EditorState, kind: BlockKind) => {
  let next = state;
  expect(turnInto(kind)(state, (tr) => (next = state.apply(tr)))).toBe(true);
  return next;
};

test("turning a block into another kind keeps its id, and its alignment where it can", () => {
  const asHeading = turn(start(), { kind: "heading", level: 2 });
  expect(asHeading.doc.child(0).type.name).toBe("heading");
  expect(asHeading.doc.child(0).attrs).toMatchObject({ id: "kept1", level: 2, align: "center" });
  const asCode = turn(asHeading, { kind: "code" });
  expect(asCode.doc.child(0).attrs).toMatchObject({ id: "kept1", language: null });
  const back = turn(asCode, { kind: "text", type: "paragraph" });
  expect(back.doc.child(0).attrs).toEqual({ id: "kept1", align: null });
  expect(back.doc.textContent).toBe("Spring plan");
});

const dropdown = (options: string[], value: string | null = null) =>
  schema.nodes["dropdown"]!.create({ value, options });

test("the dropdowns down a table column share one option list; other columns keep theirs", () => {
  const cell = (header: boolean, ...inline: ReturnType<typeof dropdown>[]) =>
    schema.node(header ? "table_header" : "table_cell", null, [
      schema.node("paragraph", { id: `p${Math.random().toString(36).slice(2, 8)}` }, inline),
    ]);
  const row = (...cells: ReturnType<typeof cell>[]) => schema.node("table_row", null, cells);
  const table = schema.node("table", { id: "t1" }, [
    row(cell(true), cell(true)),
    row(cell(false, dropdown(["To do", "Doing"])), cell(false, dropdown(["Low", "High"]))),
    row(cell(false, dropdown(["Doing", "Done"], "Done")), cell(false)),
  ]);
  const doc = schema.node("doc", null, [table]);
  let inFirst = -1;
  doc.descendants((node, pos) => {
    if (inFirst < 0 && node.type.name === "dropdown") inFirst = pos;
    return true;
  });
  const column = columnDropdowns(doc, inFirst);
  expect(column.map((each) => each.node.attrs["value"])).toEqual([null, "Done"]);
  expect(sharedOptions(column)).toEqual(["To do", "Doing", "Done"]);
  // A new dropdown in the second column's empty cell takes that column's list.
  let empty = -1;
  doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && node.content.size === 0) empty = pos + 1;
    return true;
  });
  expect(newDropdown(doc, empty).attrs["options"]).toEqual(["Low", "High"]);
  expect(newDropdown(doc, 0).attrs["options"]).toEqual(["Not started", "In progress", "Done"]);
});

/** A table whose first column holds a dropdown in each body row, all sharing `options`. */
const statusCell = (role: string, ...inline: ReturnType<typeof dropdown>[]) =>
  schema.node(role, null, [schema.node("paragraph", { id: `p${role}${inline.length}` }, inline)]);
const statusTable = (options: string[], rows = 2) => {
  const row = (...cells: ReturnType<typeof statusCell>[]) => schema.node("table_row", null, cells);
  const body = Array.from({ length: rows }, () =>
    row(statusCell("table_cell", dropdown(options)), statusCell("table_cell")),
  );
  const head = row(statusCell("table_header"), statusCell("table_header"));
  return schema.node("doc", null, [schema.node("table", { id: "t1" }, [head, ...body])]);
};
const chips = (state: EditorState) => {
  const found: { pos: number; attrs: Record<string, unknown> }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "dropdown") found.push({ pos, attrs: node.attrs });
    return true;
  });
  return found;
};
const chose = (state: EditorState, pos: number, value: string, added?: string) => {
  const tr = chooseOption(state, pos, value, added);
  if (typeof tr === "string") throw new Error(tr);
  return state.apply(tr);
};

/** A page's unconfirmed steps, as prosemirror-collab sends them. */
const take = (state: EditorState) => {
  const sent = sendableSteps(state);
  if (!sent) throw new Error("Nothing to send.");
  return { steps: [...sent.steps], ids: sent.steps.map(() => sent.clientID) };
};
/** Confirmed steps reaching a page, its own unconfirmed ones rebased over them. */
const receive = (state: EditorState, from: ReturnType<typeof take>) =>
  state.apply(receiveTransaction(state, from.steps, from.ids));

test("one person adds an option while another picks a value: both stay after the rebase", () => {
  const doc = statusTable(["To do", "Done"]);
  const page = (clientID: string) =>
    EditorState.create({ doc, plugins: [collab({ version: 0, clientID })] });
  let robin = page("robin");
  let sam = page("sam");
  const [first, second] = chips(robin).map((each) => each.pos);
  if (first === undefined || second === undefined) throw new Error("No dropdowns.");
  // Robin adds "Blocked" to the column from the first chip; Sam picks "Done" on the second.
  robin = chose(robin, first, "Blocked", "Blocked");
  sam = chose(sam, second, "Done");
  // Sam's steps reach the server first; Robin's are rebased over them, then reach Sam.
  const fromSam = take(sam);
  robin = receive(robin, fromSam);
  sam = receive(sam, fromSam);
  const fromRobin = take(robin);
  robin = receive(robin, fromRobin);
  sam = receive(sam, fromRobin);
  expect(getVersion(robin)).toBe(getVersion(sam));
  expect(robin.doc.eq(sam.doc)).toBe(true);
  expect(chips(robin).map((each) => each.attrs)).toEqual([
    { value: "Blocked", options: ["To do", "Done", "Blocked"] },
    { value: "Done", options: ["To do", "Done", "Blocked"] },
  ]);
});

test("an option past what a column's dropdowns hold is refused, and no list changes", () => {
  const full = Array.from({ length: maxOptions }, (_, n) => `Stage ${n + 1}`);
  const state = EditorState.create({ doc: statusTable(full) });
  const [first, second] = chips(state).map((each) => each.pos);
  if (first === undefined || second === undefined) throw new Error("No dropdowns.");
  expect(chooseOption(state, first, "Shipped", "Shipped")).toBe(
    `The dropdowns in a column share at most ${maxOptions} options.`,
  );
  // Picking one already there still works, and only that chip's value moves.
  const picked = chose(state, second, "Stage 3");
  expect(chips(picked).map((each) => each.attrs)).toEqual([
    { value: null, options: full },
    { value: "Stage 3", options: full },
  ]);
});

const p = (id: string, text = "") =>
  schema.node("paragraph", { id }, text ? schema.text(text) : undefined);
const picture = (id: string) =>
  schema.nodes["image"]!.create({ id, file: "fil_a1", alt: "", caption: "" });
const names = (state: EditorState) => {
  const out: string[] = [];
  state.doc.forEach((node) => out.push(`${node.type.name}:${node.textContent}`));
  return out;
};

test("an uploaded block at the end of a tab gets a paragraph after it to type on", () => {
  const state = EditorState.create({ doc: schema.node("doc", null, [p("a1", "Plan")]) });
  const next = state.apply(placeBlock(state.tr, state.doc.content.size, picture("i1")));
  expect(names(next)).toEqual(["paragraph:Plan", "image:", "paragraph:"]);
});

test("an uploaded block dropped on an empty paragraph goes before it, which is then typed on", () => {
  const state = EditorState.create({
    doc: schema.node("doc", null, [p("a1", "Plan"), p("a2"), p("a3", "Then")]),
  });
  const at = state.doc.child(0).nodeSize;
  const next = state.apply(placeBlock(state.tr, at, picture("i1")));
  expect(names(next)).toEqual(["paragraph:Plan", "image:", "paragraph:", "paragraph:Then"]);
});

test("files uploaded together keep their placeholders and land in order, one paragraph after", () => {
  for (const doc of [
    schema.node("doc", null, [p("a1", "Plan")]),
    schema.node("doc", null, [p("a1", "Plan"), p("a2"), p("a3", "Then")]),
  ]) {
    const at = doc.child(0).nodeSize;
    // Three placeholders at one place, as the uploads plugin puts them: widgets after the caret.
    let set = DecorationSet.create(
      doc,
      [1, 2, 3].map((n) => Decoration.widget(at, () => null as never, { upload: n, side: n })),
    );
    let state = EditorState.create({ doc });
    for (const n of [1, 2, 3]) {
      const found = set.find(undefined, undefined, (spec) => spec["upload"] === n)[0];
      expect(found).toBeDefined();
      const tr = placeBlock(state.tr, found!.from, picture(`i${n}`));
      state = state.apply(tr);
      set = set.map(tr.mapping, tr.doc);
    }
    const tail = doc.childCount === 1 ? ["paragraph:"] : ["paragraph:", "paragraph:Then"];
    expect(names(state)).toEqual(["paragraph:Plan", "image:", "image:", "image:", ...tail]);
    const ids: string[] = [];
    state.doc.forEach((node) => {
      if (node.type.name === "image") ids.push(String(node.attrs["id"]));
    });
    expect(ids).toEqual(["i1", "i2", "i3"]);
  }
});

test("a crop is stored inside the picture, at least a sliver, and none when it keeps it all", () => {
  expect(fitCrop({ x: 0.9, y: -0.2, w: 0.3, h: 0.01 })).toEqual({ x: 0.7, y: 0, w: 0.3, h: 0.05 });
  expect(fitCrop({ x: 0, y: 0, w: 1, h: 1 })).toBeNull();
  expect(fitCrop({ x: 0.123456, y: 0.1, w: 0.5, h: 0.5 })).toEqual({
    x: 0.1235,
    y: 0.1,
    w: 0.5,
    h: 0.5,
  });
  // Every crop fitCrop answers is one the schema keeps.
  const image = schema.nodes["image"]!.create({
    id: "i1",
    file: "fil_a1",
    crop: fitCrop({ x: 0.97, y: 0.97, w: 0.2, h: 0.2 }),
  });
  expect(() => image.check()).not.toThrow();
});
