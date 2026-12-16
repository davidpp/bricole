import { quoteUnits } from "@bricole/protocol/constants";
import type { AppMessage } from "@bricole/protocol";
import { hello, insideFrame, onShellPort, portOpened, shellMessage } from "../channel";
import type { CommentTarget } from "../types";
import { anchor, currentPath, rendered, targetOfSelection, viewAnchors } from "./anchor";
import { commentButton } from "./button";
import { activeHighlight, caretAt, commentHighlight, highlight } from "./highlight";
import { elementPicker } from "./picker";
import { lookWithApp } from "./reveal";

// The app's half of comments: it tells the shell which view is showing and what it
// anchors, proposes targets, and draws the highlights of the comments the shell says are on this
// view. It never posts a comment and never sees a body or an author; the shell's composer does
// both, on the host's origin.

/** The most results one comments.anchored message carries (protocol's channel.ts). */
const anchoredBatch = 1000;

export type Comments = {
  annotate(): () => void;
  enableElementPicking(): void;
  propose(target: CommentTarget): void;
  onReveal(handler: (target: CommentTarget) => void | Promise<void>): void;
};

/** Comments calls that do nothing, for a page outside a shell. */
const inert: Comments = {
  enableElementPicking() {},
  annotate: () => () => {},
  propose: () => {},
  onReveal: () => {},
};

/**
 * `proposes` is whether the viewer may write comments. Without it the page still reports its view,
 * which the shell mirrors to the address bar, but offers no Comment button or picker.
 */
export function shellComments(
  shellOrigin: string,
  artifact: string,
  revision: number,
  { proposes }: { readonly proposes: boolean },
): Comments {
  if (!insideFrame) return inert;
  let picker: ReturnType<typeof elementPicker> | undefined;
  let port: MessagePort | undefined;
  let shown: readonly { id: string; target: CommentTarget }[] = [];
  let found = new Map<string, Range>();
  let revealHandler: ((target: CommentTarget) => void | Promise<void>) | undefined;
  let lastView = "";
  let lastAnchored = "";
  // The newest reveal, which alone moves the page: an earlier one finishing after it leaves the
  // scroll and the active highlight to it.
  let latestReveal = 0;

  const send = (message: AppMessage) => port?.postMessage(message);

  const sendView = () => {
    const view = {
      type: "comments.view",
      path: currentPath(),
      anchors: viewAnchors(),
      ...(picker && matchMedia("(any-pointer: fine)").matches && { picksElements: true }),
      ...(revealHandler && { reveals: true }),
    } as const;
    const text = JSON.stringify(view);
    if (text === lastView) return;
    lastView = text;
    send(view as AppMessage);
  };

  /** Anchors every comment shown on this view, highlights the found ones and reports them all. */
  const reanchor = () => {
    found = new Map();
    const results = shown.map(({ id, target }) => {
      const where = anchor(target, picker?.resolve);
      if (where.found && where.range !== undefined) found.set(id, where.range);
      return { id, found: where.found };
    });
    highlight(commentHighlight, [...found.values()]);
    // Only a change is news: the shell redraws on each report.
    const report = JSON.stringify(results);
    if (results.length === 0 || report === lastAnchored) return;
    lastAnchored = report;
    // The channel takes at most this many results in one message.
    for (let from = 0; from < results.length; from += anchoredBatch)
      send({
        type: "comments.anchored",
        results: results.slice(from, from + anchoredBatch),
      } as AppMessage);
  };

  const reveal = async (request: string | undefined, id: string, target: CommentTarget) => {
    const mine = ++latestReveal;
    const handler = revealHandler;
    const { seen: where, settled } = await lookWithApp(
      () => anchor(target, picker?.resolve),
      rendered,
      handler && (() => handler(target)),
    );
    const showing = rendered(where);
    if (mine === latestReveal && where.found) {
      const at = where.range ?? undefined;
      highlight(activeHighlight, at === undefined ? [] : [at]);
      const element = where.element ?? at?.startContainer.parentElement ?? undefined;
      const motion = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
      element?.scrollIntoView({ behavior: motion, block: "center" });
    }
    // A handler past its deadline proves nothing missing: unless the target shows, the shell hears
    // nothing and lets the reader try again. An older shell names no request and expects no answer.
    if (request !== undefined && (settled || showing))
      send({ type: "comments.revealed", request, shown: showing } as AppMessage);
    if (where.found && !found.has(id)) reanchor();
  };

  const onReveal = (next: (target: CommentTarget) => void | Promise<void>) => {
    revealHandler = next;
    sendView();
  };

  onShellPort(shellOrigin, (next) => {
    port?.close();
    port = next;
    picker?.set("off");
    lastView = "";
    lastAnchored = "";
    next.addEventListener("message", (event) => {
      const message = shellMessage(event.data);
      if (message === undefined) return;
      switch (message.type) {
        case "hello":
          return;
        case "comments.picker":
          return picker?.set(message.mode);
        case "comments.show":
          shown = message.comments;
          return reanchor();
        case "comments.reveal":
          return void reveal(message.request, message.id, message.target);
        default:
          // A relayed call's answer, which relay.ts reads.
          return;
      }
    });
    // A port listened to with addEventListener delivers only once started.
    next.start();
    send(hello(artifact, revision));
    portOpened(next);
    sendView();
  });

  // A view changes with history and with the app's DOM; either can change the path or the anchors.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const viewChanged = () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      sendView();
      if (shown.length > 0) reanchor();
    }, 150);
  };
  addEventListener("popstate", viewChanged);
  // An app with routes changes the view with pushState and replaceState, which fire no event.
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    history[method] = function (this: History, ...args: Parameters<History["pushState"]>) {
      original.apply(this, args);
      viewChanged();
    };
  }
  const observe = () =>
    new MutationObserver(viewChanged).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-bricole-anchor", "data-bricole-entity", "data-bricole-label"],
    });
  if (document.body === null) addEventListener("DOMContentLoaded", observe, { once: true });
  else observe();

  // A click on a highlight tells the shell which comment it is.
  document.addEventListener("click", (event) => {
    if (found.size === 0 || !(document.getSelection()?.isCollapsed ?? true)) return;
    const at = caretAt(event.clientX, event.clientY);
    if (at === undefined) return;
    for (const [id, range] of found)
      if (range.isPointInRange(at.node, at.offset)) {
        highlight(activeHighlight, [range]);
        return send({ type: "comments.select", id } as AppMessage);
      }
  });

  if (!proposes) return { ...inert, onReveal };
  return {
    enableElementPicking() {
      if (picker) return;
      picker = elementPicker(
        revision,
        (target, point) => send({ type: "comments.propose", target, point }),
        (enabled) => send({ type: "comments.togglePicker", enabled }),
      );
      sendView();
      if (shown.length) reanchor();
    },
    annotate: () => watchSelection((target) => send({ type: "comments.propose", target })),
    propose: (target) => send({ type: "comments.propose", target } as AppMessage),
    onReveal,
  };
}

