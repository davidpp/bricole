import { linkButton } from "./button";
import { escapeHtml } from "./html";
import { icons } from "./icons";
import { renderPageHead } from "./page-head";
import css from "./section-frame.css" with { type: "text" };

export { css as sectionFrameCss };

/**
 * The frame every page of a multi-page section shares, such as Admin's Usage | People: the
 * section's switch on a line of its own, then the way back on a page inside a section page, then
 * the page head and the page's content. The switch, the way back and the title start at the same
 * place on every page of the section, whatever the title's length or the page's own actions, so
 * moving between the section's pages or drilling into one moves none of them.
 */
export function sectionFrame({
  nav,
  back,
  pageHead,
  narrow = false,
  body,
}: {
  /** The section's switch, already escaped: a segmented() whose current page is marked. */
  readonly nav: string;
  /**
   * On a page inside a section page, the way back to it: its address and its name ("People"), plain
   * text. It reads "Back to People", and on the narrowest phones just "People", so the bar keeps one
   * line; its accessible name stays "Back to People".
   */
  readonly back?: { readonly href: string; readonly to: string } | undefined;
  /** The page head: its own actions only, never the section's switch or the way back. */
  readonly pageHead: Parameters<typeof renderPageHead>[0];
  /** Holds the content to the reading measure, as a confirmation's card; its start stays put. */
  readonly narrow?: boolean | undefined;
  /** The content, already escaped. */
  readonly body: string;
}): string {
  const way =
    back === undefined
      ? ""
      : linkButton({
          tone: "quiet",
          href: escapeHtml(back.href),
          label: `${icons.back}<span><span class="section-back-lead">Back to </span>${escapeHtml(back.to)}</span>`,
          attrs: ` aria-label="Back to ${escapeHtml(back.to)}"`,
        });
  return `<div class="section-frame">
<div class="section-bar">${nav}${way}</div>
${renderPageHead(pageHead)}
<div class="section-body${narrow ? " is-narrow" : ""}">
${body}
</div>
</div>`;
}
