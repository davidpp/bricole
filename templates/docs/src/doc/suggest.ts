// Suggestions: words someone proposes to add or take out, kept in the tab as marks until an editor
// accepts or rejects them, or their author withdraws them. Shared by the editor, which makes them
// in Suggesting mode, and the server, which checks a contributor's steps, turns a contributor's
// whole-tab write and an agent's suggested edit into them, and decides them (src/suggestions.ts).
//
// A suggestion changes words inside one block at a time: never a block's type, its attributes, the
// blocks around it, or a picture, file, chart or chip (they can't be suggested). Everything outside
// the editor reads a tab as it stands before its open suggestions: `settled`.
import { Fragment, type Mark, type Node } from "prosemirror-model";
import { type Step, Transform } from "prosemirror-transform";
import { diffSequence, inlinePieces, samePiece } from "./diff";
import { schema } from "./schema";

const insertType = schema.marks["suggest_insert"]!;
const deleteType = schema.marks["suggest_delete"]!;

/** A new suggestion id: `s` and ten base-36 characters, random. */
export function newSuggestionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return "s" + Array.from(bytes, (byte) => (byte % 36).toString(36)).join("");
}

export const isSuggestionMark = (mark: Mark) =>
  mark.type === insertType || mark.type === deleteType;

/** A run of text carrying one suggestion mark. */
type Run = { from: number; to: number; mark: Mark };

/** Every run of `type` whose id `which` takes, in document order, neighbours with one mark joined. */
function runsOf(doc: Node, type: typeof insertType, which: (id: string) => boolean): Run[] {
  const runs: Run[] = [];
  doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    const mark = type.isInSet(node.marks);
    if (mark === undefined || !which(String(mark.attrs["id"]))) return false;
    const last = runs.at(-1);
    if (last !== undefined && last.to === pos && last.mark.eq(mark)) last.to = pos + node.nodeSize;
    else runs.push({ from: pos, to: pos + node.nodeSize, mark });
    return false;
  });
  return runs;
}

/** Takes back the suggestions `which` names: their insertions go, their deletions stay unmarked. */
export function rejectInto(tr: Transform, which: (id: string) => boolean): void {
  for (const run of runsOf(tr.doc, insertType, which).toReversed()) tr.delete(run.from, run.to);
  for (const run of runsOf(tr.doc, deleteType, which)) tr.removeMark(run.from, run.to, run.mark);
}

/** Applies the suggestions `which` names: their insertions stay unmarked, their deletions go. */
export function acceptInto(tr: Transform, which: (id: string) => boolean): void {
  for (const run of runsOf(tr.doc, deleteType, which).toReversed()) tr.delete(run.from, run.to);
  for (const run of runsOf(tr.doc, insertType, which)) tr.removeMark(run.from, run.to, run.mark);
}

/** The tab with the suggestions `which` names taken back. */
export function without(doc: Node, which: (id: string) => boolean): Node {
  const tr = new Transform(doc);
  rejectInto(tr, which);
  return tr.doc;
}

/** The tab as it stands before every open suggestion: what exports, Markdown and agents read. */
export const settled = (doc: Node): Node => (hasSuggestions(doc) ? without(doc, () => true) : doc);

export function hasSuggestions(doc: Node): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.isInline && node.marks.some(isSuggestionMark)) found = true;
    return !found;
  });
  return found;
}

/** One suggestion as a card shows it: the words it adds and takes out, and the block it is in. */
export type Suggestion = {
  id: string;
  /** The block holding its first words. */
  block: string | null;
  inserted: string;
  deleted: string;
  /** Where its first words start in the tab. */
  from: number;
};

const blockIdAt = (doc: Node, pos: number): string | null => {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    const id = $pos.node(depth).attrs["id"];
    if (typeof id === "string") return id;
  }
  return null;
};

const textOfPiece = (node: Node) => (node.isText ? (node.text ?? "") : " ");

