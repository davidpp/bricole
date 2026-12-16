import { maxLabelChars } from "@bricole/protocol/constants";
import type { CommentTarget } from "../types";
import { hasWords, locate, quoteOf, rangeOf, textOffset, trimEdges } from "./measure";

// The declarative anchors any app puts on its elements: `data-bricole-anchor` for a
// region its UI declares, `data-bricole-entity` for one thing in its data, and
// `data-bricole-label` for what the reader would call it. The platform never parses a key.

const anchorAttribute = "data-bricole-anchor";
const entityAttribute = "data-bricole-entity";
const labelAttribute = "data-bricole-label";
const anchored = `[${anchorAttribute}], [${entityAttribute}]`;

/** At most this many anchors are reported for a view, as the channel allows. */
const anchorLimit = 1000;

type Part = NonNullable<CommentTarget["part"]>;

/** The current view: the path and query relative to the origin, never a fragment. */
export function currentPath(): string {
  const path = `${location.pathname}${location.search}`;
  return path.startsWith("/") && !/^\/[/\\]/.test(path) && path.length <= 1024 ? path : "/";
}

/** The part an element declares. An entity names data, so it wins over a region key. */
export function partOf(element: Element): Part | undefined {
  const entity = element.getAttribute(entityAttribute);
  if (entity !== null && entityKey.test(entity)) return { entity };
  const key = element.getAttribute(anchorAttribute);
  if (key !== null && elementKey.test(key)) return { element: key };
  if (entity !== null || key !== null)
    console.warn("Bricole skips an anchor whose key the platform would refuse", element);
  return undefined;
}

// The forms the host accepts. One malformed key would invalidate the
// whole view message, so an element with one is skipped instead.
const entityKey = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const elementKey = /^[^\s\p{Cc}]{1,128}$/u;

/** What the reader would call a part: its label, or the start of its text. */
export function labelOf(element: Element): string | undefined {
  const label = element.getAttribute(labelAttribute)?.trim() || shorten(element.textContent ?? "");
  if (label === "") return undefined;
  const cut = label.slice(0, maxLabelChars);
  // A label is well-formed text: never end it on half a surrogate pair.
  return cut.isWellFormed() ? cut : cut.slice(0, -1);
}

function shorten(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Every anchor in the view, with its label, for the panel's "Comment on…" list. */
export function viewAnchors(): { part: Part; label: string }[] {
  const anchors: { part: Part; label: string }[] = [];
  for (const element of document.querySelectorAll(anchored)) {
    const part = partOf(element);
    const label = labelOf(element);
    if (part !== undefined && label !== undefined) anchors.push({ part, label });
    if (anchors.length === anchorLimit) break;
  }
  return anchors;
}

function elementOf(part: Part): Element | undefined {
  const [attribute, key] =
    "entity" in part ? [entityAttribute, part.entity] : [anchorAttribute, part.element];
  return document.querySelector(`[${attribute}="${CSS.escape(key)}"]`) ?? undefined;
}

const closestAnchored = (node: Node): Element | undefined =>
  (node instanceof Element ? node : node.parentElement)?.closest(anchored) ?? undefined;

/**
 * The anchored element a selection is about: the nearest one around both of its ends, or the one
 * it starts in when the rest of it is only whitespace, as when a triple click runs into the next
 * paragraph. Undefined for a selection about the view.
 */
function anchoredScope(range: Range): Element | undefined {
  const around = closestAnchored(range.commonAncestorContainer);
  if (around !== undefined) return around;
  const start = closestAnchored(range.startContainer);
  if (start === undefined) return undefined;
  const rest = document.createRange();
  rest.setStartAfter(start);
  rest.setEnd(range.endContainer, range.endOffset);
  return hasWords(rest.toString()) ? undefined : start;
}

/**
 * The target a selection makes: its anchored element, or the view when there is none, and the
 * selected words exactly, trimmed of whitespace at the edges only. Undefined when the selection
 * holds no words, too many, or ones a quote cannot keep.
 */
export function targetOfSelection(range: Range): CommentTarget | undefined {
  const element = anchoredScope(range);
  const scope = element ?? document.body;
  if (!scope.contains(range.startContainer)) return undefined;
  const text = scope.textContent ?? "";
  const end = scope.contains(range.endContainer)
    ? textOffset(scope, range.endContainer, range.endOffset)
    : text.length;
  const words = trimEdges(text, textOffset(scope, range.startContainer, range.startOffset), end);
  const quote = words && quoteOf(text, words.start, words.end);
  if (quote === undefined) return undefined;
  const part = element && partOf(element);
  const label = element && labelOf(element);
  if (part === undefined || label === undefined) return { path: currentPath(), text: quote };
  // A region lives on its view; an entity can be shown anywhere, so it names no view.
  return "entity" in part
    ? { part, text: quote, label }
    : { path: currentPath(), part, text: quote, label };
}

/** Where a comment's target is in the current view (the first two steps of re-anchoring). */
export type Anchoring =
  /** Found; `range` is what to highlight, absent for a whole view or a whole artifact. */
  | { readonly found: true; readonly range?: Range; readonly element?: Element }
  | { readonly found: false };

export function anchor(
  target: CommentTarget,
  resolvePicked?: (key: string, label?: string) => Element | undefined,
): Anchoring {
  if (target.path !== undefined && target.path !== currentPath()) return { found: false };
  const element =
    target.part === undefined
      ? undefined
      : (elementOf(target.part) ??
        ("element" in target.part
          ? resolvePicked?.(target.part.element, target.label)
          : undefined));
  if (target.part !== undefined && element === undefined) return { found: false };
  const scope = element ?? document.body;
  if (target.text === undefined) {
    if (element === undefined) return { found: true };
    const range = document.createRange();
    range.selectNodeContents(element);
    return { found: true, range, element };
  }
  const at = locate(scope.textContent ?? "", target.text);
  if (at === undefined) return { found: false };
  return { found: true, range: rangeOf(scope, at.start, at.end), element: scope };
}

/**
 * Whether what an anchoring found has a box the reader could see. An app that hides a view rather
 * than unmounting it keeps its anchors in the document, so finding one is not enough to show it.
 * Words are judged by their own content: their scope can be the whole body, or `display: contents`
 * with no box of its own, while the words sit in a hidden part.
 */
export function rendered(where: Anchoring): boolean {
  if (!where.found) return false;
  const { element, range } = where;
  if (range !== undefined && !range.collapsed) {
    const start = range.startContainer;
    const at = start instanceof Element ? start : start.parentElement;
    return at !== null && shows(at) && range.getClientRects().length > 0;
  }
  return element === undefined || shows(element);
}

/**
 * Whether an element is visible and has a box, or sits in the nearest ancestor with one when it is
 * `display: contents`. Visibility is read from the element itself, since `visibility: hidden` keeps
 * the box and its rects, and is inherited through a `display: contents` element.
 */
function shows(element: Element): boolean {
  if (getComputedStyle(element).visibility !== "visible") return false;
  let at: Element | null = element;
  while (at !== null && getComputedStyle(at).display === "contents") at = at.parentElement;
  if (at === null) return true;
  return typeof at.checkVisibility === "function"
    ? at.checkVisibility()
    : at.getClientRects().length > 0;
}
