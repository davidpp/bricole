// An agent's edit, op by op, on the tabs as they stand: no database here. Each op aims at quoted
// words, block ids, a table cell or row or column, a character range, or the tab's root, and is
// applied to the result of the ops before it. Guards (ifHash, ifRev, force) are judged on the tabs
// as they stood before the call's first op, so a block someone changed since the agent read it is
// refused instead of overwritten. src/agent/store.ts turns the result into steps, as one rev.
import { Fragment, type Mark, type MarkType, type Node, Slice } from "prosemirror-model";
import { TableMap } from "prosemirror-tables";
import { ReplaceStep, type Step, Transform } from "prosemirror-transform";
import { checkChart, patchChart } from "../doc/chart";
import { maxBlocks, type NodeJson, sortKeyBetween } from "../doc/document";
import {
  alignments,
  calloutTones,
  cellColors,
  highlightColors,
  newId,
  safeHref,
  schema,
  textColors,
} from "../doc/schema";
import {
  inlineText,
  type Me,
  readSource,
  type Source,
  sourceBlocks,
  sourceInline,
} from "./content";
import {
  findText,
  hashOf,
  locate,
  type Match,
  type OutlineBlock,
  outlineOf,
  textOf,
} from "./outline";
import { Refused, refuse } from "./refusal";

/** The most ops one call carries. */
export const maxOps = 64;

/** What the ops need to know about the document's past, read from its log. */
export type History = {
  /** The document's rev now. */
  rev: number;
  /** The rev at which a tab last changed. */
  tabRev(tab: string): number;
  /** A block as it stood at `rev`: null when it was not in the tab, undefined when history stops short. */
  blockAt(tab: string, rev: number, id: string): NodeJson | null | undefined;
  /** Whether someone other than the caller made the last change to this block. */
  othersLast(tab: string, id: string): boolean;
  /** A tab's blocks at `rev`, with ids other tabs now use made new; undefined when history stops short. */
  restored(tab: string, rev: number): NodeJson[] | undefined;
};

export type WorkTab = {
  id: string;
  title: string;
  sort: string;
  parent: string | null;
  doc: Node;
  /** Created by this call. */
  created?: true;
  /** Rewound by a restore op. */
  restoredFrom?: number;
  /**
   * The steps the ops took on a tab that stood before the call, one or more per op, so the log
   * records each change where it happened instead of one replacement over the blocks between them.
   * Undefined on a new tab, and after a restore, which replaces the whole tab.
   */
  steps?: Step[];
};

export type OpAck = {
  op: number;
  kind: string;
  tab: string;
  /** What the op wrote, as an outline prints it: aim the next call at these ids and hashes. */
  wrote: OutlineBlock[];
  /** Ids the op retired: deleted, or replaced by new blocks. */
  removed?: string[];
  /** Places the op changed, for a find with allowMultiple. */
  places?: number;
};

export type Outcome = { tabs: Map<string, WorkTab>; acks: OpAck[] };

type Op = Record<string, unknown>;
type Located = { node: Node; pos: number; id: string };

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const nodes = schema.nodes;
const type = (name: string) => {
  const found = nodes[name];
  if (found === undefined) throw new Error(`The schema has no ${name}.`);
  return found;
};
const lists = new Set(["bullet_list", "ordered_list"]);
const containers = new Set([
  "blockquote",
  "callout",
  "instructions",
  "toggle",
  "bullet_list",
  "ordered_list",
  "list_item",
]);

/** The Claude Docs connector's mark names, as this schema calls them. */
const markNames: Record<string, string> = {
  bold: "strong",
  italic: "em",
  underline: "underline",
  strike: "strike",
  code: "code",
  highlight: "highlight",
  link: "link",
  textColor: "color",
};

/**
 * Applies `ops` in order to `tabs` (in reading order), or refuses the whole call with the first op
 * that does not hold. `tab` is the tab an op that names none is on.
 */