/** Every suggestion in the tab, in the order its first words appear. */
export function suggestionsIn(doc: Node): Suggestion[] {
  const found = new Map<string, Suggestion & { last: Record<"inserted" | "deleted", number> }>();
  doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    for (const mark of node.marks) {
      if (!isSuggestionMark(mark)) continue;
      const id = String(mark.attrs["id"]);
      let entry = found.get(id);
      if (entry === undefined) {
        entry = {
          id,
          block: blockIdAt(doc, pos),
          inserted: "",
          deleted: "",
          from: pos,
          last: { inserted: -1, deleted: -1 },
        };
        found.set(id, entry);
      }
      const key = mark.type === insertType ? "inserted" : "deleted";
      // Words in another block, or further along this one, read apart.
      if (entry[key] !== "" && entry.last[key] !== pos) entry[key] += " … ";
      entry[key] += textOfPiece(node);
      entry.last[key] = pos + node.nodeSize;
    }
    return false;
  });
  return [...found.values()].map(({ id, block, inserted, deleted, from }) => ({
    id,
    block,
    inserted,
    deleted,
    from,
  }));
}

/** A suggestion's words in one tab. */
export type SuggestionPart = Pick<Suggestion, "block" | "inserted" | "deleted"> & { tab: string };

/**
 * A suggestion's words in every tab that holds them (`tabs` by id, in the order given): what its
 * version covers, so what a card and the agent's read show before anyone decides it.
 */
export function suggestionParts(
  tabs: Iterable<readonly [string, Node]>,
  id: string,
): SuggestionPart[] {
  return [...tabs].flatMap(([tab, doc]) =>
    suggestionsIn(doc)
      .filter((each) => each.id === id)
      .map(({ block, inserted, deleted }) => ({ tab, block, inserted, deleted })),
  );
}

/**
 * Whether someone typed inside the words a suggestion deletes: a part of its deletion that is now
 * split by words not struck with it. Accepting it then would delete their words too.
 */
export function typedInDeleted(doc: Node, id: string): boolean {
  const parts = new Map<number, number>();
  for (const run of runsOf(doc, deleteType, (each) => each === id)) {
    const part = Number(run.mark.attrs["part"]);
    parts.set(part, (parts.get(part) ?? 0) + 1);
  }
  return [...parts.values()].some((count) => count > 1);
}

/**
 * A suggestion's version: a fingerprint of its words, inserted and struck, with the tab and block
 * that hold each (`tabs` by id). Anyone changing them, its author revising it, an editor shortening
 * what it strikes or moving its block to another tab, changes it; words typed around them do not. A decision names the version it was made
 * on, so an editor never accepts words they have not read. Derived from the document, never stored.
 */
export function suggestionVersion(tabs: Iterable<readonly [string, Node]>, id: string): string {
  const pieces: unknown[] = [];
  for (const [tab, doc] of [...tabs].toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    doc.descendants((node, pos) => {
      if (!node.isInline) return true;
      if (node.marks.some((mark) => isSuggestionMark(mark) && mark.attrs["id"] === id))
        pieces.push([tab, blockIdAt(doc, pos), node.toJSON()]);
      return false;
    });
  // cyrb53: 53 bits, synchronous, the same in the page and the server.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const char of JSON.stringify(pieces)) {
    const code = char.codePointAt(0) ?? 0;
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The ids of every suggestion in the tab. */
export function suggestionIds(doc: Node): Set<string> {
  return new Set(suggestionsIn(doc).map((each) => each.id));
}

// ---------------------------------------------------------------------------------------------
// Making a suggestion

/** Why an edit cannot be a suggestion, in a sentence for the person or agent who made it. */
export const shapeRefusal =
  "A suggestion adds and removes words inside blocks. Blocks, their type and formatting, pictures, files, charts and chips can't be suggested: an editor changes them.";

export const othersRefusal =
  "Those words are someone else's suggestion: an editor accepts or rejects it, and a suggestion can't take them out.";

/** The tab with every textblock emptied: what a suggestion must leave as it was. */
function skeleton(doc: Node): Node {
  const tr = new Transform(doc);
  const blocks: { from: number; to: number }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      if (node.content.size > 0) blocks.push({ from: pos + 1, to: pos + node.nodeSize - 1 });
      return false;
    }
    return true;
  });
  for (const block of blocks.toReversed()) tr.delete(block.from, block.to);
  return tr.doc;
}

