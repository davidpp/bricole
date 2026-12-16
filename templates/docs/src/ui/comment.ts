import type { BrowserBricole, CommentTarget } from "@bricole/sdk/browser";
import type { EditorView } from "prosemirror-view";
import { useEffect } from "react";

export const viewPath = () => `${location.pathname}${location.search}`;

function selectedIn(editor: HTMLElement): boolean {
  const selection = document.getSelection();
  return (
    selection !== null &&
    !selection.isCollapsed &&
    editor.contains(selection.anchorNode) &&
    editor.contains(selection.focusNode)
  );
}

/**
 * The toolbar owns selections in the editor. Its last range survives blur, so use the browser
 * selection to give the SDK its button back as soon as someone selects text elsewhere.
 */
export function useDocumentComments(bricole: BrowserBricole, view: EditorView | null) {
  const comments = bricole.viewer.can("comments.write") ? bricole.comments : undefined;
  useEffect(() => {
    if (!comments) return;
    if (!view) return comments.annotate();
    let stop: (() => void) | undefined;
    const update = () => {
      if (selectedIn(view.dom)) {
        stop?.();
        stop = undefined;
      } else stop ??= comments.annotate();
    };
    update();
    document.addEventListener("selectionchange", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      stop?.();
    };
  }, [comments, view]);

  return comments && ((target: CommentTarget) => comments.propose({ ...target, path: viewPath() }));
}

/** Comment quotes count UTF-16 units in the rendered anchor, including the context on either side. */
export function passageQuote(text: string, from: number, to: number) {
  const selected = text.slice(from, to);
  const exact = selected.trim();
  if (!exact || !exact.isWellFormed()) return undefined;
  if (exact.length > 2000) return "too-long";
  const start = from + selected.length - selected.trimStart().length;
  const end = start + exact.length;
  // Don't leave half of an emoji at either outer edge of the 32-unit context.
  const prefix = text.slice(Math.max(0, start - 32), start).replace(/^\p{Surrogate}/u, "");
  const suffix = text.slice(end, end + 32).replace(/\p{Surrogate}$/u, "");
  return { exact, start, end, prefix, suffix };
}

/**
 * Focus can move to the toolbar, so take the range from the editor's selection. Its positions
 * count node boundaries, while the host highlights offsets in the nearest shared anchor's text.
 * For a passage across blocks that anchor may be the open tab.
 */
export function passageTarget(view: EditorView): CommentTarget | "too-long" | undefined {
  const { from, to } = view.state.selection;
  const start = view.domAtPos(from, 1);
  const end = view.domAtPos(to, -1);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  const parent = range.commonAncestorContainer;
  const anchor = (parent instanceof Element ? parent : parent.parentElement)?.closest(
    "[data-bricole-anchor]",
  );
  const element = anchor?.getAttribute("data-bricole-anchor");
  if (!anchor || !element) return undefined;

  const length = range.toString().length;
  range.selectNodeContents(anchor);
  range.setEnd(start.node, start.offset);
  const offset = range.toString().length;
  const text = passageQuote(anchor.textContent ?? "", offset, offset + length);
  if (!text || text === "too-long") return text;
  const label = anchor.getAttribute("data-bricole-label")?.trim() || "Selected text";
  return { part: { element }, label: label.slice(0, 200).toWellFormed(), text };
}
