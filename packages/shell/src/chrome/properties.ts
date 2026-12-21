import {
  foldProperty,
  valueName,
  unnamed,
  propertyChoices,
  propertySuggestions,
} from "@bricole/protocol/properties";
import type { Answer, Api, PropertyValues } from "./api";
import { el, focusQuietly } from "../common/dom";

// The artifact view's Properties card. The host renders it whole, values included, with
// its controls disabled; this binds them. Each change is a `set_artifact_property` PATCH with the page's
// session and CSRF token. A change shows at once as pending, then the card takes the values the
// host answers with, so a repeat, a replaced `one` value or someone else's write all land as the
// host holds them. A refusal rolls the change back and says why next to the control, and typed
// text stays in its field until the host accepts it.

type Option = { readonly id: string; readonly name: string; readonly disabled?: boolean };
type Definition = {
  readonly key: string;
  readonly name: string;
  readonly cardinality: "one" | "many";
  readonly options?: readonly Option[];
  readonly disabled?: boolean;
};
type CardData = {
  readonly definitions: readonly Definition[];
  readonly values: PropertyValues;
  readonly inUse: PropertyValues;
  readonly editable: readonly string[];
};

const maxLength = 100;

const fold = foldProperty;

type Pending = { readonly add?: string; readonly remove?: string };

/** One key's section: it redraws from the host's values, keeping a change of its own in flight. */
type Section = { readonly key: string; readonly reconcile: (values: readonly string[]) => void };

export function bindProperties(client: Api): void {
  const card = document.querySelector<HTMLElement>("[data-properties]");
  const script = card?.querySelector("script[data-properties-data]");
  const status = card?.querySelector<HTMLElement>("[data-properties-status]");
  if (!card || !script || !status) return;
  let data: CardData;
  try {
    data = JSON.parse(script.textContent ?? "") as CardData;
  } catch {
    return;
  }
  let held: PropertyValues = data.values;
  const sections: Section[] = [];
  const announce = (text: string) => {
    status.textContent = text;
  };
  for (const definition of data.definitions) {
    const element = card.querySelector<HTMLElement>(
      `.prop-key[data-key="${CSS.escape(definition.key)}"]`,
    );
    if (!element) continue;
    const section = bindKey(element, definition, {
      client,
      announce,
      editable: data.editable.includes(definition.key),
      values: () => held[definition.key] ?? [],
      // A write answers every key, so each section takes what the host now holds.
      commit: (values) => {
        held = values;
        for (const each of sections) each.reconcile(held[each.key] ?? []);
      },
      inUse: data.inUse[definition.key] ?? [],
    });
    if (section) sections.push(section);
  }
}

type KeyContext = {
  readonly client: Api;
  readonly announce: (text: string) => void;
  /** Whether the viewer may change this key; a disabled key's values stay removable. */
  readonly editable: boolean;
  readonly values: () => readonly string[];
  readonly commit: (values: PropertyValues) => void;
  readonly inUse: readonly string[];
};

