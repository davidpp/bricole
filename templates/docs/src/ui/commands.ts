// The editing commands the slash menu, the selection toolbar and the keymap share: turning the
// current block into another kind, inserting blocks, and marks with an attribute.
import { setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import type { Attrs, MarkType, Node, NodeType } from "prosemirror-model";
import { wrapInList } from "prosemirror-schema-list";
import { type Command, type EditorState, TextSelection, type Transaction } from "prosemirror-state";
import { TableMap } from "prosemirror-tables";
import { insertPoint } from "prosemirror-transform";
import { maxOptions, newId, schema } from "../doc/schema";

const nodes = schema.nodes;
const type = (name: string): NodeType => {
  const found = nodes[name];
  if (found === undefined) throw new Error(`No ${name} node.`);
  return found;
};
const markType = (name: string): MarkType => {
  const found = schema.marks[name];
  if (found === undefined) throw new Error(`No ${name} mark.`);
  return found;
};

export const paragraph = type("paragraph");
export const heading = type("heading");
export const listItem = type("list_item");
export const marks = {
  strong: markType("strong"),
  em: markType("em"),
  underline: markType("underline"),
  strike: markType("strike"),
  code: markType("code"),
  link: markType("link"),
  highlight: markType("highlight"),
  color: markType("color"),
};

/** A textblock's attributes as another type: `attrs`, plus its id and alignment when both have them. */
export function keptAttrs(old: Node, to: NodeType, attrs: Attrs | null = null): Attrs {
  const next: Record<string, unknown> = { ...attrs };
  for (const name of ["id", "align"])
    if (to.spec.attrs?.[name] !== undefined && name in old.attrs && !(name in next))
      next[name] = old.attrs[name];
  return next;
}

/**
 * setBlockType that keeps each block's identity: a paragraph turned into a heading or code keeps
 * its id, so links and comments to it hold, and its alignment where the new type has one.
 */
export function setType(to: NodeType, attrs: Attrs | null = null): Command {
  return (state, dispatch) => {
    if (!setBlockType(to, attrs)(state)) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const { $from, $to } of state.selection.ranges)
        tr.setBlockType($from.pos, $to.pos, to, (old) => keptAttrs(old, to, attrs));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

/** Whether `mark` covers the selection, or is stored for the next typed text. */
export function markActive(state: EditorState, mark: MarkType): boolean {
  const { from, $from, to, empty } = state.selection;
  if (empty) return !!mark.isInSet(state.storedMarks ?? $from.marks());
  return state.doc.rangeHasMark(from, to, mark);
}

/** The attribute of `mark` in the selection, as far as one mark is found. */
export function markAttr(state: EditorState, mark: MarkType, name: string): unknown {
  const { from, to, $from, empty } = state.selection;
  let found: unknown = null;
  if (empty) return mark.isInSet(state.storedMarks ?? $from.marks())?.attrs[name] ?? null;
  state.doc.nodesBetween(from, to, (node) => {
    const present = mark.isInSet(node.marks);
    if (present && found === null) found = present.attrs[name];
  });
  return found;
}

/** Sets a mark with attributes over the selection, replacing one of the same type; null removes it. */
export function setMark(mark: MarkType, attrs: Attrs | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (dispatch) {
      const tr = state.tr;
      if (empty) {
        tr.removeStoredMark(mark);
        if (attrs) tr.addStoredMark(mark.create(attrs));
      } else {
        tr.removeMark(from, to, mark);
        if (attrs) tr.addMark(from, to, mark.create(attrs));
      }
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export const toggle = (mark: MarkType): Command => toggleMark(mark);

/** The innermost textblock the selection starts in, and the block that holds it at the top. */
export function currentBlock(state: EditorState): { node: Node; pos: number } | null {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    if (node.isTextblock) return { node, pos: $from.before(depth) };
  }
  return null;
}

/** Sets the alignment of every paragraph and heading in the selection; null clears it. */
export function setAlign(align: string | null): Command {
  return (state, dispatch) => {
    const { from, to } = state.selection;
    const tr = state.tr;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type === paragraph || node.type === heading)
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, align });
      return true;
    });
    if (!tr.docChanged) return false;
    dispatch?.(tr);
    return true;
  };
}