/**
 * Selection-to-comment: once a selection settles, offer the Comment button beside it. It records
 * the document's selection exactly as it stands, trimmed of whitespace at its edges only; an app
 * with its own selection policy changes the selection before this reads it.
 */
function watchSelection(propose: (target: CommentTarget) => void): () => void {
  let target: CommentTarget | undefined;
  let pointerDown = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const button = commentButton(() => {
    if (target === undefined) return;
    propose(target);
    button.hide();
  });

  const update = () => {
    if (pointerDown) return;
    const selection = document.getSelection();
    const range =
      selection !== null && selection.rangeCount > 0 && !selection.isCollapsed
        ? selection.getRangeAt(0)
        : undefined;
    if (range === undefined) {
      target = undefined;
      if (!button.holds(document.activeElement)) button.hide();
      return;
    }
    const rects = range.getClientRects();
    const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
    const after =
      (range.endContainer instanceof Element
        ? range.endContainer
        : range.endContainer.parentElement
      )?.closest("[data-bricole-anchor], [data-bricole-entity]") ?? undefined;
    target = targetOfSelection(range);
    if (target !== undefined) return button.show(rect, after);
    if (range.toString().trim().length > quoteUnits)
      return button.hint("Select a shorter passage to comment on it.", rect, after);
    button.hide();
  };
  // Every read waits on a timer started by the event, never inside it: an app's own pointerup or
  // keyup listener on document, registered before or after this one, has adjusted the selection
  // by then (a template that widens to whole words does exactly that), and the selectionchange
  // its adjustment fires restarts the wait. The annotator records the selection as it settled.
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(update, 120);
  };
  const down = (event: PointerEvent) => {
    if (!button.holds(event.target)) pointerDown = true;
  };
  const up = () => {
    pointerDown = false;
    schedule();
  };

  document.addEventListener("selectionchange", schedule);
  document.addEventListener("pointerdown", down);
  document.addEventListener("pointerup", up);
  document.addEventListener("keyup", schedule);
  addEventListener("resize", schedule);
  schedule();
  return () => {
    clearTimeout(timer);
    document.removeEventListener("selectionchange", schedule);
    document.removeEventListener("pointerdown", down);
    document.removeEventListener("pointerup", up);
    document.removeEventListener("keyup", schedule);
    removeEventListener("resize", schedule);
    button.hide();
  };
}