function textblocks(doc: Node): { pos: number; node: Node }[] {
  const out: { pos: number; node: Node }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      out.push({ pos, node });
      return false;
    }
    return true;
  });
  return out;
}

/** Who is suggesting, and how their words are grouped into suggestions. */
export type Suggester = {
  /** Whether a suggestion is this person's own: their own words go when they delete them. */
  mine: (id: string) => boolean;
  /**
   * The id every change takes: one call, one card. Without it, each change continues the person's
   * own suggestion beside it, or starts a new one, as typing does.
   */
  id?: string;
};

/** A piece of the merged content: kept as it was, struck, or inserted. */
type Merged = { piece: Node; from: "kept" | "struck" | "inserted" | "dropped" };

export type Made = {
  /** The steps, on the tab before, that make the suggestion. */
  steps: Step[];
  doc: Node;
  /**
   * Where a position in the plain edit stands in the suggestion: in a changed block, `before` or
   * `after` the struck words that follow it.
   */
  map: (pos: number, side: "before" | "after") => number;
  /** The ids the edit made or continued. */
  ids: string[];
};

const strip = (marks: readonly Mark[]) => marks.filter((mark) => !isSuggestionMark(mark));

/**
 * The suggestion that makes `after`'s words from `before`'s: words `after` adds are inserted, and
 * words it removes are struck, except the suggester's own inserted words, which simply go, and
 * words already struck, which stay. Refused (a sentence) when `after` changes anything but words.
 */
export function suggestEdit(before: Node, after: Node, suggester: Suggester): Made | string {
  if (!skeleton(before).eq(skeleton(after))) return shapeRefusal;
  const olds = textblocks(before);
  const news = textblocks(after);
  if (olds.length !== news.length) return shapeRefusal;
  const parts = new Map<string, number>();
  for (const run of runsOf(before, deleteType, () => true)) {
    const id = String(run.mark.attrs["id"]);
    parts.set(id, Math.max(parts.get(id) ?? -1, Number(run.mark.attrs["part"])));
  }
  const ids = new Set<string>();
  const changed: { index: number; merged: Merged[] }[] = [];
  for (let index = 0; index < olds.length; index++) {
    const old = olds[index]!.node;
    const now = news[index]!.node;
    if (old.content.eq(now.content)) continue;
    // Code, formulas, diagrams and the other exhibits hold no marks, so no suggestion either.
    if (!old.type.allowsMarkType(insertType) || !old.type.allowsMarkType(deleteType))
      return shapeRefusal;
    const a = inlinePieces(old);
    const b = inlinePieces(now);
    const merged: Merged[] = [];
    let i = 0;
    for (const hunk of wordHunks(a, b)) {
      while (i < hunk.from) merged.push({ piece: a[i++]!, from: "kept" });
      const removed = a.slice(hunk.from, hunk.to);
      const added = b.slice(hunk.at, hunk.end);
      if (added.some((piece) => !piece.isText) || removed.some((piece) => !piece.isText))
        return shapeRefusal;
      const change: Merged[] = [
        ...removed.map((piece): Merged => ({ piece, from: "struck" })),
        ...added.map((piece): Merged => ({ piece, from: "inserted" })),
      ];
      if (!markChange(change, [merged.at(-1)?.piece, a[hunk.to]], suggester, parts, ids))
        return othersRefusal;
      merged.push(...change);
      i = hunk.to;
    }
    while (i < a.length) merged.push({ piece: a[i++]!, from: "kept" });
    changed.push({ index, merged: merged.filter((each) => each.from !== "dropped") });
  }

  const tr = new Transform(before);
  for (const { index, merged } of changed.toReversed()) {
    const old = olds[index]!;
    const content = fragmentOf(merged);
    const start = old.node.content.findDiffStart(content);
    if (start === null) continue;
    let { a: endOld, b: endNew } = old.node.content.findDiffEnd(content) ?? {
      a: old.node.content.size,
      b: content.size,
    };
    const overlap = start - Math.min(endOld, endNew);
    if (overlap > 0) {
      endOld += overlap;
      endNew += overlap;
    }
    tr.replaceWith(old.pos + 1 + start, old.pos + 1 + endOld, content.cut(start, endNew));
  }

  // Where each position of a changed after-block lands: after the merged piece that was its
  // after-piece k - 1, then before or after the struck pieces that follow.
  const tables = new Map<number, { before: number[]; after: number[] }>();
  for (const { index, merged } of changed) {
    const ahead: number[] = [0];
    const past: number[] = [0];
    let offset = 0;
    let k = 0;
    for (const each of merged) {
      offset += each.piece.nodeSize;
      if (each.from === "struck") {
        past[k] = offset;
        continue;
      }
      k += 1;
      ahead[k] = offset;
      past[k] = offset;
    }
    tables.set(index, { before: ahead, after: past });
  }
  const placed = textblocks(tr.doc);
  const map = (pos: number, side: "before" | "after") => {
    const index = news.findIndex(
      (block) => pos > block.pos && pos < block.pos + block.node.nodeSize,
    );
    const block = placed[index];
    if (index === -1 || block === undefined) return Math.min(pos, tr.doc.content.size);
    const k = pos - news[index]!.pos - 1;
    const table = tables.get(index);
    if (table === undefined) return block.pos + 1 + k;
    const list = table[side];
    return block.pos + 1 + (list[k] ?? list.at(-1) ?? 0);
  };
  return { steps: tr.steps, doc: tr.doc, map, ids: [...ids] };
}

