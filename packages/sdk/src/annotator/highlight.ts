// Highlights use the CSS Custom Highlight API, so the app's DOM, where offsets must hold, is never
// touched. An app restyles them with ::highlight(bricole-comment) and
// ::highlight(bricole-comment-active), or with the host's --bricole-mark, --bricole-brand-2 and
// --bricole-brand, which these fall back from. The fallbacks are the host's values
// (apps/host/src/edge/shell/ui/tokens.css): the mark is crayon yellow mixed into the page, and the
// passage the reader picked in the panel is underlined in the brand.

export const commentHighlight = "bricole-comment";
export const activeHighlight = "bricole-comment-active";

// Crayon yellow mixed into transparent rather than into paper, so the app's own background shows
// through and its text keeps the contrast it had, in a light page or a dark one.
const mix = (share: number) =>
  `color-mix(in oklab, var(--bricole-brand-2, #f5bc0b) ${share}%, transparent)`;
const yellow = (share: number) => `var(--bricole-mark, ${mix(share)})`;
// The brand as text, as the host's --bricole-brand-ink: the brand itself in a light page, lifted in
// a dark one.
const brandInk = "var(--bricole-brand-ink, var(--bricole-brand, #17613f))";

// First in the document, so any rule the app writes for these names wins the cascade. Both follow
// the app's colour scheme. On a dark page yellow lifts the background towards the light text, so the
// overlay is thinner there: at 20% and 35% over #0a0a0a, #fafafa text keeps 12.8:1 and 8.4:1. The
// brand underline is the active passage's cue in either scheme.
const defaults = `
::highlight(${commentHighlight}) { background-color: ${yellow(45)}; }
::highlight(${activeHighlight}) {
  background-color: ${yellow(70)};
  text-decoration: underline 2px ${brandInk};
  text-underline-offset: 0.2em;
}
@supports (color: light-dark(red, red)) {
  ::highlight(${commentHighlight}) {
    background-color: var(--bricole-mark, light-dark(${mix(45)}, ${mix(20)}));
  }
  ::highlight(${activeHighlight}) {
    background-color: var(--bricole-mark, light-dark(${mix(70)}, ${mix(35)}));
    text-decoration-color: light-dark(${brandInk}, var(--bricole-brand-ink, #5bbf8c));
  }
}
@media (forced-colors: active) {
  ::highlight(${commentHighlight}), ::highlight(${activeHighlight}) {
    background-color: Mark;
    color: MarkText;
  }
}`;

let styled = false;

/** Shows `ranges` under one highlight name, or clears it when there are none. */
export function highlight(name: string, ranges: readonly Range[]): void {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  if (!styled) {
    const style = document.createElement("style");
    style.dataset["bricole"] = "highlights";
    style.textContent = defaults;
    document.head.prepend(style);
    styled = true;
  }
  if (ranges.length === 0) CSS.highlights.delete(name);
  else CSS.highlights.set(name, new Highlight(...ranges));
}

/** The DOM position under a point, where the browser can say. */
export function caretAt(x: number, y: number): { node: Node; offset: number } | undefined {
  if ("caretPositionFromPoint" in document) {
    const position = document.caretPositionFromPoint(x, y);
    return position === null ? undefined : { node: position.offsetNode, offset: position.offset };
  }
  // WebKit before caretPositionFromPoint.
  const legacy = (document as { caretRangeFromPoint?: (x: number, y: number) => Range | null })
    .caretRangeFromPoint;
  const range = legacy?.call(document, x, y) ?? null;
  return range === null ? undefined : { node: range.startContainer, offset: range.startOffset };
}