export function runOps(
  tabs: readonly WorkTab[],
  ops: readonly unknown[],
  options: { tab?: string; ifRev?: number; history: History; me?: Me },
): Outcome {
  if (ops.length === 0) refuse("bad_request", "ops is a list of 1 to 64 ops.");
  if (ops.length > maxOps)
    refuse("too_many", `One call carries at most ${maxOps} ops; split it.`, {
      dim: "ops",
      got: ops.length,
      limit: maxOps,
    });
  const work = new Map<string, WorkTab>(tabs.map((tab) => [tab.id, { ...tab, steps: [] }]));
  const before = new Map(tabs.map((tab) => [tab.id, tab.doc]));
  const lids = new Map<string, string>();
  const acks: OpAck[] = [];
  const { history } = options;
  const firstTab = tabs[0]?.id;

  const resolveId = (value: unknown, what: string): string => {
    if (typeof value !== "string" || value === "")
      return refuse("bad_request", `${what} is an id.`);
    if (value.startsWith("$lid:")) {
      const bound = lids.get(value.slice(5));
      return bound ?? refuse("lid_none", `${value} names nothing an earlier op in this call made.`);
    }
    if (value.startsWith("."))
      return refuse("relative_id", `${value} is short: send the whole id as a read printed it.`);
    return value;
  };

  ops.forEach((raw, index) => {
    try {
      const op = record(raw);
      if (op === undefined) return refuse("bad_request", "An op is an object with op.");
      const kind = op["op"];
      if (kind === "addTab") {
        acks.push(addTab(op, index));
        return;
      }
      const tabId = resolveId(op["tab"] ?? options.tab ?? firstTab, "tab");
      const tab = work.get(tabId);
      if (tab === undefined) return refuse("tab_none", `There is no tab ${tabId}.`);
      const original = before.get(tabId);
      const ack: OpAck = { op: index, kind: String(kind), tab: tabId, wrote: [] };
      const context: Context = { op, tab, original, history, resolveId, ack, lids, me: options.me };
      switch (kind) {
        case "insert":
          insert(context);
          break;
        case "replace":
          replace(context);
          break;
        case "delete":
          remove(context);
          break;
        case "move":
          move(context);
          break;
        case "set":
          set(context);
          break;
        case "format":
          format(context);
          break;
        case "wrap":
          wrap(context);
          break;
        case "unwrap":
          unwrap(context);
          break;
        case "join":
          join(context);
          break;
        case "restore":
          restore(context, ops.length, options.ifRev);
          break;
        default:
          return refuse(
            "bad_request",
            "op is insert, replace, delete, move, set, format, wrap, unwrap, join, restore or addTab.",
          );
      }
      try {
        tab.doc.check();
      } catch (error) {
        return refuse(
          "wrong_place",
          `The op leaves a block that does not fit where it stands: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (tab.doc.childCount > maxBlocks)
        refuse("too_many", `A tab holds at most ${maxBlocks} blocks.`, {
          dim: "blocks",
          limit: maxBlocks,
        });
      acks.push(ack);
    } catch (error) {
      if (error instanceof Refused) error.op = index;
      throw error;
    }
  });
  nameTabChips(work);
  for (const tab of work.values()) {
    const original = before.get(tab.id);
    if (tab.steps === undefined || original === undefined) continue;
    const replay = new Transform(original);
    for (const step of tab.steps) replay.step(step);
    if (!replay.doc.eq(tab.doc))
      throw new Error(`Tab ${tab.id}: an op changed it without its steps.`);
  }
  return { tabs: work, acks };

  function addTab(op: Op, index: number): OpAck {
    const title = op["title"];
    if (typeof title !== "string" || title.trim() === "" || title.length > 120)
      return refuse("bad_request", "addTab's title is 1 to 120 characters.");
    const parentId =
      op["parent"] === undefined || op["parent"] === null
        ? null
        : resolveId(op["parent"], "parent");
    if (parentId !== null) {
      const parent = work.get(parentId);
      if (parent === undefined) return refuse("tab_none", `There is no tab ${parentId}.`);
      if (parent.parent !== null)
        return refuse("bad_request", `Tab ${parentId} is a sub-tab; sub-tabs hold no sub-tabs.`);
    }
    const siblings = [...work.values()]
      .filter((tab) => tab.parent === parentId)
      .map((tab) => tab.sort)
      .toSorted();
    const id = `t${newId().slice(1)}`;
    const blocks =
      op["source"] === undefined
        ? [type("paragraph").create({ id: newId() })]
        : sourceBlocks(readSource(op["source"], "source"), options.me);
    const doc = type("doc").create(null, blocks);
    work.set(id, {
      id,
      title: title.trim(),
      sort: sortKeyBetween(siblings.at(-1) ?? null, null),
      parent: parentId,
      doc,
      created: true,
    });
    if (typeof op["lid"] === "string") lids.set(op["lid"], id);
    return { op: index, kind: "addTab", tab: id, wrote: blocks.map(outlineOf) };
  }
}

/**
 * Gives each tab chip the call wrote the title of its tab, and refuses one naming no tab. A chip
 * already titled keeps its words: it may be a person's own name for the link.
 */
function nameTabChips(work: Map<string, WorkTab>): void {
  for (const tab of work.values()) {
    const tr = new Transform(tab.doc);
    tab.doc.descendants((node, pos) => {
      if (node.type.name !== "tab_link" || node.attrs["title"] !== "") return true;
      const named = work.get(String(node.attrs["tab"]));
      if (named === undefined)
        return refuse(
          "tab_none",
          `A tab chip names tab ${String(node.attrs["tab"])}, which is not a tab.`,
        );
      tr.setNodeMarkup(pos, null, { ...node.attrs, title: named.title.slice(0, 120) });
      return false;
    });
    if (tr.docChanged) advance(tab, tr);
  }
}

/** The only way an op changes a tab: its doc, and the steps that made it. */
function advance(tab: WorkTab, tr: Transform): void {
  tab.steps?.push(...tr.steps);
  tab.doc = tr.doc;
}

type Context = {
  op: Op;
  tab: WorkTab;
  original: Node | undefined;
  history: History;
  resolveId: (value: unknown, what: string) => string;
  ack: OpAck;
  lids: Map<string, string>;
  me: Me | undefined;
};

// ---------------------------------------------------------------------------------------------
// Targets

type Target =
  | { kind: "blocks"; blocks: Located[] }
  | { kind: "ranges"; ranges: Match[] }
  | { kind: "cell"; cell: Cell }
  | { kind: "row"; table: Located; row: number }
  | { kind: "column"; table: Located; col: number }
  | { kind: "root" };

type Cell = { table: Located; node: Node; pos: number; row: number; col: number };

function target(ctx: Context, value: unknown = ctx.op["target"]): Target {
  const raw = record(value);
  switch (raw?.["kind"]) {
    case "root":
      return { kind: "root" };
    case "blocks": {
      const ids = raw["ids"];
      if (!Array.isArray(ids) || ids.length === 0)
        return refuse("bad_request", 'A blocks target is {kind: "blocks", ids: [...]}.');
      return {
        kind: "blocks",
        blocks: apart(ids.map((id) => block(ctx, ctx.resolveId(id, "An id")))),
      };
    }
    case "find":
      return { kind: "ranges", ranges: find(ctx, raw) };
    case "chars":
      return { kind: "ranges", ranges: [chars(ctx, raw)] };
    case "cell":
      return { kind: "cell", cell: cellAt(ctx, raw) };
    case "row": {
      const table = tableOf(ctx, raw["table"]);
      const { height } = TableMap.get(table.node);
      return { kind: "row", table, row: seatIndex(raw["row"], height, "row", table) };
    }
    case "column": {
      const table = tableOf(ctx, raw["table"]);
      const { width } = TableMap.get(table.node);
      return { kind: "column", table, col: seatIndex(raw["col"], width, "col", table) };
    }
    default:
      return refuse(
        "bad_request",
        "target.kind is root, blocks, find, chars, cell, row or column.",
      );
  }
}

const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/**
 * Blocks named by id, refused when one is named twice or holds another: an op on both would
 * delete or move what it already took, and land on the wrong block.
 */
function apart(located: Located[]): Located[] {
  const sorted = located.toSorted((a, b) => a.pos - b.pos);
  for (let i = 1; i < sorted.length; i++) {
    const outer = sorted[i - 1] as Located;
    const inner = sorted[i] as Located;
    if (inner.pos < outer.pos + outer.node.nodeSize)
      refuse(
        "bad_request",
        outer.id === inner.id
          ? `${outer.id} is named twice: name each block once.`
          : `${outer.id} holds ${inner.id}: name the container, or what it holds, not both.`,
        { block: inner.id },
      );
  }
  return located;
}

/**
 * A character range in a block's words. A replace or delete quotes the words it read as text: when
 * they no longer stand at start and end, the one place they stand in the block now is taken; when
 * they stand nowhere, or more than once, the call is refused with the block's words as they are.
 */
function chars(ctx: Context, raw: Record<string, unknown>): Match {
  const id = ctx.resolveId(raw["block"], "chars.block");
  const at = block(ctx, id);
  const { start, end, text: quote } = raw;
  const words = at.node.isTextblock
    ? textOf(at.node)
    : refuse("not_text", `Block ${id} holds no words of its own.`);
  if (!whole(start) || !whole(end) || start > end)
    return refuse("bad_request", "chars is {block, start, end, text}: start at most end.");
  if (quote !== undefined && typeof quote !== "string")
    return refuse("bad_request", "chars.text quotes the words from start to end as you read them.");
  const now = { block: id, text: words, h: hashOf(at.node), rev: ctx.history.rev };
  if (quote === undefined) {
    if (ctx.op["op"] === "replace" || ctx.op["op"] === "delete")
      refuse(
        "missing_guard",
        "Replacing or deleting characters quotes them: chars.text, the words from start to end as you read them.",
        now,
      );
    if (end > words.length)
      refuse("bad_request", `chars is within the block's ${words.length} characters.`, now);
    return { block: id, pos: at.pos, from: start, to: end };
  }
  if (end <= words.length && words.slice(start, end) === quote)
    return { block: id, pos: at.pos, from: start, to: end };
  const found = findText(ctx.tab.doc, quote, { scope: at, overlapping: true });
  const [only] = found;
  if (found.length === 1 && only !== undefined) return only;
  return refuse(
    found.length === 0 ? "guard_mismatch" : "crowded",
    found.length === 0
      ? `"${quote}" no longer stands in ${id}: its words are data.text now.`
      : `"${quote}" no longer stands at ${start} to ${end}, and stands ${found.length} times in ${id}: read it again.`,
    {
      ...now,
      ...(found.length === 0
        ? {}
        : {
            total: found.length,
            places: found.map(({ from, to }) => ({ block: id, start: from, end: to })),
          }),
    },
  );
}

function block(ctx: Context, id: string): Located {
  const found = locate(ctx.tab.doc, id);
  if (found === undefined)
    return refuse(
      "block_gone",
      `No block ${id} stands in tab ${ctx.tab.id} now: it was replaced or deleted, or never was. Read the outline for the ids that stand.`,
      { block: id },
    );
  return { ...found, id };
}

function tableOf(ctx: Context, value: unknown): Located {
  const id = ctx.resolveId(value, "table");
  const found = block(ctx, id);
  if (found.node.type.name !== "table")
    refuse("cell_none", `${id} is a ${found.node.type.name}, not a table.`, { seat: "table" });
  return found;
}

function sizeOf(table: Node): string {
  const map = TableMap.get(table);
  return `${map.width}x${map.height}`;
}

function shapeOf(table: Node): Record<string, unknown> {
  const map = TableMap.get(table);
  const rows: string[][] = [];
  table.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => cells.push(cell.textContent));
    rows.push(cells);
  });
  return { table: String(table.attrs["id"]), rows: map.height, cols: map.width, cells: rows };
}

function seatIndex(value: unknown, size: number, seat: "row" | "col", table: Located): number {
  if (typeof value !== "number" || !Number.isInteger(value))
    return refuse("bad_request", `${seat} is a whole number: 0 the first, -1 the last.`);
  const at = value < 0 ? size + value : value;
  if (at < 0 || at >= size)
    return refuse(
      "cell_none",
      `The table has ${size} ${seat === "row" ? "rows" : "columns"}; ${seat} ${value} is past its edge.`,
      {
        seat,
        ...shapeOf(table.node),
      },
    );
  return at;
}

function cellAt(ctx: Context, raw: Record<string, unknown>): Cell {
  const table = tableOf(ctx, raw["table"]);
  const map = TableMap.get(table.node);
  const row = seatIndex(raw["row"], map.height, "row", table);
  const col = seatIndex(raw["col"], map.width, "col", table);
  const offset = map.map[row * map.width + col] ?? 0;
  const rect = map.findCell(offset);
  if (rect.left !== col || rect.top !== row)
    refuse(
      "cell_none",
      `Row ${row}, column ${col} is covered by a merged cell; address it by its top-left corner.`,
      {
        seat: "span",
        ...shapeOf(table.node),
      },
    );
  const node = table.node.nodeAt(offset);
  if (node === null) return refuse("cell_none", "No cell stands there.", { seat: "row" });
  return { table, node, pos: table.pos + 1 + offset, row, col };
}

/** The matches a find target names: the one `nth` picks, every one with allowMultiple, else one. */
function find(ctx: Context, raw: Record<string, unknown>): Match[] {
  const text = raw["text"];
  if (typeof text !== "string" || text === "")
    return refuse("bad_request", 'A find target quotes words: {kind: "find", text}.');
  let scope: { node: Node; pos: number } | undefined;
  if (raw["within"] !== undefined) {
    const within = record(raw["within"]);
    if (within?.["kind"] === "cell") {
      const found = cellAt(ctx, within);
      scope = { node: found.node, pos: found.pos };
    } else if (
      within?.["kind"] === "blocks" &&
      Array.isArray(within["ids"]) &&
      within["ids"].length === 1
    )
      scope = block(ctx, ctx.resolveId(within["ids"][0], "within"));
    else return refuse("bad_request", "within is a cell target, or a blocks target with one id.");
  } else if (raw["parentId"] !== undefined)
    scope = block(ctx, ctx.resolveId(raw["parentId"], "parentId"));
  const matches = findText(ctx.tab.doc, text, {
    caseSensitive: raw["caseSensitive"] !== false,
    ...(scope === undefined ? {} : { scope }),
  });
  const nth = raw["nth"];
  if (nth !== undefined) {
    if (typeof nth !== "number" || !Number.isInteger(nth) || nth < 1)
      return refuse("bad_request", "nth counts matches from 1.");
    const picked = matches[nth - 1];
    return picked === undefined
      ? refuse(
          "find_none",
          `"${text}" stands ${matches.length} time${matches.length === 1 ? "" : "s"}; there is no match ${nth}.`,
          {
            count: matches.length,
            nth,
          },
        )
      : [picked];
  }
  if (matches.length === 0)
    return refuse(
      "find_none",
      `"${text}" is not in tab ${ctx.tab.id} as written. Quote the words as they read now, or search.`,
      {
        count: 0,
      },
    );
  if (matches.length > 1 && raw["allowMultiple"] !== true)
    return refuse(
      "crowded",
      `"${text}" stands ${matches.length} times: add nth, or allowMultiple to change every one.`,
      {
        total: matches.length,
        places: matches
          .slice(0, 20)
          .map(({ block: id, from, to }) => ({ block: id, start: from, end: to })),
      },
    );
  return matches;
}

// ---------------------------------------------------------------------------------------------
// Guards

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function standing(ctx: Context, node: Node): Record<string, unknown> {
  const view = outlineOf(node);
  return { block: view.id, h: view.h, rev: ctx.history.rev, now: view };
}

/**
 * Whole blocks may be overwritten only when the call shows what it read: ifHash (the block's h) and
 * ifRev (the rev of the read that showed it) for one block, ifRev for several, or force when told
 * to overwrite. Pending blocks and blocks this call made need none.
 */
function guard(ctx: Context, located: readonly Located[]): void {
  const { op, original, history, tab } = ctx;
  const judged = located.flatMap((each) => {
    const before = original === undefined ? undefined : locate(original, each.id);
    return before === undefined || before.node.type.name === "pending"
      ? []
      : [{ id: each.id, node: before.node }];
  });
  if (judged.length === 0) return;
  const { ifHash, ifRev, force } = op;
  if (ifRev !== undefined && (!whole(ifRev) || ifRev > history.rev))
    refuse(
      "bad_request",
      `ifRev is the rev of the read that showed the block, at most ${history.rev}.`,
    );
  if (ifHash !== undefined && typeof ifHash !== "string")
    refuse("bad_request", "ifHash is a block's h.");
  const [first] = judged;
  if (first === undefined) return;
  if (ifHash === undefined && ifRev === undefined) {
    if (force !== true)
      refuse(
        "missing_guard",
        `Overwriting whole blocks needs guards: ifHash (its h) and ifRev (the rev of the read that showed it) for one block, ifRev for several, or force when you were told to overwrite.`,
        { blocks: judged.map(({ node }) => outlineOf(node)) },
      );
    for (const each of judged)
      if (history.othersLast(tab.id, each.id))
        refuse(
          "force_over_another",
          `Someone else changed ${each.id} last, and force alone would write over their words. Compare, then send ifHash and ifRev from this refusal${judged.length > 1 ? ", an op per block" : ""}.`,
          standing(ctx, each.node),
        );
    return;
  }
  if (judged.length > 1 && ifHash !== undefined)
    refuse("bad_request", "ifHash pins one block; an op on several blocks takes ifRev alone.");
  if (judged.length === 1) {
    if (ifHash === undefined) {
      if (history.othersLast(tab.id, first.id))
        refuse(
          "rev_alone",
          `ifRev alone cannot show you read ${first.id}'s newest words: someone else changed it last. Send ifHash too.`,
          standing(ctx, first.node),
        );
    } else if (hashOf(first.node) !== ifHash)
      refuse(
        "guard_mismatch",
        `${first.id} changed after your read: it stands as data.now.`,
        standing(ctx, first.node),
      );
    else if (ifRev === undefined)
      refuse(
        "missing_guard",
        `A whole-block write on ${first.id} carries ifRev beside ifHash: the rev of the read that showed it.`,
        standing(ctx, first.node),
      );
  }
  if (typeof ifRev === "number" && ifRev < history.tabRev(tab.id))
    for (const each of judged) {
      const then = history.blockAt(tab.id, ifRev, each.id);
      if (then === undefined || !same(then, each.node.toJSON()))
        refuse(
          "guard_mismatch",
          `${each.id} changed after rev ${ifRev}: it stands as data.now.`,
          standing(ctx, each.node),
        );
    }
}

/**
 * The ifRev a position in a table carries: refused when it is missing, not a rev, or past the rev
 * now, since a rev not yet made would pass every comparison with the past.
 */
function tableRev(ctx: Context, table: Located, missing: string): number {
  const ifRev = ctx.op["ifRev"];
  if (ifRev === undefined) return refuse("missing_guard", missing, shapeOf(table.node));
  if (!whole(ifRev) || ifRev > ctx.history.rev)
    return refuse(
      "bad_request",
      `ifRev is the rev of the read that showed the table, at most ${ctx.history.rev}.`,
    );
  return ifRev;
}

/** A cell by position is guarded by ifRev: the table's shape and that cell as they stood then. */
function guardCell(ctx: Context, at: Cell): void {
  const { op, history, tab, original } = ctx;
  if (op["force"] === true && op["ifRev"] === undefined) return;
  const ifRev = tableRev(
    ctx,
    at.table,
    "A cell by position carries ifRev: the rev of the read its row and col came from.",
  );
  const before = original === undefined ? undefined : locate(original, at.table.id);
  if (before === undefined) return;
  if (ifRev >= history.tabRev(tab.id)) return;
  const then = history.blockAt(tab.id, ifRev, at.table.id);
  if (same(then, before.node.toJSON())) return;
  const old = then === undefined || then === null ? undefined : schema.nodeFromJSON(then);
  if (old === undefined || sizeOf(old) !== sizeOf(before.node))
    refuse(
      "guard_mismatch",
      `The table's rows or columns changed after rev ${ifRev}: row and col may name another cell now.`,
      {
        why: "table_moved",
        rev: history.rev,
        ...shapeOf(before.node),
      },
    );
  const map = TableMap.get(before.node);
  const offset = map.map[at.row * map.width + at.col] ?? 0;
  if (!same(old?.nodeAt(offset)?.toJSON(), before.node.nodeAt(offset)?.toJSON()))
    refuse(
      "guard_mismatch",
      `The cell at row ${at.row}, column ${at.col} changed after rev ${ifRev}.`,
      {
        rev: history.rev,
        text: before.node.nodeAt(offset)?.textContent,
      },
    );
}

// ---------------------------------------------------------------------------------------------
// Placing blocks

/** Fits blocks to the container they land in: items in a list, paragraphs in a cell. */
function fit(parent: Node, blocks: readonly Node[]): Node[] {
  if (lists.has(parent.type.name)) {
    const items: Node[] = [];
    for (const each of blocks) {
      if (lists.has(each.type.name)) each.forEach((item) => items.push(item));
      else if (each.type.name === "list_item") items.push(each);
      else if (each.type.name === "paragraph")
        items.push(type("list_item").create({ id: newId() }, [each]));
      else
        refuse(
          "wrong_place",
          `A ${each.type.name} cannot stand among a list's items; send list items.`,
        );
    }
    return items;
  }
  return [...blocks];
}

/** Where a target and side put new blocks: a position, and the container there. */
function place(ctx: Context, to: Target, side: unknown): number {
  const doc = ctx.tab.doc;
  if (to.kind === "root") {
    if (side === "start") return 0;
    if (side === "end" || side === undefined) return doc.content.size;
    return refuse("bad_request", "At the root, side is start or end.");
  }
  if (to.kind !== "blocks")
    return refuse(
      "bad_request",
      "Blocks go before, after, at the start or at the end of a block, or at the root.",
    );
  if (to.blocks.length !== 1)
    return refuse("bad_request", "Blocks go next to one block: name one id.");
  const [at] = to.blocks as [Located];
  switch (side ?? "after") {
    case "before":
      return at.pos;
    case "after":
      return at.pos + at.node.nodeSize;
    case "start":
    case "end": {
      if (at.node.type.name === "heading") {
        if (side === "start") return at.pos + at.node.nodeSize;
        return sectionEnd(doc, at);
      }
      if (
        !containers.has(at.node.type.name) &&
        !["table_cell", "table_header"].includes(at.node.type.name)
      )
        return refuse(
          "wrong_place",
          `A ${at.node.type.name} holds no blocks: put them before or after it.`,
        );
      return side === "start" ? at.pos + 1 : at.pos + at.node.nodeSize - 1;
    }
    default:
      return refuse("bad_request", "side is before, after, start or end.");
  }
}

/** The end of a heading's section: before the next heading of its level or higher, or the tab's end. */
function sectionEnd(doc: Node, heading: Located): number {
  const $pos = doc.resolve(heading.pos);
  if ($pos.depth !== 0) return heading.pos + heading.node.nodeSize;
  const level = Number(heading.node.attrs["level"]);
  let pos = heading.pos + heading.node.nodeSize;
  for (let i = $pos.index() + 1; i < doc.childCount; i++) {
    const next = doc.child(i);
    if (next.type.name === "heading" && Number(next.attrs["level"]) <= level) return pos;
    pos += next.nodeSize;
  }
  return pos;
}

function insertBlocks(ctx: Context, pos: number, blocks: readonly Node[]): Node[] {
  const doc = ctx.tab.doc;
  const parent = doc.resolve(pos).parent;
  const fitted = fit(parent, blocks);
  const tr = new Transform(doc);
  const step = new ReplaceStep(pos, pos, new Slice(Fragment.from(fitted), 0, 0));
  const result = tr.maybeStep(step);
  if (result.failed !== null)
    return refuse("wrong_place", `Those blocks cannot stand there: ${result.failed}`);
  advance(ctx.tab, tr);
  return fitted;
}

function bindLid(ctx: Context, written: readonly Node[]): void {
  const lid = ctx.op["lid"];
  const first = written[0];
  if (typeof lid === "string" && first !== undefined) ctx.lids.set(lid, String(first.attrs["id"]));
}

const wroteOf = (ctx: Context, ids: readonly string[]): OutlineBlock[] =>
  ids.flatMap((id) => {
    const found = locate(ctx.tab.doc, id);
    return found === undefined ? [] : [outlineOf(found.node)];
  });

const idOf = (node: Node) => String(node.attrs["id"]);

const marksAt = (doc: Node, pos: number): readonly Mark[] =>
  doc.nodeAt(pos)?.marks ?? doc.resolve(pos).marks();

// ---------------------------------------------------------------------------------------------
// Ops

function sourceOf(ctx: Context, key: "source" | "with"): Source {
  return readSource(ctx.op[key], key);
}

function insert(ctx: Context): void {
  const to = target(ctx);
  const side = ctx.op["side"];
  if (to.kind === "ranges") {
    if (to.ranges.length !== 1) refuse("bad_request", "Words go in at one place: add nth.");
    const [range] = to.ranges as [Match];
    const at = range.pos + 1 + (side === "before" ? range.from : range.to);
    const content = sourceInline(
      sourceOf(ctx, "source"),
      marksAt(ctx.tab.doc, at - (side === "before" ? 0 : 1)),
      ctx.me,
    );
    const tr = new Transform(ctx.tab.doc).insert(at, content);
    advance(ctx.tab, tr);
    ctx.ack.wrote = wroteOf(ctx, [range.block]);
    return;
  }
  if (to.kind === "row" || to.kind === "column") {
    tableInsert(ctx, to, side);
    return;
  }
  if (to.kind === "cell")
    return refuse(
      "bad_request",
      "Insert into a cell with a find target within it, or replace the cell.",
    );
  const pos = place(ctx, to, side);
  const written = insertBlocks(ctx, pos, sourceBlocks(sourceOf(ctx, "source"), ctx.me));
  bindLid(ctx, written);
  ctx.ack.wrote = wroteOf(ctx, written.map(idOf));
}

function replace(ctx: Context): void {
  const to = target(ctx);
  const source = sourceOf(ctx, "with");
  if (to.kind === "ranges") {
    if (source.as === "text" && source.content === "")
      refuse("bad_request", "Replacing words with nothing is a delete.");
    let tr = new Transform(ctx.tab.doc);
    for (const range of to.ranges.toReversed()) {
      const from = range.pos + 1 + range.from;
      const end = range.pos + 1 + range.to;
      tr = tr.replaceWith(from, end, sourceInline(source, marksAt(tr.doc, from), ctx.me));
    }
    advance(ctx.tab, tr);
    ctx.ack.wrote = wroteOf(ctx, [...new Set(to.ranges.map((range) => range.block))]);
    if (to.ranges.length > 1) ctx.ack.places = to.ranges.length;
    return;
  }
  if (to.kind === "cell") {
    guardCell(ctx, to.cell);
    const blocks =
      source.as === "text"
        ? sourceBlocks({ ...source, content: source.content }, ctx.me)
        : sourceBlocks(source, ctx.me);
    if (blocks.some((each) => each.type.name !== "paragraph"))
      refuse(
        "not_inline",
        "A cell holds paragraphs: send text, or Markdown without headings, lists or tables.",
      );
    const firstId = to.cell.node.firstChild?.attrs["id"];
    const [lead, ...rest] = blocks;
    const content =
      lead === undefined
        ? []
        : [
            lead.type.create({ ...lead.attrs, id: firstId ?? lead.attrs["id"] }, lead.content),
            ...rest,
          ];
    const tr = new Transform(ctx.tab.doc).replaceWith(
      to.cell.pos + 1,
      to.cell.pos + to.cell.node.nodeSize - 1,
      content,
    );
    advance(ctx.tab, tr);
    ctx.ack.wrote = wroteOf(ctx, [to.cell.table.id]);
    return;
  }
  if (to.kind !== "blocks")
    return refuse("bad_request", "replace aims at words, blocks or a cell.");
  if (to.blocks.length !== 1)
    return refuse("bad_request", "replace takes one block: an op per block.");
  const [at] = to.blocks as [Located];
  guard(ctx, to.blocks);
  if (source.as === "text" && at.node.isTextblock) {
    const marks = at.node.firstChild?.marks ?? [];
    const tr = new Transform(ctx.tab.doc).replaceWith(
      at.pos + 1,
      at.pos + at.node.nodeSize - 1,
      inlineText(source.content as string, marks),
    );
    advance(ctx.tab, tr);
    ctx.ack.wrote = wroteOf(ctx, [at.id]);
    return;
  }
  let blocks = sourceBlocks(source, ctx.me);
  if (at.node.type.name === "list_item") {
    blocks = fit(
      type("bullet_list").create(null, [
        type("list_item").create(null, [type("paragraph").create()]),
      ]),
      blocks,
    );
  }
  // One block of the same kind takes the place of the old one under its id, so links and comments
  // stay on it. A pending block's fill retires it, as the connector's does.
  const [only] = blocks;
  if (
    blocks.length === 1 &&
    only !== undefined &&
    only.type === at.node.type &&
    at.node.type.name !== "pending"
  )
    blocks = [only.type.create({ ...only.attrs, id: at.id }, only.content, only.marks)];
  const parent = ctx.tab.doc.resolve(at.pos).parent;
  const fitted = fit(parent, blocks);
  const tr = new Transform(ctx.tab.doc);
  const result = tr.maybeStep(
    new ReplaceStep(at.pos, at.pos + at.node.nodeSize, new Slice(Fragment.from(fitted), 0, 0)),
  );
  if (result.failed !== null)
    refuse("wrong_place", `That content cannot stand where ${at.id} is: ${result.failed}`);
  advance(ctx.tab, tr);
  bindLid(ctx, fitted);
  ctx.ack.wrote = wroteOf(ctx, fitted.map(idOf));
  if (!fitted.some((each) => idOf(each) === at.id)) ctx.ack.removed = [at.id];
}

function remove(ctx: Context): void {
  const to = target(ctx);
  if (to.kind === "ranges") {
    let tr = new Transform(ctx.tab.doc);
    for (const range of to.ranges.toReversed())
      tr = tr.delete(range.pos + 1 + range.from, range.pos + 1 + range.to);
    advance(ctx.tab, tr);
    ctx.ack.wrote = wroteOf(ctx, [...new Set(to.ranges.map((range) => range.block))]);
    if (to.ranges.length > 1) ctx.ack.places = to.ranges.length;
    return;
  }
  if (to.kind === "row" || to.kind === "column") {
    tableDelete(ctx, to);
    return;
  }
  if (to.kind !== "blocks")
    return refuse("bad_request", "delete aims at words, blocks, a row or a column.");
  guard(ctx, to.blocks);
  const ids = new Set(to.blocks.map((each) => each.id));
  if (
    ctx.tab.doc.childCount ===
    to.blocks.filter((each) => ctx.tab.doc.resolve(each.pos).depth === 0).length
  )
    refuse(
      "last_block",
      "A tab keeps one block: replace the last one with an empty paragraph instead.",
    );
  let tr = new Transform(ctx.tab.doc);
  for (const each of to.blocks.toSorted((a, b) => b.pos - a.pos)) {
    const result = tr.maybeStep(
      new ReplaceStep(each.pos, each.pos + each.node.nodeSize, Slice.empty),
    );
    if (result.failed !== null)
      refuse("wrong_place", `${each.id} cannot go alone: ${result.failed}`);
  }
  advance(ctx.tab, tr);
  ctx.ack.removed = [...ids];
}

function move(ctx: Context): void {
  const from = target(ctx);
  if (from.kind !== "blocks") return refuse("bad_request", "move takes blocks by id.");
  const destination = record(ctx.op["to"]);
  if (destination === undefined) return refuse("bad_request", "move names to: {target, side}.");
  const moving = from.blocks.toSorted((a, b) => a.pos - b.pos);
  let tr = new Transform(ctx.tab.doc);
  for (const each of moving.toReversed()) tr = tr.delete(each.pos, each.pos + each.node.nodeSize);
  if (tr.doc.childCount === 0)
    return refuse("bad_request", "Moving every block leaves nothing to move them next to.");
  const kept = ctx.tab.doc;
  advance(ctx.tab, tr);
  try {
    const pos = place(ctx, target(ctx, destination["target"]), destination["side"]);
    insertBlocks(
      ctx,
      pos,
      moving.map((each) => each.node),
    );
  } catch (error) {
    ctx.tab.doc = kept;
    if (error instanceof Refused && error.code === "block_gone")
      refuse(
        "bad_request",
        "Blocks move next to a block that stays: not one of those moving, nor inside them.",
      );
    throw error;
  }
  ctx.ack.wrote = wroteOf(
    ctx,
    moving.map((each) => each.id),
  );
}

const settable: Record<string, readonly string[]> = {
  paragraph: ["align", "heading"],
  heading: ["align", "level", "heading"],
  callout: ["tone"],
  code_block: ["language"],
  ordered_list: ["start", "kind"],
  bullet_list: ["kind"],
  list_item: ["checked"],
  table: ["width"],
  pending: ["intent"],
  image: ["file", "alt", "caption", "width", "align", "crop"],
  attachment: ["name"],
  chart: ["definition", "sources", "patch", "caption", "width", "align"],
  diagram: ["caption", "width", "align"],
};

function set(ctx: Context): void {
  const to = target(ctx);
  const attrs = record(ctx.op["attrs"]);
  if (attrs === undefined) return refuse("bad_request", "set carries attrs: {name: value}.");
  if (to.kind === "cell") {
    const allowed = ["background", "align"];
    const bad = Object.keys(attrs).find((key) => !allowed.includes(key));
    if (bad !== undefined)
      refuse("bad_request", `A cell's attrs are background and align, not ${bad}.`);
    if (
      attrs["background"] !== undefined &&
      attrs["background"] !== null &&
      !(cellColors as readonly unknown[]).includes(attrs["background"])
    )
      refuse("bad_request", `A cell's background is one of ${cellColors.join(", ")}, or null.`);
    if (
      attrs["align"] !== undefined &&
      attrs["align"] !== null &&
      !(alignments as readonly unknown[]).includes(attrs["align"])
    )
      refuse("bad_request", `align is one of ${alignments.join(", ")}, or null.`);
    const tr = new Transform(ctx.tab.doc).setNodeMarkup(to.cell.pos, null, {
      ...to.cell.node.attrs,
      ...attrs,
    });
    advance(ctx.tab, tr);
    ctx.ack.wrote = wroteOf(ctx, [to.cell.table.id]);
    return;
  }
  if (to.kind !== "blocks") return refuse("bad_request", "set aims at blocks by id, or a cell.");
  for (const { id } of to.blocks) {
    const at = block(ctx, id);
    const name = at.node.type.name;
    const allowed = settable[name] ?? [];
    const bad = Object.keys(attrs).find((key) => !allowed.includes(key));
    if (bad !== undefined)
      refuse(
        "bad_request",
        allowed.length === 0
          ? `A ${name} has no attrs to set.`
          : `A ${name}'s attrs are ${allowed.join(", ")}, not ${bad}.`,
      );
    let nodeType = at.node.type;
    let next: Record<string, unknown> = { ...at.node.attrs, ...attrs };
    delete next["kind"];
    delete next["heading"];
    delete next["patch"];
    if (name === "chart") {
      if (attrs["patch"] !== undefined) {
        // A small change to a chart: a value or a title, without resending the definition.
        const patched = patchChart(
          { definition: next["definition"], sources: next["sources"] },
          attrs["patch"],
        );
        if (typeof patched === "string") return refuse("chart_invalid", patched);
        next = { ...next, ...patched };
      }
      const problem = checkChart(next["definition"], next["sources"]);
      if (problem !== undefined) return refuse("chart_invalid", problem);
    }
    let content = at.node.content;
    if ("heading" in attrs) {
      const level = attrs["heading"];
      if (level === null) {
        nodeType = type("paragraph");
        next = { id: at.id, align: at.node.attrs["align"] };
      } else if (typeof level === "number") {
        nodeType = type("heading");
        next = { id: at.id, align: at.node.attrs["align"], level };
      } else refuse("bad_request", "heading is a level from 1 to 6, or null for a paragraph.");
    }
    if ("kind" in attrs) {
      const kind = attrs["kind"];
      if (kind !== "bullet" && kind !== "ordered" && kind !== "check")
        refuse("bad_request", "A list's kind is bullet, ordered or check.");
      nodeType = type(kind === "ordered" ? "ordered_list" : "bullet_list");
      next = kind === "ordered" ? { id: at.id, start: at.node.attrs["start"] ?? 1 } : { id: at.id };
      const items: Node[] = [];
      at.node.forEach((item) => {
        const checked = item.attrs["checked"];
        items.push(
          item.type.create(
            { ...item.attrs, checked: kind === "check" ? (checked ?? false) : null },
            item.content,
          ),
        );
      });
      content = Fragment.from(items);
    }
    if (
      name === "callout" &&
      attrs["tone"] !== undefined &&
      !(calloutTones as readonly unknown[]).includes(attrs["tone"])
    )
      refuse("bad_request", `A callout's tone is one of ${calloutTones.join(", ")}.`);
    let node: Node;
    try {
      node = nodeType.create(next, content, at.node.marks);
      node.check();
    } catch (error) {
      return refuse(
        "bad_request",
        `Those attrs do not fit a ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    advance(
      ctx.tab,
      new Transform(ctx.tab.doc).replaceWith(at.pos, at.pos + at.node.nodeSize, node),
    );
  }
  ctx.ack.wrote = wroteOf(
    ctx,
    to.blocks.map((each) => each.id),
  );
}

function markOf(raw: unknown, adding: boolean): Mark | MarkType {
  const spec = record(raw);
  const name = typeof spec?.["type"] === "string" ? markNames[spec["type"]] : undefined;
  if (spec === undefined || name === undefined)
    return refuse("bad_request", `A mark is {type}: one of ${Object.keys(markNames).join(", ")}.`);
  const markType = schema.marks[name];
  if (markType === undefined) return refuse("bad_request", `The schema has no ${name}.`);
  if (!adding) return markType;
  switch (spec["type"]) {
    case "link":
      if (!safeHref(spec["href"]))
        refuse("bad_request", "A link's href is http, https, mailto or #<block id>.");
      return markType.create({ href: spec["href"] });
    case "highlight": {
      const color = spec["color"] ?? "yellow";
      if (!(highlightColors as readonly unknown[]).includes(color))
        refuse("bad_request", `A highlight's color is one of ${highlightColors.join(", ")}.`);
      return markType.create({ color });
    }
    case "textColor":
      if (!(textColors as readonly unknown[]).includes(spec["color"]))
        refuse("bad_request", `A text color is one of ${textColors.join(", ")}.`);
      return markType.create({ color: spec["color"] });
    default:
      return markType.create();
  }
}

function format(ctx: Context): void {
  const to = target(ctx);
  const add = ctx.op["add"] ?? [];
  const drop = ctx.op["remove"] ?? [];
  if (!Array.isArray(add) || !Array.isArray(drop) || add.length + drop.length === 0)
    return refuse("bad_request", "format carries add and remove: lists of marks.");
  if (add.length > 16 || drop.length > 16)
    return refuse("too_many", "format names at most 16 marks to add and 16 to remove.", {
      dim: "marks",
    });
  const ranges: { from: number; to: number; id: string }[] =
    to.kind === "ranges"
      ? to.ranges.map((range) => ({
          from: range.pos + 1 + range.from,
          to: range.pos + 1 + range.to,
          id: range.block,
        }))
      : to.kind === "blocks"
        ? to.blocks.map((each) =>
            each.node.isTextblock
              ? { from: each.pos + 1, to: each.pos + each.node.nodeSize - 1, id: each.id }
              : refuse(
                  "not_text",
                  `${each.id} is a ${each.node.type.name}: format a paragraph or heading, or quoted words.`,
                ),
          )
        : refuse(
            "bad_request",
            "format aims at quoted words, characters or paragraphs and headings by id.",
          );
  const tr = new Transform(ctx.tab.doc);
  for (const range of ranges) {
    for (const raw of drop) tr.removeMark(range.from, range.to, markOf(raw, false) as MarkType);
    for (const raw of add) tr.addMark(range.from, range.to, markOf(raw, true) as Mark);
  }
  advance(ctx.tab, tr);
  ctx.ack.wrote = wroteOf(ctx, [...new Set(ranges.map((range) => range.id))]);
  if (ranges.length > 1) ctx.ack.places = ranges.length;
}

/** Blocks named by id that stand side by side in one container, in order. */
function siblingsOf(to: Target): Located[] {
  if (to.kind !== "blocks") return refuse("bad_request", "This op takes blocks by id.");
  const sorted = to.blocks.toSorted((a, b) => a.pos - b.pos);
  for (let i = 1; i < sorted.length; i++) {
    const previous = sorted[i - 1] as Located;
    const each = sorted[i] as Located;
    if (previous.pos + previous.node.nodeSize !== each.pos)
      refuse(
        "bad_request",
        `${previous.id} and ${each.id} do not stand side by side: an op for each run of blocks.`,
      );
  }
  return sorted;
}

function wrap(ctx: Context): void {
  const run = siblingsOf(target(ctx));
  const into = record(ctx.op["in"]);
  const kind = into?.["type"];
  const first = run[0] as Located;
  const last = run.at(-1) as Located;
  let wrapper: Node;
  if (kind === "list") {
    const listKind = into?.["kind"] ?? "bullet";
    if (listKind !== "bullet" && listKind !== "ordered" && listKind !== "check")
      return refuse("bad_request", "A list's kind is bullet, ordered or check.");
    const items = run.map(({ node }) => {
      if (!node.isTextblock || node.type.name === "code_block")
        return refuse(
          "wrong_place",
          `A ${node.type.name} does not become a list item: wrap paragraphs and headings.`,
        );
      const paragraph = type("paragraph").create(
        { id: node.attrs["id"], align: node.attrs["align"] ?? null },
        node.content,
      );
      return type("list_item").create(
        { id: newId(), checked: listKind === "check" ? false : null },
        [paragraph],
      );
    });
    wrapper = type(listKind === "ordered" ? "ordered_list" : "bullet_list").create(
      { id: newId() },
      items,
    );
  } else if (
    kind === "blockquote" ||
    kind === "callout" ||
    kind === "instructions" ||
    kind === "toggle"
  ) {
    const tone = into?.["tone"] ?? "note";
    if (kind === "callout" && !(calloutTones as readonly unknown[]).includes(tone))
      return refuse("bad_request", `A callout's tone is one of ${calloutTones.join(", ")}.`);
    if (kind === "toggle" && first.node.type.name !== "paragraph")
      return refuse("wrong_place", "A toggle's first block, its summary, is a paragraph.");
    wrapper = type(kind).create(
      { id: newId(), ...(kind === "callout" ? { tone } : {}) },
      run.map((each) => each.node),
    );
  } else
    return refuse(
      "bad_request",
      'in is {type: "list", kind}, {type: "blockquote"}, {type: "callout", tone}, {type: "instructions"} or {type: "toggle"}.',
    );
  const tr = new Transform(ctx.tab.doc);
  const result = tr.maybeStep(
    new ReplaceStep(
      first.pos,
      last.pos + last.node.nodeSize,
      new Slice(Fragment.from(wrapper), 0, 0),
    ),
  );
  if (result.failed !== null)
    refuse("wrong_place", `Those blocks cannot be wrapped there: ${result.failed}`);
  advance(ctx.tab, tr);
  bindLid(ctx, [wrapper]);
  ctx.ack.wrote = wroteOf(ctx, [idOf(wrapper)]);
}

function unwrap(ctx: Context): void {
  const to = target(ctx);
  if (to.kind !== "blocks" || to.blocks.length !== 1)
    return refuse("bad_request", "unwrap takes one container by id.");
  const [at] = to.blocks as [Located];
  const name = at.node.type.name;
  if (
    !["blockquote", "callout", "instructions", "toggle", "bullet_list", "ordered_list"].includes(
      name,
    )
  )
    return refuse("bad_request", `A ${name} wraps nothing to unwrap.`);
  const out: Node[] = [];
  at.node.forEach((child) => {
    if (child.type.name === "list_item") child.forEach((inner) => out.push(inner));
    else out.push(child);
  });
  const parent = ctx.tab.doc.resolve(at.pos).parent;
  const tr = new Transform(ctx.tab.doc);
  const result = tr.maybeStep(
    new ReplaceStep(
      at.pos,
      at.pos + at.node.nodeSize,
      new Slice(Fragment.from(fit(parent, out)), 0, 0),
    ),
  );
  if (result.failed !== null)
    refuse("wrong_place", `${at.id}'s blocks cannot stand there: ${result.failed}`);
  advance(ctx.tab, tr);
  ctx.ack.removed = [at.id];
  ctx.ack.wrote = wroteOf(ctx, out.map(idOf));
}

function join(ctx: Context): void {
  const run = siblingsOf(target(ctx));
  if (run.length !== 2) return refuse("bad_request", "join takes two blocks side by side.");
  const [first, second] = run as [Located, Located];
  if (!first.node.isTextblock || !second.node.isTextblock || first.node.type.name === "code_block")
    return refuse("not_text", "join takes two paragraphs or headings.");
  const joined = first.node.type.create(
    first.node.attrs,
    first.node.content.append(second.node.content),
  );
  const tr = new Transform(ctx.tab.doc).replaceWith(
    first.pos,
    second.pos + second.node.nodeSize,
    joined,
  );
  advance(ctx.tab, tr);
  ctx.ack.removed = [second.id];
  ctx.ack.wrote = wroteOf(ctx, [first.id]);
}

function restore(ctx: Context, count: number, ifRev: number | undefined): void {
  if (count !== 1) refuse("bad_request", "restore is the only op in its call.");
  const rev = ctx.op["rev"];
  if (!whole(rev) || rev < 1 || rev > ctx.history.rev)
    refuse("bad_request", `restore names a rev from 1 to ${ctx.history.rev}.`);
  if (ifRev !== ctx.history.rev)
    refuse(
      "stale_rev",
      `restore rewinds the whole tab, so the call's ifRev is the rev now, ${ctx.history.rev}: read it at that rev first.`,
      {
        rev: ctx.history.rev,
      },
    );
  const list = ctx.history.restored(ctx.tab.id, rev as number);
  if (list === undefined)
    return refuse("bad_request", `Tab ${ctx.tab.id}'s versions do not reach rev ${String(rev)}.`);
  const removed: string[] = [];
  ctx.tab.doc.forEach((node) => removed.push(idOf(node)));
  ctx.tab.doc = schema.nodeFromJSON({ type: "doc", content: list });
  ctx.tab.restoredFrom = rev as number;
  delete ctx.tab.steps;
  const ids: string[] = [];
  ctx.tab.doc.forEach((node) => ids.push(idOf(node)));
  ctx.ack.wrote = wroteOf(ctx, ids);
  ctx.ack.removed = removed.filter((id) => !ids.includes(id));
}

// ---------------------------------------------------------------------------------------------
// Rows and columns

function plainTable(table: Located): void {
  table.node.forEach((row) =>
    row.forEach((cell) => {
      if (Number(cell.attrs["colspan"]) !== 1 || Number(cell.attrs["rowspan"]) !== 1)
        refuse(
          "merged_table",
          `${table.id} has merged cells: rows and columns there change in the page.`,
          shapeOf(table.node),
        );
    }),
  );
}

function cellTexts(ctx: Context, count: number): string[] {
  const cells = ctx.op["cells"] ?? [];
  if (
    !Array.isArray(cells) ||
    cells.length > count ||
    cells.some((each) => typeof each !== "string")
  )
    return refuse("bad_request", `cells is a list of at most ${count} strings, one per cell.`);
  return Array.from({ length: count }, (_, i) => (cells[i] as string | undefined) ?? "");
}

function freshCell(header: boolean, text: string, like?: Node): Node {
  return type(header ? "table_header" : "table_cell").create(
    { colwidth: like?.attrs["colwidth"] ?? null },
    [type("paragraph").create({ id: newId() }, inlineText(text))],
  );
}

function rebuild(ctx: Context, table: Located, rows: Node[][]): void {
  const node = table.node.type.create(
    table.node.attrs,
    rows.map((cells) => type("table_row").create(null, cells)),
  );
  advance(
    ctx.tab,
    new Transform(ctx.tab.doc).replaceWith(table.pos, table.pos + table.node.nodeSize, node),
  );
  ctx.ack.wrote = wroteOf(ctx, [table.id]);
}

function grid(table: Node): Node[][] {
  const rows: Node[][] = [];
  table.forEach((row) => {
    const cells: Node[] = [];
    row.forEach((cell) => cells.push(cell));
    rows.push(cells);
  });
  return rows;
}

function tableInsert(
  ctx: Context,
  to: Extract<Target, { kind: "row" | "column" }>,
  side: unknown,
): void {
  if (side !== "before" && side !== "after")
    refuse("bad_request", "A row or column goes before or after the one named.");
  plainTable(to.table);
  const rows = grid(to.table.node);
  if (to.kind === "row") {
    const width = rows[0]?.length ?? 0;
    const texts = cellTexts(ctx, width);
    const like = rows[to.row] ?? [];
    const at = side === "before" ? to.row : to.row + 1;
    rows.splice(
      at,
      0,
      texts.map((text, i) =>
        freshCell(at === 0 && like[i]?.type.name === "table_header", text, like[i]),
      ),
    );
  } else {
    const texts = cellTexts(ctx, rows.length);
    const at = side === "before" ? to.col : to.col + 1;
    rows.forEach((cells, r) => {
      const like = cells[to.col];
      cells.splice(at, 0, freshCell(like?.type.name === "table_header", texts[r] ?? "", undefined));
    });
  }
  rebuild(ctx, to.table, rows);
}

function tableDelete(ctx: Context, to: Extract<Target, { kind: "row" | "column" }>): void {
  plainTable(to.table);
  const ifRev =
    ctx.op["force"] === true && ctx.op["ifRev"] === undefined
      ? undefined
      : tableRev(
          ctx,
          to.table,
          "Deleting a row or column carries ifRev: the rev of the read its position came from.",
        );
  if (ifRev !== undefined && ifRev < ctx.history.tabRev(ctx.tab.id)) {
    const then = ctx.history.blockAt(ctx.tab.id, ifRev, to.table.id);
    const now = locate(ctx.original ?? ctx.tab.doc, to.table.id)?.node;
    if (now !== undefined && !same(then, now.toJSON()))
      refuse(
        "guard_mismatch",
        `The table changed after rev ${ifRev}: read it again and aim at the row or column as it stands.`,
        {
          why: "table_moved",
          rev: ctx.history.rev,
          ...shapeOf(now),
        },
      );
  }
  const rows = grid(to.table.node);
  if (to.kind === "row") {
    if (rows.length === 1) refuse("last_block", "A table keeps one row: delete the table instead.");
    rows.splice(to.row, 1);
  } else {
    if ((rows[0]?.length ?? 0) === 1)
      refuse("last_block", "A table keeps one column: delete the table instead.");
    for (const cells of rows) cells.splice(to.col, 1);
  }
  rebuild(ctx, to.table, rows);
}
