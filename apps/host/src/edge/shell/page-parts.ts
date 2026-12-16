import copyableCss from "./copyable.css" with { type: "text" };
import partsCss from "./page-parts.css" with { type: "text" };
import { escapeHtml } from "./ui/html";

// Page-level parts the host's settings-like pages share (Settings, Public website, Delete, Connected
// agents, consent, revision history and the notices): line icons, a drawn check list, a status chip
// and a field to copy from. Their sheets sit in the pages layer; a part that becomes a component
// moves to ui/ with its function.

/** Line icons in layout.ts's style: 16px, one 1.5 stroke. */
export const partIcons = {
  check: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.25 3 3 6-6.5"/></svg>`,
  alert: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.25 14.25 13.5H1.75z"/><path d="M8 6.5v3M8 11.6v.15"/></svg>`,
  info: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 7.25v4M8 4.85V5"/></svg>`,
  globe: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.6 1.7 2.4 3.7 2.4 6S9.6 12.3 8 14C6.4 12.3 5.6 10.3 5.6 8S6.4 3.7 8 2z"/></svg>`,
  back: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 3.5 5 8l4.5 4.5"/></svg>`,
  eye: `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z"/><circle cx="8" cy="8" r="2"/></svg>`,
} as const;

/** A list of what something may do, each item behind a drawn check. Items are already escaped. */
export function checkList(items: readonly string[], className = ""): string {
  const extra = className === "" ? "" : ` ${className}`;
  return `<ul class="check-list${extra}">${items.map((item) => `<li>${item}</li>`).join("")}</ul>`;
}

/**
 * A command, URL or secret to paste, selectable as one piece without script. Its Copy button stays
 * hidden until the shell's script can serve it. A labelled one is its card's anchor, set a step
 * larger. The artifact page's cards and the People page's new token use it.
 */
export function copyable(id: string, text: string, what: string, labelledBy?: string): string {
  const anchor =
    labelledBy === undefined
      ? `<div class="copyable">`
      : `<div class="copyable anchor" role="group" aria-labelledby="${labelledBy}">`;
  return `${anchor}<code id="${id}">${escapeHtml(text)}</code><button class="copy" type="button" data-copy="${id}" data-copied="Copied ${escapeHtml(what)}" hidden><span class="copy-label">Copy</span><span class="visually-hidden"> ${escapeHtml(what)}</span></button></div>`;
}

/** The copyable field's CSS, apart from partsCss so the artifact page takes only this. */
export { copyableCss };
export { partsCss };