const wordChar = /[\p{L}\p{N}\p{M}_'’-]/u;

/** Pieces in runs: a word's characters with the same marks together, anything else alone. */
function tokens(pieces: readonly Node[]): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let k = 0; k < pieces.length; k++) {
    const piece = pieces[k]!;
    const last = out.at(-1);
    const prev = pieces[k - 1];
    if (
      last !== undefined &&
      last.to === k &&
      prev !== undefined &&
      piece.isText &&
      prev.isText &&
      wordChar.test(piece.text ?? "") &&
      wordChar.test(prev.text ?? "") &&
      piece.sameMarkup(prev)
    )
      last.to = k + 1;
    else out.push({ from: k, to: k + 1 });
  }
  return out;
}

/**
 * Where `b` differs from `a`, piece by piece, lined up by words: a changed word is struck and
 * written again whole, as a reader would mark it, except a few letters added to or taken from a
 * word, which stay that small, as typing makes them.
 */
function wordHunks(a: readonly Node[], b: readonly Node[]) {
  const ta = tokens(a);
  const tb = tokens(b);
  const sameToken = (x: { from: number; to: number }, y: { from: number; to: number }) => {
    if (x.to - x.from !== y.to - y.from) return false;
    for (let k = 0; k < x.to - x.from; k++)
      if (!samePiece(a[x.from + k]!, b[y.from + k]!)) return false;
    return true;
  };
  return diffSequence(ta, tb, sameToken).map((hunk) => {
    let from = ta[hunk.from]?.from ?? a.length;
    let to = ta[hunk.to - 1]?.to ?? from;
    let at = tb[hunk.at]?.from ?? b.length;
    let end = tb[hunk.end - 1]?.to ?? at;
    if (hunk.to === hunk.from) to = from;
    if (hunk.end === hunk.at) end = at;
    let head = 0;
    while (from + head < to && at + head < end && samePiece(a[from + head]!, b[at + head]!)) head++;
    let tail = 0;
    while (
      to - tail > from + head &&
      end - tail > at + head &&
      samePiece(a[to - 1 - tail]!, b[end - 1 - tail]!)
    )
      tail++;
    // Narrowed only when what is left only adds or only takes away.
    if (to - from - head - tail === 0 || end - at - head - tail === 0) {
      from += head;
      at += head;
      to -= tail;
      end -= tail;
    }
    return { from, to, at, end };
  });
}

/**
 * Marks one change as a suggestion, continuing the suggester's own beside it when it may. False,
 * marking nothing, when it would strike words someone else suggested adding.
 */
