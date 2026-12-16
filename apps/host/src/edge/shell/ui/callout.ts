import css from "./callout.css" with { type: "text" };
import { element, type Placement } from "./html";

export { css as calloutCss };

/** A note inside a page: a leading icon, then a line or two, already escaped. A `<div>` by default. */
export function callout(
  content: string,
  { tone, ...placement }: Placement & { readonly tone?: "attention" | "error" } = {},
): string {
  return element("div", ["callout", tone && `is-${tone}`], content, placement);
}
