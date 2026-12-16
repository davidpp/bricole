/** Escapes text for HTML element content and double-quoted attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => entities[char as keyof typeof entities]);
}

const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Where a component part goes: its element, a page's own hook class beside the component's, and
 * further attributes, already escaped, each with its leading space. */
export type Placement = {
  readonly tag?: string;
  readonly hook?: string;
  readonly attrs?: string;
};

/** One element whose class list starts with a component's classes, then the page's hook. */
export function element(
  defaultTag: string,
  classes: readonly (string | false | undefined)[],
  content: string,
  { tag = defaultTag, hook, attrs = "" }: Placement = {},
): string {
  const names = [...classes, hook].filter(Boolean).join(" ");
  return `<${tag} class="${names}"${attrs}>${content}</${tag}>`;
}