function bindKey(
  section: HTMLElement,
  definition: Definition,
  context: KeyContext,
): Section | undefined {
  const { key } = definition;
  const form = section.querySelector<HTMLFormElement>("form[data-add]");
  const control = form?.querySelector<HTMLInputElement | HTMLSelectElement>(".prop-control");
  const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
  const error = section.querySelector<HTMLElement>(".prop-error");
  const holder = section.querySelector<HTMLElement>(".prop-held");
  const heading = section.querySelector<HTMLElement>("h3") ?? section;
  if (!error || !holder) return undefined;
  let busy = false;
  let pending: Pending | undefined;

  const showError = (text: string, invalid = false) => {
    error.textContent = text;
    error.hidden = false;
    if (control && invalid) control.setAttribute("aria-invalid", "true");
  };
  const clearError = () => {
    error.textContent = "";
    error.hidden = true;
    control?.removeAttribute("aria-invalid");
  };

  // The values as chips: those the host holds, then the change in flight.
  const render = (values: readonly string[]) => {
    const chips = chipsOf(definition, values, pending, context.editable);
    if (chips.length === 0) {
      holder.replaceChildren(el("p", { class: "prop-none" }, "None yet"));
      return;
    }
    const items = chips.map((chip) =>
      el(
        "li",
        {
          class: chip.unnamed ? "prop-value is-id" : "prop-value",
          "data-value": chip.value,
          "aria-busy": chip.note === undefined ? undefined : "true",
        },
        el("span", { class: "prop-value-text" }, chip.name),
        chip.note === undefined ? undefined : el("span", { class: "prop-pending" }, chip.note),
        chip.removable
          ? el(
              "button",
              { class: "prop-remove", type: "button", "data-remove": chip.value, disabled: busy },
              closeIcon(),
              el(
                "span",
                { class: "visually-hidden" },
                `Remove ${chip.name} from ${definition.name}`,
              ),
            )
          : undefined,
      ),
    );
    holder.replaceChildren(el("ul", { class: "prop-values" }, ...items));
  };

  // A select offers the enabled options the key doesn't hold; a datalist the values in use it doesn't.
  const refreshChoices = (values: readonly string[]) => {
    const choices = choicesOf(definition, values);
    if (control instanceof HTMLSelectElement && choices !== undefined) {
      const chosen = control.value;
      control.replaceChildren(
        el("option", { value: "" }, choices.length === 0 ? "Every option is set" : "Choose…"),
        ...choices.map((option) => el("option", { value: option.id }, option.name)),
      );
      // A choice made while another key's write landed survives the redraw.
      if (choices.some((option) => option.id === chosen)) control.value = chosen;
    } else if (control instanceof HTMLInputElement && control.list) {
      control.list.replaceChildren(
        ...propertySuggestions(context.inUse, values).map((value) => el("option", { value })),
      );
    }
    if (submit && definition.cardinality === "one")
      submit.textContent = values.length > 0 ? "Change" : "Set";
  };

  // A select with nothing left to offer stays disabled until a removal frees an option.
  const sync = () => {
    const exhausted = choicesOf(definition, context.values())?.length === 0;
    if (control) control.disabled = busy || exhausted;
    if (submit) submit.disabled = busy || exhausted;
    for (const button of holder.querySelectorAll<HTMLButtonElement>(".prop-remove"))
      button.disabled = busy;
  };

  const reconcile = (values: readonly string[]) => {
    render(values);
    refreshChoices(values);
    sync();
  };

  const change = async (kind: "add" | "remove", value: string): Promise<boolean> => {
    busy = true;
    pending = kind === "add" ? { add: value } : { remove: value };
    clearError();
    reconcile(context.values());
    const answer = await context.client.setProperty(key, { [kind]: [value] });
    busy = false;
    pending = undefined;
    const outcome = settle(definition, kind, value, answer);
    if (outcome.saved) context.commit(outcome.properties);
    else {
      // Back to what the host holds now, which another key's write may have moved meanwhile.
      reconcile(context.values());
      showError(outcome.error, outcome.invalid);
    }
    context.announce(outcome.announce);
    return outcome.clearsInput;
  };

  // Focus goes where `focusAfter` says, onto controls that exist now that the chips are redrawn.
  const refocus = (target: Focus) => {
    const element =
      target === "control"
        ? control
        : target === "heading"
          ? undefined
          : holder.querySelector<HTMLButtonElement>(
              `.prop-remove[data-remove="${CSS.escape(target.remove)}"]`,
            );
    if (element) element.focus();
    else focusQuietly(heading);
  };

  if (context.editable && form && control && submit) {
    control.addEventListener("input", clearError);
    control.addEventListener("change", clearError);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      const value = control.value.trim();
      if (value === "") {
        showError(
          control instanceof HTMLSelectElement ? "Choose a value first." : "Type a value first.",
          true,
        );
        control.focus();
        return;
      }
      if (value.length > maxLength) {
        showError(`A value is at most ${maxLength} characters.`, true);
        control.focus();
        return;
      }
      void change("add", value).then((saved) => {
        // Typed text stays until the host accepts it.
        if (saved) control.value = "";

        refocus(
          focusAfter("add", saved, value, context.values(), context.editable, !control.disabled),
        );
      });
    });
  }

  if (context.editable)
    holder.addEventListener("click", (event) => {
      const button = (event.target as Element | null)?.closest<HTMLButtonElement>(".prop-remove");
      const value = button?.dataset["remove"];
      if (!button || value === undefined || busy) return;
      void change("remove", value).then((saved) => {
        const usable = control !== undefined && control !== null && !control.disabled;
        refocus(focusAfter("remove", saved, value, context.values(), context.editable, usable));
      });
    });

  if (context.editable) sync();
  return { key, reconcile };
}

