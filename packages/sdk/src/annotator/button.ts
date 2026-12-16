// The Comment button beside a selection: a top-layer popover whose contents sit in a
// closed shadow root, so it needs no class, container or positioning context from the app, and the
// app's CSS cannot reach inside it. It draws the host's button and popover under the
// host's own --bricole-* names, which an app may set to restyle it. The frame is cross-origin, so
// the host's tokens never reach it: each fallback is the host's value, copied from
// apps/host/src/edge/shell/ui/tokens.css, light and dark.

const styles = `
:host {
  color-scheme: light dark;
  --_primary: var(--bricole-primary, #15171a);
  --_primary-hover: var(--bricole-primary-hover, #2b2e33);
  --_on-primary: var(--bricole-on-primary, #ffffff);
  --_paper: var(--bricole-paper, #ffffff);
  --_rule: var(--bricole-rule, #e4e5e8);
  --_ink-muted: var(--bricole-ink-muted, #50555c);
  --_ring: var(--bricole-brand-ink, var(--bricole-brand, #17613f));
  --_radius: var(--bricole-radius, 8px);
  --_lift: var(--bricole-shadow-frame, 0 1px 2px rgb(21 23 26 / 0.05), 0 12px 32px -12px rgb(21 23 26 / 0.14));
  --_pop: var(--bricole-shadow-pop, 0 0 0 1px var(--_rule), 0 12px 32px -12px rgb(21 23 26 / 0.24));
}
@media (prefers-color-scheme: dark) {
  :host {
    --_primary: var(--bricole-primary, #eceef1);
    --_primary-hover: var(--bricole-primary-hover, #d4d7dc);
    --_on-primary: var(--bricole-on-primary, #131416);
    --_paper: var(--bricole-paper, #131416);
    --_rule: var(--bricole-rule, #2a2d31);
    --_ink-muted: var(--bricole-ink-muted, #a3a9b2);
    --_ring: var(--bricole-brand-ink, #5bbf8c);
    --_lift: var(--bricole-shadow-frame, 0 1px 2px rgb(0 0 0 / 0.4), 0 12px 32px -12px rgb(0 0 0 / 0.55));
  }
}
/* Set every inherited property the app could otherwise pass in. */
button, p {
  box-sizing: border-box;
  margin: 0;
  letter-spacing: normal;
  text-transform: none;
  text-align: start;
  text-decoration: none;
  font-style: normal;
  font-family: var(--bricole-font-text, "Funnel Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
  font-size: 0.875rem;
  border-radius: var(--_radius);
}
/* The host's primary button (.action): 40px with an 8px radius in label type, ink with paper text. */
button {
  display: inline-flex;
  align-items: center;
  min-height: 2.5rem;
  padding: 0 1rem;
  border: 1px solid var(--_primary);
  background: var(--_primary);
  color: var(--_on-primary);
  font-weight: 500;
  line-height: 1;
  letter-spacing: 0.005em;
  white-space: nowrap;
  box-shadow: var(--_lift);
  cursor: pointer;
  transition: background-color 120ms ease-out, border-color 120ms ease-out, box-shadow 120ms ease-out;
}
button:hover {
  border-color: var(--_primary-hover);
  background: var(--_primary-hover);
}
/* The host's two-ring focus: paper, then the brand's ink, the one green on the button. */
button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--_paper), 0 0 0 4px var(--_ring);
}
/* Why this selection cannot take a comment: the host's popover, solid paper with its pop shadow. */
p {
  max-width: 18rem;
  padding: 0.5rem 0.75rem;
  border: 0;
  background: var(--_paper);
  color: var(--_ink-muted);
  line-height: 1.45;
  box-shadow: var(--_pop);
}
@media (pointer: coarse) { button { min-height: 2.75rem; } }
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
/* Forced colours drop every shadow, so edges and the focus ring are borders and outlines here. */
@media (forced-colors: active) {
  button, button:hover { border-color: ButtonText; }
  button:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }
  p { border: 1px solid CanvasText; }
}`;

export type CommentButton = {
  /** Offers the button under `rect`, inserted after `after` so it is the next Tab stop there. */
  show(rect: DOMRect, after: Element | undefined): void;
  /** Says why this selection cannot be commented on, in the same place. */
  hint(text: string, rect: DOMRect, after: Element | undefined): void;
  hide(): void;
  /** Whether focus or a pointer is on the button now, so a selection change must not hide it. */
  holds(target: EventTarget | null): boolean;
};

export function commentButton(onPress: () => void): CommentButton {
  const host = document.createElement("div");
  host.dataset["bricole"] = "comment-button";
  const popover = "showPopover" in host;
  if (popover) host.popover = "manual";
  // Inline, so neither the UA's [popover] box nor an app's rule moves it.
  host.style.cssText =
    "position:fixed;inset:auto;margin:0;padding:0;border:0;background:transparent;overflow:visible;z-index:2147483647;";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = styles;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Comment";
  const note = document.createElement("p");
  root.append(style, button);
  // Pressing it must not collapse the selection it is about.
  button.addEventListener("pointerdown", (event) => event.preventDefault());
  button.addEventListener("click", () => onPress());

  const place = (rect: DOMRect, after: Element | undefined) => {
    if (after === undefined || after === document.body) document.body.append(host);
    else if (host.previousElementSibling !== after) after.after(host);
    if (popover && !host.matches(":popover-open")) host.showPopover();
    host.hidden = false;
    const gap = 8;
    const { width, height } = host.getBoundingClientRect();
    const left = Math.min(Math.max(gap, rect.right - width), innerWidth - width - gap);
    const below = rect.bottom + gap;
    const top = below + height > innerHeight - gap ? Math.max(gap, rect.top - height - gap) : below;
    host.style.left = `${Math.max(gap, left)}px`;
    host.style.top = `${top}px`;
  };

  return {
    show(rect, after) {
      root.replaceChildren(style, button);
      place(rect, after);
    },
    hint(text, rect, after) {
      note.textContent = text;
      root.replaceChildren(style, note);
      place(rect, after);
    },
    hide() {
      if (popover && host.matches(":popover-open")) host.hidePopover();
      host.hidden = true;
      host.remove();
    },
    holds(target) {
      return target === host || (target instanceof Node && host.contains(target));
    },
  };
}