/** What a block kind does to the current block: set its type, or wrap it. */
export type BlockKind =
  | { kind: "text"; type: "paragraph" }
  | { kind: "heading"; level: number }
  | { kind: "list"; type: "bullet_list" | "ordered_list" | "check_list" }
  | { kind: "wrap"; type: "blockquote" | "callout" | "toggle" | "instructions" }
  | { kind: "code"; language?: string }
  | { kind: "insert"; type: "horizontal_rule" | "toc" | "table" }
  | { kind: "diagram" }
  | { kind: "chart" }
  | { kind: "chip"; type: "date" | "dropdown" };

export function turnInto(kind: BlockKind): Command {
  return (state, dispatch) => {
    switch (kind.kind) {
      case "text":
        return setType(paragraph)(state, dispatch);
      case "heading":
        return setType(heading, { level: kind.level })(state, dispatch);
      case "code":
        return setType(type("code_block"), kind.language ? { language: kind.language } : null)(
          state,
          dispatch,
        );
      case "diagram":
        return insertNode(
          type("diagram").create(
            { id: newId() },
            schema.text("flowchart LR\n  A[Draft] --> B[Review] --> C[Shared]"),
          ),
          true,
        )(state, dispatch);
      case "chart":
        return insertNode(sampleChart())(state, dispatch);
      case "chip":
        return insertChip(
          kind.type === "date" ? today() : newDropdown(state.doc, state.selection.from),
        )(state, dispatch);
      case "list": {
        const list = type(kind.type === "ordered_list" ? "ordered_list" : "bullet_list");
        const checked = kind.type === "check_list" ? false : null;
        return wrapInList(list)(state, (tr) => {
          if (checked !== null) {
            // Mark the new items as check items.
            const { from, to } = tr.selection;
            tr.doc.nodesBetween(from, to, (node, pos) => {
              if (node.type === listItem && node.attrs["checked"] === null)
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked });
              return true;
            });
          }
          dispatch?.(tr.scrollIntoView());
        });
      }
      case "wrap":
        if (kind.type === "toggle") return wrapInToggle(state, dispatch);
        return wrapIn(type(kind.type))(state, dispatch);
      case "insert":
        return insertBlock(kind.type)(state, dispatch);
    }
  };
}

/** Toggles a reader has opened, by block id, for this page's life: opening one is nobody else's. */
export const openToggles = new Set<string>();

/** Wraps the current textblock in a toggle: it becomes the summary, with an empty body after it. */
const wrapInToggle: Command = (state, dispatch) => {
  const block = currentBlock(state);
  if (block === null || block.node.type !== paragraph) return false;
  const { pos, node } = block;
  if (dispatch) {
    const id = newId();
    // The writer who makes a toggle sees its body, to fill it.
    openToggles.add(id);
    const toggleNode = type("toggle").create({ id }, [node, paragraph.create({ id: newId() })]);
    const tr = state.tr.replaceWith(pos, pos + node.nodeSize, toggleNode);
    tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 2 + node.content.size)));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

function table(rows: number, cols: number): Node {
  const cell = (header: boolean) =>
    type(header ? "table_header" : "table_cell").create(null, paragraph.create({ id: newId() }));
  return type("table").create(
    { id: newId() },
    Array.from({ length: rows }, (_, r) =>
      type("table_row").create(
        null,
        Array.from({ length: cols }, () => cell(r === 0)),
      ),
    ),
  );
}

/** Puts a block in place of an empty paragraph, or after the current block, and a paragraph after it. */
export function insertBlock(name: "horizontal_rule" | "toc" | "table"): Command {
  return insertNode(name === "table" ? table(3, 3) : type(name).create({ id: newId() }));
}

/**
 * Puts `node` in place of an empty paragraph, or after the current block, with a paragraph after
 * it. The caret goes into its first textblock when `inside` (a table's first cell, a diagram's
 * source), else to the paragraph after it. The node is checked first: a schema default alone (a
 * chart with no definition) is not a valid block.
 */
