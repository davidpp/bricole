import { element, type Placement } from "./html";
import css from "./stat.css" with { type: "text" };

export { css as statCss };

/** Figures in a grid, each from stat(). A `<dl>` by default. */
export function stats(items: string, placement?: Placement): string {
  return element("dl", ["stats"], items, placement);
}

/** One figure: its label, the figure, and a note under it, each already escaped. */
export function stat(label: string, value: string, note?: string): string {
  return `<div class="stat"><dt>${label}</dt><dd class="stat-value">${value}</dd>${note === undefined ? "" : `<dd class="stat-note">${note}</dd>`}</div>`;
}
