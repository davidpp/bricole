import historySwitchCss from "./revision-list.css" with { type: "text" };
import { segmented } from "./ui/segmented";
export function revisionList(
  history: string,
  head: number,
  first: number,
  last: number,
  headLabel: "Current" | "Current at page load" = "Current",
): string {
  const rows = [];
  for (let revision = first; revision >= last; revision--) {
    rows.push(
      `<li><a href="${history}/${revision}">Revision ${revision}${revision === head ? ` <span class="current">${headLabel}</span>` : ""}</a></li>`,
    );
  }
  return `<ol class="revision-list" reversed start="${first}">${rows.join("")}</ol>`;
}

/**
 * The control joining an artifact's two history pages, first among each page head's actions:
 * Revisions lists the saved app files, Activity who did what.
 */
export function historySwitch(live: string, current: "revisions" | "activity"): string {
  const item = (page: "revisions" | "activity", label: string) =>
    `<a href="${live}/${page}"${page === current ? ' aria-current="page"' : ""}>${label}</a>`;
  return `${segmented(`${item("revisions", "Revisions")}${item("activity", "Activity")}`, { attrs: ` aria-label="History"` })}`;
}

export { historySwitchCss };