function markChange(
  change: Merged[],
  beside: readonly (Node | undefined)[],
  suggester: Suggester,
  parts: Map<string, number>,
  ids: Set<string>,
): boolean {
  for (const each of change) {
    const inserted = insertType.isInSet(each.piece.marks);
    if (
      each.from === "struck" &&
      inserted !== undefined &&
      !suggester.mine(String(inserted.attrs["id"]))
    )
      return false;
  }
  const continued =
    suggester.id === undefined
      ? beside
          .flatMap((piece) => piece?.marks ?? [])
          .find((mark) => isSuggestionMark(mark) && suggester.mine(String(mark.attrs["id"])))
      : undefined;
  const id = suggester.id ?? (continued ? String(continued.attrs["id"]) : newSuggestionId());
  ids.add(id);
  let part: number | undefined;
  const partFor = () => {
    if (part === undefined) {
      part =
        continued?.type === deleteType
          ? Number(continued.attrs["part"])
          : (parts.get(id) ?? -1) + 1;
      parts.set(id, Math.max(parts.get(id) ?? -1, part));
    }
    return part;
  };
  for (const each of change) {
    const { piece } = each;
    if (each.from === "inserted") {
      each.piece = piece.mark(insertType.create({ id }).addToSet(strip(piece.marks)));
      continue;
    }
    const inserted = insertType.isInSet(piece.marks);
    // The suggester's own inserted word, taken out again: it simply goes.
    if (inserted !== undefined && suggester.mine(String(inserted.attrs["id"])))
      each.from = "dropped";
    // Struck already: it stays as it is.
    else if (deleteType.isInSet(piece.marks) === undefined)
      each.piece = piece.mark(deleteType.create({ id, part: partFor() }).addToSet(piece.marks));
  }
  return true;
}

/** Pieces as a fragment, neighbouring characters with the same marks joined into one text node. */
function fragmentOf(merged: readonly Merged[]): Fragment {
  const out: Node[] = [];
  for (const { piece } of merged) {
    const last = out.at(-1);
    if (last?.isText && piece.isText && last.sameMarkup(piece))
      out[out.length - 1] = schema.text((last.text ?? "") + (piece.text ?? ""), last.marks);
    else out.push(piece);
  }
  return Fragment.fromArray(out);
}

// ---------------------------------------------------------------------------------------------
// Checking a contributor's steps

/**
 * Whether a write by someone who may only suggest kept to that: with their own suggestions taken
 * back, the tab after is the tab before, and none of their suggestions newly lies over someone
 * else's. The equality refuses any change to words, blocks or formatting, and any change to
 * someone else's suggestion that taking theirs back undoes; the overlap refuses the rest, a
 * deletion of theirs struck across another author's inserted words. `mine` names their
 * suggestions, those the server holds as theirs and those this write makes.
 */
export function onlySuggests(before: Node, after: Node, mine: (id: string) => boolean): boolean {
  const was = overlaps(before, mine);
  const now = overlaps(after, mine);
  if (!was.bare.eq(now.bare)) return false;
  // Overlaps already in the tab stay allowed, so one made before this check doesn't lock them out;
  // each is held to the very words it covered, so it can't move onto another of theirs.
  for (const [key, count] of now.found) if ((was.found.get(key) ?? 0) < count) return false;
  return true;
}

/**
 * The tab with `mine`'s suggestions taken back, and every piece of text carrying both one of
 * their marks and someone else's, keyed by the two marks and where that piece sits in the tab
 * taken back: a struck character by its own place, an inserted one by the place it would go.
 */
function overlaps(
  doc: Node,
  mine: (id: string) => boolean,
): { bare: Node; found: Map<string, number> } {
  const tr = new Transform(doc);
  rejectInto(tr, mine);
  const found = new Map<string, number>();
  doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    const marks = node.marks.filter(isSuggestionMark);
    const own = marks.filter((mark) => mine(String(mark.attrs["id"])));
    const others = marks.filter((mark) => !mine(String(mark.attrs["id"])));
    if (own.length === 0 || others.length === 0) return false;
    for (let at = pos; at < pos + node.nodeSize; at++) {
      const from = tr.mapping.map(at, 1);
      const place = tr.mapping.map(at + 1, -1) > from ? `char@${from}` : `gap@${from}`;
      for (const a of own)
        for (const b of others) {
          const key = `${a.type.name}:${String(a.attrs["id"])} ${b.type.name}:${String(b.attrs["id"])} ${place}`;
          found.set(key, (found.get(key) ?? 0) + 1);
        }
    }
    return false;
  });
  return { bare: tr.doc, found };
}
