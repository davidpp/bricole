// Two ways of comparing a tab with another version of itself. replaceSteps turns "the tab should
// now hold these blocks" into the smallest steps that do it, so a whole-tab write (the Markdown
// source view, a restore, an agent's content) travels the step log like typing does and rebases
// onto concurrent edits instead of erasing them. diffBlocks lines up two versions block by block,
// by stable id, for history's "what changed" and the delta read. mergeVersions merges two people's
// versions of a tab from the one they both started from, keeping both where they collide.
import { Fragment, Slice, type Node } from "prosemirror-model";
import { ReplaceStep, Transform, type Step } from "prosemirror-transform";
import { blockHash, blockJson, maxBlockBytes, type NodeJson } from "./document";
import { identified, idPattern, newId, schema } from "./schema";

/**
 * The most bytes of JSON one step of a whole-tab change carries before it is split: one block's
 * limit and room for the step around it, so each step stays a row the platform stores, however
 * large the tab.
 */
export const maxStepJson = maxBlockBytes + 1024;

const bytes = (json: unknown) => new TextEncoder().encode(JSON.stringify(json)).length;

/**
 * Whether `step`, made on `doc`, and the step that undoes it both stay under `maxStepJson`: a page's
 * undo sends the inverse, so a large deletion is as much a large row as a large insert.
 */
const fits = (step: Step, doc: Node) =>
  bytes(step.toJSON()) <= maxStepJson && bytes(step.invert(doc).toJSON()) <= maxStepJson;

const allFit = (tr: Transform) => tr.steps.every((step, at) => fits(step, tr.docs[at] as Node));

/**
 * The steps that turn `doc` into a doc of `blocks`: empty when they are the same. One step over the
 * span that changed when it is small enough, else a step per block that changed.
 */
export function replaceSteps(doc: Node, blocks: readonly NodeJson[]): Step[] {
  const next = schema.nodeFromJSON({ type: "doc", content: blocks });
  const start = doc.content.findDiffStart(next.content);
  if (start === null) return [];
  let { a: endA, b: endB } = doc.content.findDiffEnd(next.content) ?? {
    a: doc.content.size,
    b: next.content.size,
  };
  // Repeated content can make the two ends cross the start; move both past it.
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  const tr = new Transform(doc).replace(start, endA, next.slice(start, endB));
  if (tr.doc.eq(next) && allFit(tr)) return tr.steps;
  return blockSteps(doc, next);
}

/** Whether every one of `steps`, applied in turn from `doc`, stays a row (and so does its undo). */
export function stepsFit(doc: Node, steps: readonly Step[]): boolean {
  let at = doc;
  for (const step of steps) {
    if (!fits(step, at)) return false;
    const next = step.apply(at).doc;
    if (next === null) return false;
    at = next;
  }
  return true;
}

/**
 * `steps` from `doc`, each one that does not fit (a paste or an agent's insert of many blocks, the
 * deletion of many) replaced by steps of about a block each. The same array when every step fits.
 * A paste is cut along its own shape, so the steps rebase as the paste would have; anything else
 * becomes replaceSteps' steps to the doc it made.
 */
export function boundSteps(doc: Node, steps: readonly Step[]): readonly Step[] {
  const out: Step[] = [];
  let at = doc;
  let split = false;
  for (const step of steps) {
    const next = step.apply(at).doc;
    if (next === null) return steps;
    if (fits(step, at)) {
      out.push(step);
      at = next;
      continue;
    }
    const cut = cutReplace(at, step);
    if (cut === undefined) {
      // To the doc the step made with the ids the page would give it after, so each step leaves
      // a doc the server takes, wherever a post ends.
      const made = replaceSteps(at, blockJson(identify(next, new Set())));
      out.push(...made);
      for (const each of made) at = each.apply(at).doc ?? at;
    } else {
      out.push(...cut.steps);
      at = cut.doc;
    }
    split = true;
  }
  return split ? out : steps;
}

/**
 * A replace of several blocks (a paste, an agent's insert) as steps of about a block each: first
 * the range it replaces, with the first and last block it brings, empty when they are textblocks
 * the range's ends join; then their text; then the blocks between them, a run per step. A paste
 * inside a paragraph so stays a split of that paragraph, and text someone types in it meanwhile,
 * on either side of the split, rebases into place. Blocks the replace brings without an id, or
 * with one the doc keeps, get a new one, as the page would give them after, so each step leaves a
 * doc the server takes. Undefined for any other step, or when a part still does not fit.
 */
