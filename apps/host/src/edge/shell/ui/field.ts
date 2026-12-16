import { icons } from "./icons";
import css from "./field.css" with { type: "text" };
import { escapeHtml, type Placement } from "./html";

export { css as fieldCss };

/** A 40px text field. `attrs` carries its id, name, type and the rest, already escaped. */
export function input({ hook, attrs = "" }: Omit<Placement, "tag">): string {
  return `<input class="${hook === undefined ? "input" : `input ${hook}`}"${attrs}>`;
}

/** A select drawn as a text field; `options` is its `<option>` markup, already escaped. */
export function select(options: string, { hook, attrs = "" }: Omit<Placement, "tag">): string {
  return `<select class="${hook === undefined ? "input" : `input ${hook}`}"${attrs}>${options}</select>`;
}

/**
 * UI SDK's Field (@ui-sdk/web) around a text input: once People's entry upgrades it, `ui-field`
 * names the input from its label and describes it with its hint, and the agent bridge lists it by
 * that label. The input stays native and submits with its form. `label` and `hint` are already
 * escaped; `attrs` carries the input's name, type and the rest. The parts carry their `data-slot`
 * from the server, as UI SDK writes it on upgrade, so nothing restyles when it does.
 *
 * With an `id`, the server writes the same connections itself: the input takes the id and is named
 * by the label and described by the hint through `aria-labelledby` and `aria-describedby`, so it is
 * named before the script runs, or when it never does. The field rewrites them on upgrade.
 */
export function textField({
  label,
  hint,
  id,
  hook,
  attrs = "",
}: { readonly label: string; readonly hint?: string; readonly id?: string } & Omit<
  Placement,
  "tag"
>): string {
  const own = (suffix: string) => (id === undefined ? "" : ` id="${id}-${suffix}"`);
  const connected =
    id === undefined
      ? ""
      : ` id="${id}" aria-labelledby="${id}-label"${hint === undefined ? "" : ` aria-describedby="${id}-hint"`}`;
  const description =
    hint === undefined
      ? ""
      : `<ui-field-description data-slot="field-description"${own("hint")}>${hint}</ui-field-description>`;
  return `<ui-field${hook === undefined ? "" : ` class="${hook}"`} data-slot="field"><ui-field-label data-slot="field-label"${own("label")}>${label}</ui-field-label><ui-input>${input({ attrs: ` data-slot="input"${connected}${attrs}` })}</ui-input>${description}</ui-field>`;
}

/** One choice of a radio group, its label and hint already escaped. */
export type RadioChoice = { readonly value: string; readonly label: string; readonly hint: string };

/**
 * UI SDK's Radio Group as cards: one tab stop, arrow keys between choices, and the checked value
 * submitted under `name` through ElementInternals, so there is no native radio and the group needs
 * People's entry to choose or submit. Each card is the radio itself, named by its label and
 * described by its hint; `id` prefixes their ids, and `labelledBy` names the group. The checked
 * card carries `data-checked` from the server, as UI SDK writes it on upgrade.
 *
 * The agent bridge names a choice by the card's text, so the hint is `aria-hidden`: the choice then
 * reads "Admin", not "AdminAlso manages…", and a step can choose it by that label. Screen readers
 * still hear the hint, since `aria-describedby` reads an element it names even when it is hidden.
 */
export function radioCards(
  choices: readonly RadioChoice[],
  {
    name,
    checked,
    id,
    labelledBy,
    hook,
  }: {
    readonly name: string;
    readonly checked: string;
    readonly id: string;
    readonly labelledBy: string;
    readonly hook?: string;
  },
): string {
  const cards = choices
    .map(({ value, label, hint }) => {
      const on = value === checked;
      const own = `${id}-${value}`;
      return `<ui-radio class="radio-card" value="${value}" aria-labelledby="${own}" aria-describedby="${own}-hint"${on ? " data-checked" : ""}><span class="radio-mark" aria-hidden="true"><ui-radio-indicator data-slot="radio-indicator"${on ? " data-checked" : " hidden"}></ui-radio-indicator></span><span class="radio-text"><span class="radio-name" id="${own}">${label}</span><span class="radio-hint" id="${own}-hint" aria-hidden="true">${hint}</span></span></ui-radio>`;
    })
    .join("");
  return `<ui-radio-group class="${hook === undefined ? "radio-cards" : `radio-cards ${hook}`}" name="${name}" default-value="${checked}" aria-labelledby="${labelledBy}">${cards}</ui-radio-group>`;
}

/**
 * Native radios as rows, for a form that must submit without a script: each row is a label around
 * the radio, its name and a hint, so the whole row picks it. The radio is named by the name alone
 * and described by the hint. `id` prefixes their ids; the caller wraps the rows in a fieldset whose
 * legend names the group.
 */
export function radioList(
  choices: readonly RadioChoice[],
  {
    name,
    checked,
    id,
    hook,
  }: {
    readonly name: string;
    readonly checked: string;
    readonly id: string;
    readonly hook?: string;
  },
): string {
  const rows = choices
    .map(({ value, label, hint }) => {
      const own = `${id}-${value}`;
      return `<label class="radio-row"><input class="radio-input" type="radio" name="${name}" value="${value}" aria-labelledby="${own}" aria-describedby="${own}-hint"${value === checked ? " checked" : ""}><span class="radio-text"><span class="radio-name" id="${own}">${label}</span><span class="radio-hint" id="${own}-hint">${hint}</span></span></label>`;
    })
    .join("");
  return `<div class="${hook === undefined ? "radio-list" : `radio-list ${hook}`}">${rows}</div>`;
}

/** The field occupies its final position before the listing router loads, disabled until then. */
export function renderListingFilter(label: string): string {
  return `<div class="host-filter" data-host-filter role="search" aria-label="${escapeHtml(label)}">
<label class="visually-hidden" for="host-filter-input">${escapeHtml(label)}</label>
<div class="field">${icons.search}<input type="search" id="host-filter-input" placeholder="${escapeHtml(label)}" autocomplete="off" spellcheck="false" disabled></div>
<span role="status"></span>
</div>`;
}
