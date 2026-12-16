import { element, type Placement } from "./html";
import css from "./list-card.css" with { type: "text" };

export { css as listCardCss };

/** A bordered 12px card of rows; a page sets its columns with --list-columns. A `<div>` by default. */
export function listCard(rows: string, placement?: Placement): string {
  return element("div", ["list-card"], rows, placement);
}

/** The caption row over the columns, hidden below 40rem. */
export function listHead(cells: string, placement?: Placement): string {
  return element("div", ["list-head"], cells, placement);
}

/** One 56px row. A `<li>` by default, for a card that is a `<ul>`. */
export function listRow(cells: string, placement?: Placement): string {
  return element("li", ["list-row"], cells, placement);
}

/** A row's one primary link, which makes the whole row clickable. `href` is already escaped. */
export function rowLink(label: string, href: string, { hook, attrs = "" }: Placement = {}): string {
  return element("a", ["row-link"], label, {
    ...(hook === undefined ? {} : { hook }),
    attrs: ` href="${href}"${attrs}`,
  });
}

/** Secondary text in a row or a callout. A `<span>` by default. */
export function muted(content: string, placement?: Placement): string {
  return element("span", ["muted"], content, placement);
}
