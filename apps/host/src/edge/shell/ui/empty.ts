import css from "./empty.css" with { type: "text" };
import { element, type Placement } from "./html";

export { css as emptyCss };

/** An empty state: a dashed box, a title and a line on what will appear and how. A `<div>` by default. */
export function empty(content: string, placement?: Placement): string {
  return element("div", ["empty"], content, placement);
}

/** The crayon underline behind an empty state's title, the one place a crayon mark may sit. */
export function crayonUnderline(attrs: string): string {
  return `<img class="crayon-underline"${attrs}>`;
}