function cutReplace(doc: Node, step: Step): { steps: Step[]; doc: Node } | undefined {
  if (!(step instanceof ReplaceStep) || step.slice.content.childCount < 2) return undefined;
  const { from, to, slice } = step;
  // Ids the doc keeps around the range: a block the slice brings with one of them (the second
  // half of a split paragraph, a copy from this tab) gets a new one.
  const kept = new Set<string>();
  doc.descendants((node, pos) => {
    if (pos >= from && pos + node.nodeSize <= to) return false;
    const id: unknown = node.attrs["id"];
    if (identified.has(node.type.name) && typeof id === "string") kept.add(id);
    return true;
  });
  const content = identify(slice.content, kept);
  const first = content.firstChild as Node;
  const last = content.lastChild as Node;
  const middle: Node[] = [];
  for (let at = 1; at < content.childCount - 1; at++) middle.push(content.child(at));
  const head = slice.openStart === 1 && first.isTextblock ? first.copy() : first;
  const tail = slice.openEnd === 1 && last.isTextblock ? last.copy() : last;
  const tr = new Transform(doc);
  try {
    const whole = new ReplaceStep(from, to, new Slice(content, slice.openStart, slice.openEnd));
    const wanted = whole.apply(doc).doc;
    if (wanted === null) return undefined;
    const skeleton = new Slice(Fragment.fromArray([head, tail]), slice.openStart, slice.openEnd);
    tr.step(new ReplaceStep(from, to, skeleton));
    // The last block's text, then the first's, then what lies between: each place is counted
    // from `from`, which the steps before it have not moved.
    if (tail !== last && last.content.size > 0)
      tr.insert(from + head.nodeSize - slice.openStart + 1, last.content);
    if (head !== first && first.content.size > 0) tr.insert(from, first.content);
    insertRuns(tr, from + first.nodeSize - slice.openStart, middle);
    return tr.doc.eq(wanted) && allFit(tr) ? { steps: tr.steps, doc: tr.doc } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `content` with a new id on each block that has none, or one already in `seen` or before it, as
 * the page's blockIds gives them: the first block with an id keeps it.
 */
function identify<T extends Node | Fragment>(content: T, seen: Set<string>): T {
  const out: Node[] = [];
  content.forEach((child) => {
    if (child.isText) {
      out.push(child);
      return;
    }
    const id: unknown = child.attrs["id"];
    let attrs = child.attrs;
    if (identified.has(child.type.name)) {
      if (typeof id !== "string" || !idPattern.test(id) || seen.has(id))
        attrs = { ...attrs, id: newId() };
      seen.add(attrs["id"] as string);
    }
    out.push(child.type.create(attrs, identify(child.content, seen), child.marks));
  });
  const fragment = Fragment.fromArray(out);
  return (content instanceof Fragment ? fragment : (content as Node).copy(fragment)) as T;
}

/**
 * The steps that turn `a` into `b`, none larger than about one block: top-level blocks line up by
 * id; a block that changed is replaced alone, a run removed goes in one step and a run added comes
 * in steps of a few blocks each.
 */
function blockSteps(a: Node, b: Node): Step[] {
  const xs = children(a);
  const ys = children(b);
  const starts: number[] = [];
  let at = 0;
  for (const child of xs) {
    starts.push(at);
    at += child.nodeSize;
  }
  starts.push(at);
  const tr = new Transform(a);
  try {
    const hunks = diffSequence(xs, ys, (p, q) => blockId(p) === blockId(q));
    // Back to front, so the places of the blocks still to do stay as `starts` has them.
    let i = xs.length;
    let j = ys.length;
    for (const hunk of [{ from: 0, to: 0, at: 0, end: 0 }, ...hunks].toReversed()) {
      for (; i > hunk.to; i--, j--) {
        const p = xs[i - 1] as Node;
        const q = ys[j - 1] as Node;
        const from = starts[i - 1] as number;
        if (!p.eq(q)) tr.replaceWith(from, from + p.nodeSize, q);
      }
      // The new blocks go in after the old ones before those go, so the tab is never empty.
      insertRuns(tr, starts[hunk.to] as number, ys.slice(hunk.at, hunk.end));
      deleteRuns(tr, starts[hunk.from] as number, xs.slice(hunk.from, hunk.to));
      i = hunk.from;
      j = hunk.at;
    }
  } catch {
    return wholeSteps(a, ys);
  }
  return tr.doc.eq(b) ? tr.steps : wholeSteps(a, ys);
}

/** Blocks that do not fit one by one: all of `ys` after `a`'s blocks, then those go. */
function wholeSteps(a: Node, ys: readonly Node[]): Step[] {
  const whole = new Transform(a);
  insertRuns(whole, a.content.size, ys);
  deleteRuns(whole, 0, children(a));
  return whole.steps;
}

/**
 * `list` cut into runs of as many blocks as stay under one step's size: their JSON and a comma each
 * within one block's limit, which leaves the rest of `maxStepJson` to the step around them.
 */
function runsOf(list: readonly Node[]): Node[][] {
  const runs: Node[][] = [];
  let run: Node[] = [];
  let size = 0;
  for (const node of list) {
    const each = bytes(node.toJSON()) + 1;
    if (run.length > 0 && size + each > maxBlockBytes) {
      runs.push(run);
      run = [];
      size = 0;
    }
    run.push(node);
    size += each;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

const sizeOf = (run: readonly Node[]) => run.reduce((sum, each) => sum + each.nodeSize, 0);

/** Inserts `list` at `pos`, a run of blocks per step. */
function insertRuns(tr: Transform, pos: number, list: readonly Node[]): void {
  for (const run of runsOf(list)) {
    tr.insert(pos, Fragment.fromArray(run));
    pos += sizeOf(run);
  }
}

/** Deletes `list`, the blocks from `pos`, a run per step from the last, so undoing each fits too. */
function deleteRuns(tr: Transform, pos: number, list: readonly Node[]): void {
  let end = pos + sizeOf(list);
  for (const run of runsOf(list).toReversed()) {
    tr.delete(end - sizeOf(run), end);
    end -= sizeOf(run);
  }
}

export type BlockChange =
  | { kind: "same" | "added" | "changed"; node: NodeJson }
  | { kind: "removed"; node: NodeJson };

const idOf = (node: NodeJson): string => String(node.attrs?.["id"] ?? "");

/**
 * `after`'s blocks in order, each marked same, added or changed (its content differs, or it moved),
 * with each block of `before` that `after` no longer has put back, marked removed, where it stood.
 */
export function diffBlocks(before: readonly NodeJson[], after: readonly NodeJson[]): BlockChange[] {
  const old = new Map(before.map((node) => [idOf(node), node]));
  const kept = new Set(after.map(idOf).filter((id) => old.has(id)));
  const out: BlockChange[] = [];
  const placed = new Set<string>();
  let i = 0;
  for (const node of after) {
    const id = idOf(node);
    // Blocks of `before` that are gone, up to the next one `after` still has, stand here.
    while (i < before.length) {
      const prior = before[i] as NodeJson;
      const priorId = idOf(prior);
      if (kept.has(priorId) && !placed.has(priorId)) break;
      if (!kept.has(priorId)) out.push({ kind: "removed", node: prior });
      i++;
    }
    const was = old.get(id);
    if (was === undefined) out.push({ kind: "added", node });
    else {
      const inPlace = i < before.length && idOf(before[i] as NodeJson) === id;
      out.push({
        kind: inPlace && blockHash(was) === blockHash(node) ? "same" : "changed",
        node,
      });
      placed.add(id);
      if (inPlace) i++;
    }
  }
  for (; i < before.length; i++) {
    const prior = before[i] as NodeJson;
    if (!kept.has(idOf(prior))) out.push({ kind: "removed", node: prior });
  }
  return out;
}

/** One run of a sequence that changed: `[from, to)` of the old one became `[at, end)` of the new. */
export type Hunk = { from: number; to: number; at: number; end: number };

/**
 * The most comparisons one line-up makes before it settles for one hunk over what is left: a
 * coarser hunk only turns a merge into a kept conflict, never into lost text.
 */
const maxWork = 20_000_000;

/**
 * The runs where `b` differs from `a`, by Myers' O((n + m) d) line-up in linear space (the middle
 * snake, recursively), after trimming their shared start and end. Answers no hunks when they are
 * equal.
 */
export function diffSequence<T>(
  a: readonly T[],
  b: readonly T[],
  same: (x: T, y: T) => boolean,
): Hunk[] {
  const eq = (i: number, j: number) => same(a[i] as T, b[j] as T);
  // Pairs a[i] = b[j] that stay, in order.
  const kept: number[] = [];
  let work = 0;
  const line = (a0: number, a1: number, b0: number, b1: number): void => {
    let tail = 0;
    while (a0 < a1 && b0 < b1 && eq(a0, b0)) kept.push(a0++, b0++);
    while (a1 > a0 && b1 > b0 && eq(a1 - 1, b1 - 1)) {
      a1--;
      b1--;
      tail++;
    }
    const n = a1 - a0;
    const m = b1 - b0;
    if (n > 0 && m > 0 && work < maxWork) {
      const snake = middle(a0, n, b0, m);
      if (snake) {
        line(a0, a0 + snake.x, b0, b0 + snake.y);
        line(a0 + snake.x, a1, b0 + snake.y, b1);
      }
    }
    for (let k = 0; k < tail; k++) kept.push(a1 + k, b1 + k);
  };
  // Where a shortest edit script crosses from the front half to the back half: a point (x, y) of
  // a[a0..a0+n) × b[b0..b0+m) to split at, or none when nothing is in common.
  const middle = (a0: number, n: number, b0: number, m: number) => {
    const max = Math.ceil((n + m) / 2);
    const offset = max;
    const size = 2 * max + 2;
    const front = new Int32Array(size).fill(-1);
    const back = new Int32Array(size).fill(-1);
    front[offset + 1] = 0;
    back[offset + 1] = 0;
    const delta = n - m;
    const odd = delta % 2 !== 0;
    let k1start = 0;
    let k1end = 0;
    let k2start = 0;
    let k2end = 0;
    for (let d = 0; d < max; d++) {
      for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
        const at = offset + k1;
        let x1 =
          k1 === -d || (k1 !== d && (front[at - 1] as number) < (front[at + 1] as number))
            ? (front[at + 1] as number)
            : (front[at - 1] as number) + 1;
        let y1 = x1 - k1;
        const from1 = x1;
        while (x1 < n && y1 < m && eq(a0 + x1, b0 + y1)) {
          x1++;
          y1++;
        }
        work += 1 + x1 - from1;
        front[at] = x1;
        if (x1 > n) k1end += 2;
        else if (y1 > m) k1start += 2;
        else if (odd) {
          const other = offset + delta - k1;
          if (other >= 0 && other < size && back[other] !== -1 && x1 >= n - (back[other] as number))
            return { x: x1, y: y1 };
        }
      }
      for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
        const at = offset + k2;
        let x2 =
          k2 === -d || (k2 !== d && (back[at - 1] as number) < (back[at + 1] as number))
            ? (back[at + 1] as number)
            : (back[at - 1] as number) + 1;
        let y2 = x2 - k2;
        const from2 = x2;
        while (x2 < n && y2 < m && eq(a0 + n - x2 - 1, b0 + m - y2 - 1)) {
          x2++;
          y2++;
        }
        work += 1 + x2 - from2;
        back[at] = x2;
        if (x2 > n) k2end += 2;
        else if (y2 > m) k2start += 2;
        else if (!odd) {
          const other = offset + delta - k2;
          if (other >= 0 && other < size && front[other] !== -1) {
            const x1 = front[other] as number;
            const y1 = x1 - (other - offset);
            if (x1 >= n - x2) return { x: x1, y: y1 };
          }
        }
      }
      if (work >= maxWork) return undefined;
    }
    return undefined;
  };
  line(0, a.length, 0, b.length);
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (let k = 0; k <= kept.length; k += 2) {
    const x = kept[k] ?? a.length;
    const y = kept[k + 1] ?? b.length;
    if (x > i || y > j) hunks.push({ from: i, to: x, at: j, end: y });
    i = x + 1;
    j = y + 1;
  }
  return hunks;
}

/** A textblock's inline content as one-position pieces: a character each, or an inline leaf. */
export function inlinePieces(block: Node): Node[] {
  const out: Node[] = [];
  block.forEach((child) => {
    if (!child.isText) {
      out.push(child);
      return;
    }
    const text = child.text ?? "";
    for (let k = 0; k < text.length; k++) out.push(child.cut(k, k + 1));
  });
  return out;
}

export const samePiece = (x: Node, y: Node) =>
  x.isText && y.isText ? x.text === y.text && x.sameMarkup(y) : x.eq(y);

const blockId = (node: Node) =>
  node.attrs["id"] === undefined ? undefined : String(node.attrs["id"]);

type Plan = {
  attrs: { pos: number; node: Node; to: Node }[];
  cuts: { from: number; to: number; content: Fragment }[];
};

/** Plans the changes that turn x into y, x's content starting at `pos` in the whole doc. */
function walk(x: Node, y: Node, pos: number, plan: Plan): void {
  if (x.isTextblock) {
    const xs = inlinePieces(x);
    const ys = inlinePieces(y);
    for (const hunk of diffSequence(xs, ys, samePiece))
      plan.cuts.push({
        from: pos + hunk.from,
        to: pos + hunk.to,
        content: Fragment.fromArray(ys.slice(hunk.at, hunk.end)),
      });
    return;
  }
  const xs: Node[] = [];
  const ys: Node[] = [];
  x.forEach((child) => xs.push(child));
  y.forEach((child) => ys.push(child));
  const starts: number[] = [];
  let at = pos;
  for (const child of xs) {
    starts.push(at);
    at += child.nodeSize;
  }
  starts.push(at);
  const keyed = xs.every((child) => blockId(child) !== undefined);
  const hunks = keyed
    ? diffSequence(xs, ys, (p, q) => blockId(p) === blockId(q))
    : xs.length === ys.length
      ? []
      : [{ from: 0, to: xs.length, at: 0, end: ys.length }];
  let i = 0;
  let j = 0;
  for (const hunk of [
    ...hunks,
    { from: xs.length, to: xs.length, at: ys.length, end: ys.length },
  ]) {
    for (; i < hunk.from; i++, j++) {
      const p = xs[i] as Node;
      const q = ys[j] as Node;
      const start = starts[i] as number;
      if (p.eq(q)) continue;
      if (p.type !== q.type || p.isLeaf) {
        plan.cuts.push({ from: start, to: start + p.nodeSize, content: Fragment.from(q) });
        continue;
      }
      if (!p.hasMarkup(q.type, q.attrs)) plan.attrs.push({ pos: start, node: p, to: q });
      walk(p, q, start + 1, plan);
    }
    if (hunk.from < hunk.to || hunk.at < hunk.end)
      plan.cuts.push({
        from: starts[hunk.from] as number,
        to: starts[hunk.to] as number,
        content: Fragment.fromArray(ys.slice(hunk.at, hunk.end)),
      });
    i = hunk.to;
    j = hunk.end;
  }
}

/**
 * The steps that turn `a` into `b`, each as small as the two allow: inside a textblock, one step
 * per run of characters that changed; inside a container, the children are lined up by id (or by
 * place, for table rows and cells) and each pair is compared in turn. Steps that leave untouched
 * whatever lies between two changes, so a concurrent edit there survives being rebased over them.
 */
export function editSteps(a: Node, b: Node): Step[] {
  if (a.eq(b)) return [];
  const tr = new Transform(a);
  const { attrs, cuts }: Plan = { attrs: [], cuts: [] };
  walk(a, b, 0, { attrs, cuts });
  try {
    for (const each of attrs)
      for (const [name, value] of Object.entries(each.to.attrs))
        if (JSON.stringify(each.node.attrs[name]) !== JSON.stringify(value))
          tr.setNodeAttribute(each.pos, name, value);
    for (const cut of cuts.toSorted((p, q) => q.from - p.from || q.to - p.to))
      tr.replaceWith(cut.from, cut.to, cut.content);
  } catch {
    return replaceSteps(a, blockJson(b));
  }
  // Steps that do not reach `b` exactly (a cut that did not fit), or a step past one block's size
  // (a run of blocks added at once), give way to replaceSteps, which keeps each step to a block.
  return tr.doc.eq(b) && allFit(tr) ? tr.steps : replaceSteps(a, blockJson(b));
}

/**
 * Two versions of one doc merged from the `base` both started from: `mine` and `theirs`. The
 * merged doc, and `conflicts`: the ids of blocks a person should look at, because both sides
 * changed them in ways that do not merge.
 */
export type Merged = { doc: Node; conflicts: string[] };

/**
 * Merges what `mine` and `theirs` each changed from `base` and never drops either side's text.
 * Edits that do not overlap merge on their own: blocks line up by id, and two people's changes to
 * one textblock merge when their runs of characters are apart. A block both changed in ways that
 * overlap (the same characters, the same attribute, a table both reshaped, a block one moved into
 * another container) stays as `theirs` has it, with `mine` copied right after it under new ids,
 * and the copy is a conflict. A block one side removed and the other changed stays, changed, and is
 * a conflict too. Blocks keep `mine`'s order when it moved any, else `theirs`'.
 */
export function mergeVersions(base: Node, mine: Node, theirs: Node): Merged {
  const conflicts: string[] = [];
  // The doc's blocks all have ids, so it merges as a sequence; should the result still fail its
  // check, both whole versions stay, mine after theirs.
  const merged =
    merge3(base, mine, theirs, conflicts) ??
    theirs.copy(
      theirs.content.append(
        Fragment.fromArray(
          children(mine).map((block) => {
            const copy = freshIds(block);
            conflicts.push(blockId(copy) as string);
            return copy;
          }),
        ),
      ),
    );
  // A block moved into another container on one side and kept on the other stands twice: the
  // second keeps its text under new ids.
  const seen = new Set<string>();
  const unique = (each: Node): Node => {
    if (each.isText) return each;
    const id = blockId(each);
    if (id !== undefined) {
      if (seen.has(id)) {
        const copy = freshIds(each);
        conflicts.push(blockId(copy) as string);
        return copy;
      }
      seen.add(id);
    }
    const children: Node[] = [];
    each.forEach((child) => children.push(unique(child)));
    return each.copy(Fragment.fromArray(children));
  };
  const doc = unique(merged);
  // A conflict inside a block that itself became a conflict names a node no longer there.
  const present = new Set<string>();
  doc.descendants((each) => {
    const id = blockId(each);
    if (id !== undefined) present.add(id);
  });
  return {
    doc,
    conflicts: conflicts.filter((id, k) => present.has(id) && conflicts.indexOf(id) === k),
  };
}

/** A node with a new id on it and on every block inside it. */
export function freshIds(each: Node): Node {
  if (each.isText) return each;
  const children: Node[] = [];
  each.forEach((child) => children.push(freshIds(child)));
  const attrs = blockId(each) === undefined ? each.attrs : { ...each.attrs, id: newId() };
  return each.type.create(attrs, Fragment.fromArray(children), each.marks);
}

const sameJson = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);

/** One node changed from `base` on both sides, merged; undefined where the two overlap. */
function merge3(base: Node, mine: Node, theirs: Node, conflicts: string[]): Node | undefined {
  if (mine.eq(base) || mine.eq(theirs)) return theirs;
  if (theirs.eq(base)) return mine;
  if (mine.type !== base.type || theirs.type !== base.type || base.isLeaf) return undefined;
  const attrs: Record<string, unknown> = {};
  for (const name of Object.keys(base.type.spec.attrs ?? {})) {
    const [was, own, other] = [base.attrs[name], mine.attrs[name], theirs.attrs[name]];
    if (!sameJson(own, was) && !sameJson(other, was) && !sameJson(own, other)) return undefined;
    attrs[name] = sameJson(own, was) ? other : own;
  }
  const marks = mine.sameMarkup(base) ? theirs.marks : mine.marks;
  let content: Fragment | undefined;
  if (base.isTextblock) content = mergeInline(base, mine, theirs);
  else {
    const [b, m, t] = [children(base), children(mine), children(theirs)];
    if ([...b, ...m, ...t].every((child) => blockId(child) !== undefined))
      content = Fragment.fromArray(mergeSequence(b, m, t, conflicts));
    else if (
      // Table rows and cells have no ids: they line up by place when the grid kept its shape.
      m.length === b.length &&
      t.length === b.length &&
      b.every(
        (child, i) =>
          child.childCount === m[i]?.childCount && child.childCount === t[i]?.childCount,
      )
    ) {
      const each = b.map((child, i) => merge3(child, m[i] as Node, t[i] as Node, conflicts));
      if (each.every((child) => child !== undefined)) content = Fragment.fromArray(each);
    }
  }
  if (content === undefined) return undefined;
  try {
    const out = base.type.create(attrs, content, marks);
    out.check();
    return out;
  } catch {
    return undefined;
  }
}

const children = (parent: Node): Node[] => {
  const out: Node[] = [];
  parent.forEach((child) => out.push(child));
  return out;
};

/**
 * A textblock's characters merged: each side's runs of changes, when no run of one side reaches
 * into a run of the other. Two insertions at one place both stay, theirs first. Undefined when
 * runs overlap.
 */
function mergeInline(base: Node, mine: Node, theirs: Node): Fragment | undefined {
  const [b, m, t] = [inlinePieces(base), inlinePieces(mine), inlinePieces(theirs)];
  const ours = diffSequence(b, m, samePiece).map((hunk) => ({ ...hunk, pieces: m, mine: true }));
  const others: typeof ours = [];
  for (const hunk of diffSequence(b, t, samePiece)) {
    const twin = ours.some(
      (own) =>
        own.from === hunk.from &&
        own.to === hunk.to &&
        own.end - own.at === hunk.end - hunk.at &&
        m.slice(own.at, own.end).every((piece, k) => samePiece(piece, t[hunk.at + k] as Node)),
    );
    if (twin) continue;
    const overlaps = ours.some((own) => {
      if (own.from === own.to || hunk.from === hunk.to)
        return own.from === own.to
          ? hunk.from < own.from && own.from < hunk.to
          : own.from < hunk.from && hunk.from < own.to;
      return own.from < hunk.to && hunk.from < own.to;
    });
    if (overlaps) return undefined;
    others.push({ ...hunk, pieces: t, mine: false });
  }
  // An insertion goes before a run that starts where it is; theirs before mine at one place.
  const all = [...ours, ...others].toSorted(
    (p, q) =>
      p.from - q.from ||
      (p.from === p.to ? 0 : 1) - (q.from === q.to ? 0 : 1) ||
      Number(p.mine) - Number(q.mine),
  );
  const out: Node[] = [];
  let at = 0;
  for (const hunk of all) {
    out.push(...b.slice(at, hunk.from), ...hunk.pieces.slice(hunk.at, hunk.end));
    at = hunk.to;
  }
  out.push(...b.slice(at));
  return Fragment.fromArray(out);
}

const byId = (siblings: Node[]) => new Map(siblings.map((each) => [blockId(each), each]));

/**
 * Sibling blocks merged by id. A block one side removed is gone unless the other changed it: then
 * it stays, changed, as a conflict. A block both changed in ways that overlap stays as theirs, with
 * mine after it under new ids. A block only one side added is kept after the block before it on
 * that side.
 */
function mergeSequence(base: Node[], mine: Node[], theirs: Node[], conflicts: string[]): Node[] {
  const [b, m, t] = [byId(base), byId(mine), byId(theirs)];
  const result = new Map<string, Node[]>();
  const merged = (id: string): Node[] => {
    const known = result.get(id);
    if (known) return known;
    const was = b.get(id);
    const own = m.get(id);
    const other = t.get(id);
    let out: Node[];
    if (was === undefined) out = own ? [own] : other ? [other] : [];
    else if (own === undefined || other === undefined) {
      const left = own ?? other;
      out = left === undefined || left.eq(was) ? [] : [left];
      if (left !== undefined && !left.eq(was)) conflicts.push(id);
    } else {
      const both = merge3(was, own, other, conflicts);
      if (both) out = [both];
      else {
        const copy = freshIds(own);
        conflicts.push(blockId(copy) as string);
        out = [other, copy];
      }
    }
    result.set(id, out);
    return out;
  };
  const kept = (siblings: Node[]) =>
    siblings.map(keyOf).filter((id) => b.has(id) && m.has(id) && t.has(id));
  // Mine moved blocks when the blocks all three hold stand in another order in it.
  const moved = kept(mine).join("\n") !== kept(base).join("\n");
  const [lead, other] = moved ? [mine, theirs] : [theirs, mine];
  const order = lead.map(keyOf).filter((id) => merged(id).length > 0);
  other.forEach((block, i) => {
    const id = keyOf(block);
    if (order.includes(id) || merged(id).length === 0) return;
    const previous = other
      .slice(0, i)
      .map(keyOf)
      .findLast((each) => order.includes(each));
    order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
  });
  const out = order.flatMap((id) => merged(id));
  const empty = schema.nodes["paragraph"];
  return out.length > 0 || empty === undefined ? out : [empty.create({ id: newId() })];
}

const keyOf = (block: Node) => String(block.attrs["id"]);
