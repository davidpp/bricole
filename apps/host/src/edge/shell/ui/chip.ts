import css from "./chip.css" with { type: "text" };
import { element, type Placement } from "./html";

export { css as chipCss };

/** A round outlined chip in caption type, for a role or a kind. A `<span>` by default. */
export function chip(content: string, placement?: Placement): string {
  return element("span", ["chip"], content, placement);
}

/** A revision in mono, muted and tabular; `content` is the markup that reads it out. */
export function revision(content: string, placement?: Placement): string {
  return element("span", ["revision"], content, placement);
}
