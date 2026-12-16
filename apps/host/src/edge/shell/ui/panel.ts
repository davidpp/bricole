import { element, type Placement } from "./html";
import css from "./panel.css" with { type: "text" };

export { css as panelCss };

/** A settings-like panel: one task in a bordered 12px box. A `<section>` by default. */
export function panel(
  content: string,
  { danger = false, ...placement }: Placement & { readonly danger?: boolean } = {},
): string {
  return element("section", ["panel", danger && "is-danger"], content, placement);
}

/** Panels that sit together, spaced as one. */
export function panelGroup(content: string, placement?: Placement): string {
  return element("div", ["panel-group"], content, placement);
}

/** The panel's padded body; a `row` puts what the action does, then the action, on one line. */
export function panelBody(
  content: string,
  { row = false, ...placement }: Placement & { readonly row?: boolean } = {},
): string {
  return element("div", ["panel-body", row && "panel-row"], content, placement);
}

/** The heading block at the top of a panel's body. */
export function panelHead(content: string, placement?: Placement): string {
  return element("div", ["panel-head"], content, placement);
}

/** A muted line under a panel's heading. A `<p>` by default. */
export function panelHint(content: string, placement?: Placement): string {
  return element("p", ["panel-hint"], content, placement);
}

/** The wash footer that holds the panel's action. */
export function panelFoot(content: string, placement?: Placement): string {
  return element("div", ["panel-foot"], content, placement);
}

/** The footer's controls, at its end. */
export function panelActions(content: string, placement?: Placement): string {
  return element("div", ["panel-actions"], content, placement);
}