/** One value as the card draws it. */
export type Chip = {
  readonly value: string;
  readonly name: string;
  /** An option ID the definition no longer names, set in mono. */
  readonly unnamed: boolean;
  /** Shown while the host hasn't answered a change to this value. */
  readonly note?: "Saving" | "Removing";
  readonly removable: boolean;
};

/**
 * A key's chips: the values the host holds, then a pending addition. Adding to a `one` key
 * replaces its value, and adding one the key already holds in another case is a repeat, so it
 * marks that chip rather than drawing a second.
 */
export function chipsOf(
  definition: Definition,
  values: readonly string[],
  pending: Pending | undefined,
  editable: boolean,
): Chip[] {
  const add = pending?.add;
  const repeat = add === undefined ? undefined : values.find((value) => fold(value) === fold(add));
  const kept =
    add !== undefined && repeat === undefined && definition.cardinality === "one" ? [] : values;
  const shown = add === undefined || repeat !== undefined ? values : [...kept, add];
  return shown.map((value) => {
    const adding =
      add !== undefined && (value === repeat || (repeat === undefined && value === add));
    const removing = pending?.remove === value;
    const fresh = adding && repeat === undefined;
    return {
      value,
      name: valueName(definition, value),
      unnamed: unnamed(definition, value),
      ...(adding ? { note: "Saving" as const } : removing ? { note: "Removing" as const } : {}),
      removable: editable && !fresh,
    };
  });
}

/** The enabled options a closed key doesn't hold; undefined for an open key. */
export function choicesOf(
  definition: Definition,
  values: readonly string[],
): readonly Option[] | undefined {
  return propertyChoices(definition, values);
}

export type Outcome =
  | {
      readonly saved: true;
      readonly properties: PropertyValues;
      readonly announce: string;
      /** Only an accepted value empties its field. */
      readonly clearsInput: true;
    }
  | {
      readonly saved: false;
      readonly error: string;
      /** A 400: the value itself was refused, so its field is marked invalid. */
      readonly invalid: boolean;
      readonly announce: string;
      readonly clearsInput: false;
    };

/** What the card does with the host's answer to one change. */
export function settle(
  definition: Definition,
  kind: "add" | "remove",
  value: string,
  answer: Answer<{ readonly properties: PropertyValues }>,
): Outcome {
  if (answer.ok) {
    const name = valueName(definition, value);
    return {
      saved: true,
      properties: answer.value.properties,
      announce: `${definition.name}: ${kind === "add" ? "added" : "removed"} ${name}.`,
      clearsInput: true,
    };
  }
  const { code, status, message } = answer.error;
  const error = refusal(code, status, message, definition.name);
  return { saved: false, error, invalid: status === 400, announce: error, clearsInput: false };
}

type Focus = "control" | "heading" | { readonly remove: string };

/**
 * Where focus goes once a change settles: a refused Remove keeps it; a removal hands it to the
 * next value's Remove, then the control; an addition returns to the control. Without any of
 * them (the last value of a disabled key, or a select with nothing left), the key's heading.
 */
export function focusAfter(
  kind: "add" | "remove",
  saved: boolean,
  value: string,
  values: readonly string[],
  editable: boolean,
  controlUsable: boolean,
): Focus {
  if (kind === "remove" && !saved) return { remove: value };
  const next = values[0];
  if (kind === "remove" && editable && next !== undefined) return { remove: next };
  return controlUsable ? "control" : "heading";
}

/** Why the host refused, in the card's words; a 400 carries the host's own, which names the rule. */
export function refusal(code: string, status: number, message: string, name: string): string {
  if (code === "network") return "Couldn’t reach Bricole. Your change wasn’t saved; try again.";
  if (code === "malformed")
    return "Bricole saved something this page can’t read. Reload to see the current values.";
  if (code === "csrf")
    return "Your sign-in changed since this page loaded. Reload it and try again.";
  if (code === "forbidden") return `Your role here doesn’t allow changing ${name}. Ask an owner.`;
  if (status === 404) return "This artifact is no longer shared with you. Reload to check.";
  if (status === 409)
    return `${message === "" ? "This changed since the page loaded." : message} Reload to see the current values, then try again.`;
  if (status === 400 && message !== "") return message;
  return "Bricole couldn’t save this change. Try again.";
}

function closeIcon(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M4 4l8 8M12 4l-8 8");
  svg.append(path);
  return svg;
}
