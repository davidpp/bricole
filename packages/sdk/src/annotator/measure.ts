import { contextUnits, quoteUnits } from "@bricole/protocol/constants";

// A comment's words are UTF-16 offsets into a scope's textContent, as JavaScript string indexes
// count. Offsets here are measured over that text, never over the DOM node offsets
// a Range carries, so a quote found in one place is found the same way everywhere.

/**
 * `[start, end)` without whitespace at either edge, or undefined when nothing else is left. The
 * person's range is kept as selected otherwise: a double click takes a trailing space on some
 * platforms, and whitespace at an edge is never what someone points at.
 */
export function trimEdges(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } | undefined {
  let from = Math.max(0, start);
  let to = Math.min(text.length, end);
  while (from < to && /\s/.test(text.charAt(from))) from++;
  while (to > from && /\s/.test(text.charAt(to - 1))) to--;
  return from < to ? { start: from, end: to } : undefined;
}

/** Whether a text has anything to point at: an empty or whitespace-only one has not. */
export function hasWords(text: string): boolean {
  return trimEdges(text, 0, text.length) !== undefined;
}

export type Quote = {
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly start: number;
  readonly end: number;
};

const isHigh = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLow = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/**
 * The quote of `[start, end)` with its context, or undefined when the words are too long or cut a
 * surrogate pair. The context is shortened rather than cut inside a pair, so every part is
 * well-formed Unicode, as the host requires.
 */
export function quoteOf(text: string, start: number, end: number): Quote | undefined {
  const exact = text.slice(start, end);
  if (exact.length === 0 || exact.length > quoteUnits || !exact.isWellFormed()) return undefined;
  let from = Math.max(0, start - contextUnits);
  if (from > 0 && isLow(text.charCodeAt(from)) && isHigh(text.charCodeAt(from - 1))) from++;
  let to = Math.min(text.length, end + contextUnits);
  if (to < text.length && isHigh(text.charCodeAt(to - 1)) && isLow(text.charCodeAt(to))) to--;
  return { exact, prefix: text.slice(from, start), suffix: text.slice(end, to), start, end };
}

/**
 * Where a stored quote is in a scope's text now, in this order: its offsets when they
 * still hold the same words, then the words with their context, then the words alone when they
 * occur once. Undefined when none of these finds it: the comment is orphaned there.
 */
export function locate(
  text: string,
  quote: {
    readonly exact: string;
    readonly prefix: string;
    readonly suffix: string;
    readonly start?: number | undefined;
    readonly end?: number | undefined;
  },
): { start: number; end: number } | undefined {
  const { exact, prefix, suffix, start, end } = quote;
  if (start !== undefined && end !== undefined && text.slice(start, end) === exact)
    return { start, end };
  const inContext = text.indexOf(prefix + exact + suffix);
  if (inContext >= 0)
    return { start: inContext + prefix.length, end: inContext + prefix.length + exact.length };
  const first = text.indexOf(exact);
  if (first < 0 || text.indexOf(exact, first + 1) >= 0) return undefined;
  return { start: first, end: first + exact.length };
}

/** The offset into `root`'s text of a DOM position inside it. */
export function textOffset(root: Node, node: Node, offset: number): number {
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(node, offset);
  return before.toString().length;
}

/** The DOM range of text offsets `[start, end)` in `root`, to highlight or scroll to. */
export function rangeOf(root: Node, start: number, end: number): Range {
  const range = document.createRange();
  range.selectNodeContents(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.nodeValue?.length ?? 0;
    if (start >= seen && start <= seen + length) range.setStart(node, start - seen);
    if (end >= seen && end <= seen + length) {
      range.setEnd(node, end - seen);
      break;
    }
    seen += length;
  }
  return range;
}
