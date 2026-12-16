import { escapeHtml } from "./html";
import css from "./page-head.css" with { type: "text" };

export { css as pageHeadCss };

/**
 * A page's header: its title in the display face, an optional lede, and actions at the end of the
 * title's line. Every host page but the artifact view opens with one.
 */
export function renderPageHead({
  title,
  lede,
  actions,
  titleId,
}: {
  /** Plain text. */
  readonly title: string;
  /** Plain text under the title. */
  readonly lede?: string;
  /** Controls beside the title, already escaped. */
  readonly actions?: string;
  readonly titleId?: string;
}): string {
  const id = titleId === undefined ? "" : ` id="${escapeHtml(titleId)}"`;
  return `<header class="page-head"><h1${id}>${escapeHtml(title)}</h1>${actions ? `<div class="page-actions">${actions}</div>` : ""}${lede ? `<p class="page-lede">${escapeHtml(lede)}</p>` : ""}</header>`;
}