export function insertNode(node: Node, inside = node.type.name === "table"): Command {
  return (state, dispatch) => {
    const block = currentBlock(state);
    if (block === null) return false;
    try {
      node.check();
    } catch {
      return false;
    }
    if (dispatch) {
      const empty = block.node.type === paragraph && block.node.content.size === 0;
      const at = empty ? block.pos : block.pos + block.node.nodeSize;
      const tr = empty
        ? state.tr.replaceWith(block.pos, block.pos + block.node.nodeSize, node)
        : state.tr.insert(at, node);
      const after = at + node.nodeSize;
      if (tr.doc.nodeAt(after)?.type !== paragraph)
        tr.insert(after, paragraph.create({ id: newId() }));
      // Into the first cell of a table or the end of a diagram's source, otherwise the paragraph after.
      const into = node.type.name === "table" ? at + 4 : at + node.nodeSize - 1;
      tr.setSelection(TextSelection.near(tr.doc.resolve(inside ? into : after + 1)));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

const emptyParagraph = (candidate: Node | null | undefined) =>
  candidate?.type.name === "paragraph" && candidate.content.size === 0;

/**
 * Puts `node` where a placeholder is, at `at` in `tr`'s document, with a paragraph after it to type
 * on: before the empty paragraph at `at` or just before it (the one a multi-file upload's previous
 * block left), which becomes that paragraph, else at the nearest block boundary with a new one.
 * It only inserts, so the placeholders of the other files in the same upload keep their place.
 */
export function placeBlock(tr: Transaction, at: number, node: Node): Transaction {
  const $at = tr.doc.resolve(at);
  const before = $at.nodeBefore;
  const from =
    before && emptyParagraph(before)
      ? at - before.nodeSize
      : emptyParagraph(tr.doc.nodeAt(at))
        ? at
        : (insertPoint(tr.doc, at, node.type) ?? at);
  tr.insert(from, node);
  const after = from + node.nodeSize;
  const $after = tr.doc.resolve(after);
  if (
    $after.nodeAfter?.type.name !== "paragraph" &&
    $after.parent.canReplaceWith($after.index(), $after.index(), paragraph)
  )
    tr.insert(after, paragraph.create({ id: newId() }));
  return tr;
}

/** A picture's crop: the part it keeps, each a fraction of the whole picture. */
export type Crop = { x: number; y: number; w: number; h: number };
/** The smallest part a crop keeps, along either side. */
export const minCrop = 0.05;

const round = (value: number) => Math.round(value * 10_000) / 10_000;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * `crop` made valid to store: at least `minCrop` along each side, inside the picture, rounded to
 * four places. Null when it keeps (nearly) the whole picture, which is no crop.
 */
export function fitCrop(crop: Crop): Crop | null {
  const w = round(clamp(crop.w, minCrop, 1));
  const h = round(clamp(crop.h, minCrop, 1));
  const x = round(clamp(crop.x, 0, 1 - w));
  const y = round(clamp(crop.y, 0, 1 - h));
  return w > 0.999 && h > 0.999 ? null : { x, y, w, h };
}

/** The block kind of the selection, for the toolbar's kind picker. */
export function kindOf(state: EditorState): string {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth);
    const name = node.type.name;
    if (name === "list_item")
      return node.attrs["checked"] === null ? $from.node(depth - 1).type.name : "check_list";
    if (name === "blockquote" || name === "callout" || name === "toggle" || name === "instructions")
      return name;
  }
  const block = currentBlock(state)?.node;
  if (block?.type === heading) return `heading${String(block.attrs["level"])}`;
  if (block?.type.name === "code_block") return "code_block";
  return "paragraph";
}

/** Today as a date chip, YYYY-MM-DD in the writer's own calendar. */
const pad = (n: number) => String(n).padStart(2, "0");
export function today(): Node {
  const now = new Date();
  return type("date").create({
    value: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
  });
}

const sampleOptions = ["Not started", "In progress", "Done"];

/** A new dropdown at `pos`: with the list its table column's dropdowns share, else a status list. */
export function newDropdown(doc?: Node, pos?: number): Node {
  const shared = doc && pos !== undefined ? sharedOptions(columnDropdowns(doc, pos)) : [];
  return type("dropdown").create({
    value: null,
    options: shared.length > 0 ? shared.slice(0, maxOptions) : sampleOptions,
  });
}

/**
 * The dropdowns down the table column `pos` is in, each with its position, in document order; none
 * outside a table cell. A cell that spans columns belongs to the first one it covers.
 */
export function columnDropdowns(doc: Node, pos: number): { pos: number; node: Node }[] {
  const $pos = doc.resolve(pos);
  let cellDepth = -1;
  for (let depth = $pos.depth; depth > 0; depth--) {
    const role = $pos.node(depth).type.spec["tableRole"];
    if (role === "cell" || role === "header_cell") cellDepth = depth;
    if (role === "table" && cellDepth > 0) {
      const grid = $pos.node(depth);
      const start = $pos.start(depth);
      const map = TableMap.get(grid);
      const column = map.findCell($pos.before(cellDepth) - start).left;
      const found: { pos: number; node: Node }[] = [];
      for (const cell of map.cellsInRect({
        left: column,
        right: column + 1,
        top: 0,
        bottom: map.height,
      })) {
        if (map.findCell(cell).left !== column) continue;
        grid.nodeAt(cell)?.descendants((node, offset) => {
          if (node.type.name === "dropdown") found.push({ pos: start + cell + 1 + offset, node });
          return true;
        });
      }
      return found;
    }
  }
  return [];
}

/** The one option list a column's dropdowns share: each one's options in the order they first appear. */
export function sharedOptions(dropdowns: readonly { node: Node }[]): string[] {
  const out: string[] = [];
  for (const { node } of dropdowns)
    for (const option of node.attrs["options"] as string[])
      if (!out.includes(option)) out.push(option);
  return out;
}

/**
 * Sets the value of the dropdown at `pos` and gives every dropdown down its table column the one
 * list they share, `added` included. Each change is an attribute step on `options` or `value`
 * alone, so another person's value picked meanwhile on another chip stays when the steps rebase.
 * A shared list longer than a dropdown holds is refused, said plainly, so a column never ends up
 * with different lists; picking one of its own options still works in a column already past it.
 */
export function chooseOption(
  state: EditorState,
  pos: number,
  value: string,
  added?: string,
): Transaction | string {
  const node = state.doc.nodeAt(pos);
  if (node?.type.name !== "dropdown") return "This dropdown is no longer here.";
  const found = columnDropdowns(state.doc, pos);
  const column = found.some((each) => each.pos === pos) ? found : [{ pos, node }];
  const shared = sharedOptions(column);
  if (added !== undefined && !shared.includes(added)) shared.push(added);
  const fits = shared.length <= maxOptions;
  const tr = state.tr;
  const valid = (attrs: Attrs) => {
    try {
      node.type.create(attrs).check();
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "This option can’t be added.";
    }
  };
  if (fits) {
    for (const each of column) {
      if (JSON.stringify(each.node.attrs["options"]) === JSON.stringify(shared)) continue;
      const problem = valid({ ...each.node.attrs, options: shared });
      if (problem !== null) return problem;
      tr.setNodeAttribute(each.pos, "options", shared);
    }
  } else if (added !== undefined || !(node.attrs["options"] as string[]).includes(value))
    return column.length > 1
      ? `The dropdowns in a column share at most ${maxOptions} options.`
      : `A dropdown holds at most ${maxOptions} options.`;
  if (node.attrs["value"] !== value) {
    const problem = valid({ ...node.attrs, options: fits ? shared : node.attrs["options"], value });
    if (problem !== null) return problem;
    tr.setNodeAttribute(pos, "value", value);
  }
  return tr;
}

/** A small bar chart with its rows inline, for a writer to change or an agent to replace. */
function sampleChart(): Node {
  return type("chart").create({
    id: newId(),
    definition: {
      source: "rows",
      title: "Signups by month",
      axes: { x: [{ type: "band", column: "month" }] },
      marks: [{ type: "bar", y: "signups", title: "Signups" }],
    },
    sources: {
      rows: {
        kind: "data",
        data: [
          { month: "Jan", signups: 120 },
          { month: "Feb", signups: 180 },
          { month: "Mar", signups: 240 },
          { month: "Apr", signups: 210 },
        ],
      },
    },
    caption: "",
  });
}

/** Puts an inline chip at the caret, in place of any selected text. */
export function insertChip(chip: Node): Command {
  return (state, dispatch) => {
    if (!state.selection.$from.parent.inlineContent || state.selection.$from.parent.type.spec.code)
      return false;
    try {
      chip.check();
    } catch {
      return false;
    }
    dispatch?.(state.tr.replaceSelectionWith(chip, false).scrollIntoView());
    return true;
  };
}
