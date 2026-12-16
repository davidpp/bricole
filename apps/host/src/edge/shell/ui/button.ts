import css from "./button.css" with { type: "text" };

export { css as buttonCss };

/** Ink primary, outlined secondary, quiet ghost, or the danger fill of a destructive confirmation. */
export type ButtonTone = "primary" | "secondary" | "quiet" | "danger";

type Look = {
  readonly tone?: ButtonTone;
  /** 32px instead of 40px, for a row or a toolbar. */
  readonly small?: boolean;
  /** A page's own hook beside the component's classes, for a script or a page rule. */
  readonly hook?: string;
  /** The content, already escaped: text, or an icon and its text. */
  readonly label: string;
  /** Further attributes, already escaped, each with its leading space. */
  readonly attrs?: string;
};

const toneClass = {
  primary: "action",
  secondary: "secondary",
  quiet: "quiet",
  danger: "danger-action",
} as const satisfies Record<ButtonTone, string>;

function classes({ tone = "primary", small = false, hook }: Look): string {
  return [toneClass[tone], hook, small ? "is-small" : undefined].filter(Boolean).join(" ");
}

/** A `<button>`. Without `type` it submits its form, as the element does. */
export function button(
  look: Look & {
    readonly type?: "submit" | "button";
    /** Already escaped, like `value`. */
    readonly name?: string;
    readonly value?: string;
  },
): string {
  const type = look.type === undefined ? "" : ` type="${look.type}"`;
  const name = look.name === undefined ? "" : ` name="${look.name}"`;
  const value = look.value === undefined ? "" : ` value="${look.value}"`;
  return `<button class="${classes(look)}"${type}${name}${value}${look.attrs ?? ""}>${look.label}</button>`;
}

/**
 * button() inside UI SDK's Button (@ui-sdk/web), so the agent bridge on a page that loads it lists
 * the button by its text and may press it. A press still clicks the native button, which submits
 * its form. Mark a destructive one with `data-agent-confirm` on it or on its form.
 */
export function uiButton(
  look: Parameters<typeof button>[0],
  /** Options UI SDK reads from the wrapper, such as ` disabled`, each with its leading space. */
  wrapper = "",
): string {
  return `<ui-button${wrapper}>${button(look)}</ui-button>`;
}

/**
 * uiButton() disabled until People's entry has defined UI SDK's elements, for a form whose fields
 * submit only once upgraded, such as radioCards(): pressed earlier, it would post without them.
 */
export function uiButtonAwaitingUpgrade(look: Parameters<typeof button>[0]): string {
  return uiButton(
    { ...look, attrs: `${look.attrs ?? ""} disabled` },
    " disabled data-awaits-upgrade",
  );
}

/** A link drawn as a button, for a way on that is a GET. `href` is already escaped. */
export function linkButton(look: Look & { readonly href: string }): string {
  return `<a class="${classes(look)}" href="${look.href}"${look.attrs ?? ""}>${look.label}</a>`;
}
