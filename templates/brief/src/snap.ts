// The brief's prose policy: a selection that cuts a word is widened to the
// whole word before the SDK's annotator reads it. The annotator records whatever is selected, so
// this is the brief's code, not the SDK's: it moves the document's selection itself, on pointerup
// and keyup, with Selection.setBaseAndExtent.

type Direction = "backward" | "forward";

/** Letters, digits and marks, plus apostrophes and hyphens, which belong to words like "T-shirt". */
const wordBefore = /[\p{L}\p{N}\p{M}'’-]$/u;
const wordAfter = /^[\p{L}\p{N}\p{M}'’-]/u;

/**
 * Where a selection edge at `offset` in `text` goes: a point inside a word moves to that word's
 * edge in `direction`, and a point between words stays. Offsets are UTF-16 units, as a DOM
 * selection's are.
 */
export function snapOffset(text: string, offset: number, direction: Direction): number {
  let at = Math.max(0, Math.min(offset, text.length));
  const before = () => wordBefore.test(text.slice(Math.max(0, at - 2), at));
  const after = () => wordAfter.test(text.slice(at, at + 2));
  if (!before() || !after()) return at;
  if (direction === "backward")
    while (before()) at -= /[\uDC00-\uDFFF]/.test(text.charAt(at - 1)) && at > 1 ? 2 : 1;
  else while (after()) at += /[\uD800-\uDBFF]/.test(text.charAt(at)) ? 2 : 1;
  return at;
}

const anchored = "[data-bricole-anchor]";

type Point = { readonly node: Node; readonly offset: number };

/**
 * Widens the selection to whole words inside the anchored element each edge sits in. The edge the
 * selection started from widens outward. The moving edge goes the way it last moved, so that
 * Shift+Left shrinks a selection by a word instead of being widened back; without `moved`, as
 * after a pointer drag, it widens outward too. Edges outside an anchored element stay.
 */
export function snapSelection(selection: Selection, moved?: Direction): void {
  const { anchorNode, focusNode } = selection;
  if (selection.isCollapsed || anchorNode === null || focusNode === null) return;
  const anchor: Point = { node: anchorNode, offset: selection.anchorOffset };
  const focus: Point = { node: focusNode, offset: selection.focusOffset };
  const forward = order(anchor, focus) < 0;
  const base = snapPoint(anchor, forward ? "backward" : "forward");
  const extent = snapPoint(focus, moved ?? (forward ? "forward" : "backward"));
  if (base === anchor && extent === focus) return;
  selection.setBaseAndExtent(base.node, base.offset, extent.node, extent.offset);
}

/**
 * Snaps the document's selection after a pointer lifts and after a key that moved its focus.
 * Installed before the annotator starts, so its listeners run first on the same events.
 */
export function snapToWordsOn(doc: Document): void {
  let focusBeforeKey: Point | undefined;
  doc.addEventListener("pointerup", () => {
    const selection = doc.getSelection();
    if (selection !== null) snapSelection(selection);
  });
  doc.addEventListener("keydown", () => {
    const selection = doc.getSelection();
    focusBeforeKey =
      selection?.focusNode != null
        ? { node: selection.focusNode, offset: selection.focusOffset }
        : undefined;
  });
  doc.addEventListener("keyup", () => {
    const selection = doc.getSelection();
    const before = focusBeforeKey;
    if (selection === null || selection.focusNode === null || before === undefined) return;
    // Only a key that moved the focus, such as Shift+Right, changes the selection's words.
    const moved = order(before, { node: selection.focusNode, offset: selection.focusOffset });
    if (moved !== 0) snapSelection(selection, moved < 0 ? "forward" : "backward");
  });
}

/** Negative when `a` comes before `b` in the document, positive after, zero at the same place. */
function order(a: Point, b: Point): number {
  const range = new Range();
  range.setStart(a.node, a.offset);
  return -range.comparePoint(b.node, b.offset);
}

/** `point` moved to its word's edge in `direction`, or `point` itself when it stays. */
function snapPoint(point: Point, direction: Direction): Point {
  const element = (point.node instanceof Element ? point.node : point.node.parentElement)?.closest(
    anchored,
  );
  if (element == null) return point;
  const text = element.textContent ?? "";
  const offset = textOffset(element, point);
  const snapped = snapOffset(text, offset, direction);
  return snapped === offset ? point : pointAt(element, snapped);
}

/** How many UTF-16 units of `element`'s text come before `point`. */
function textOffset(element: Element, point: Point): number {
  const before = new Range();
  before.selectNodeContents(element);
  before.setEnd(point.node, point.offset);
  return before.toString().length;
}

/** The text node and offset in it where `element`'s text reaches `offset`. */
function pointAt(element: Element, offset: number): Point {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (offset <= seen + length) return { node, offset: offset - seen };
    seen += length;
  }
  return { node: element, offset: element.childNodes.length };
}
