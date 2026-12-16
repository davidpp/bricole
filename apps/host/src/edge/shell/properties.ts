import propertiesCss from "./properties.css" with { type: "text" };
import { input, select } from "./ui/field";
import { icons } from "./ui/icons";
import { escapeHtml } from "./ui/html";
import { button, linkButton } from "./ui/button";
import {
  foldProperty,
  maxPropertyFilters,
  parsePropertyFilter,
  valueName,
  unnamed,
  propertyChoices,
  propertySuggestions,
  type ParsedFilter,
  type PropertyList,
  type ListingSort,
  type ArtifactProperties,
  type PropertyDefinition,
  type ArtifactId,
} from "@bricole/protocol";

// Properties as the library and the artifact view draw them.

export type { ArtifactProperties, PropertyDefinition };

export const maxFilters = maxPropertyFilters;

const fold = foldProperty;

/**
 * The page's `property` parameters as filters. A parameter that isn't one of the three forms, or
 * names a key no host could define, is dropped, as is a repeat; a link someone edited by hand
 * still renders. A value is split at the first `=` only, so a value may itself hold one.
 */
export function parseFilters(raw: readonly string[]): ParsedFilter[] {
  const filters: ParsedFilter[] = [];
  const seen = new Set<string>();
  for (const each of raw) {
    const text = each.trim();
    const filter = parsePropertyFilter(text);
    if (filter === undefined) continue;
    const id = filterId(filter);
    if (seen.has(id)) continue;
    seen.add(id);
    filters.push(filter);
    if (filters.length === maxFilters) break;
  }
  return filters;
}

/** The parameter's text, as the form and every link send it. */
export function filterParam(filter: ParsedFilter): string {
  return filter.match === "has"
    ? filter.key
    : filter.match === "missing"
      ? `!${filter.key}`
      : `${filter.key}=${filter.value}`;
}

// Two filters are the same when their parameters match, with an open value compared folded.
function filterId(filter: ParsedFilter): string {
  return filter.match === "value" ? `${filter.key}=${fold(filter.value)}` : filterParam(filter);
}

export function withFilter(filters: readonly ParsedFilter[], added: ParsedFilter): ParsedFilter[] {
  return parseFilters([...filters, added].map(filterParam));
}

export function withoutFilter(
  filters: readonly ParsedFilter[],
  removed: ParsedFilter,
): ParsedFilter[] {
  const id = filterId(removed);
  return filters.filter((each) => filterId(each) !== id);
}

/** Builds the library's URL for a set of filters: the page's view kept, both cursors dropped. */
export type FilterHref = (filters: readonly ParsedFilter[]) => string;

/** The key’s display name, or its ID if no longer defined. */
function keyName(definition: PropertyDefinition | undefined, key: string): string {
  return definition?.name ?? key;
}

type Held = {
  readonly key: string;
  readonly value: string;
  readonly definition?: PropertyDefinition;
};

/** An artifact's values in the host's key order, then keys the vocabulary doesn't list. */
function heldValues(properties: ArtifactProperties | undefined, vocabulary: PropertyList): Held[] {
  if (properties === undefined) return [];
  const known = new Map(vocabulary.definitions.map((each) => [each.key, each]));
  const keys = [
    ...vocabulary.definitions
      .map((each) => each.key)
      .filter((key) => Object.hasOwn(properties, key)),
    ...Object.keys(properties).filter((key) => !known.has(key)),
  ];
  return keys.flatMap((key) =>
    (properties[key] ?? []).map((value) => {
      const definition = known.get(key);
      return definition === undefined ? { key, value } : { key, value, definition };
    }),
  );
}

/** How many of a row's values show before the `+n` that lists them all. */
export const visibleChips = 3;

function chip(
  { key, value, definition }: Held,
  href: string,
  filters: readonly ParsedFilter[],
): string {
  const name = valueName(definition, value);
  const active = filters.some(
    (each) => filterId(each) === filterId({ key, match: "value", value }),
  );
  const effect = active
    ? "Already active"
    : filters.some((each) => each.key === key && each.match === "value")
      ? "Adds to results"
      : "Narrows results";
  const label = `${keyName(definition, key)}: ${name} — ${effect}`;
  const mono = unnamed(definition, value) ? " is-id" : "";
  return `<a class="prop-chip${mono}" href="${escapeHtml(href)}" title="${escapeHtml(label)}"${active ? ' aria-current="true"' : ""}><span class="visually-hidden">${escapeHtml(keyName(definition, key))}: </span><span class="prop-chip-text">${escapeHtml(name)}</span></a>`;
}

/**
 * A row's or card's properties: the first few values as chips that each add their filter, then a
 * `+n` button whose popover lists every key and value. The popover needs no script, and in it the
 * text wraps, so a value cut short in a chip is readable in full by pointer, keyboard and touch.
 * `id` is unique on the page, since each row's popover is its own element.
 */
export function renderChips({
  id,
  properties,
  vocabulary,
  filters,
  href,
  visible = visibleChips,
}: {
  readonly id: string;
  readonly properties: ArtifactProperties | undefined;
  readonly vocabulary: PropertyList;
  readonly filters: readonly ParsedFilter[];
  readonly href: FilterHref;
  /** How many values show before the `+n`; a narrow card shows fewer than a list row. */
  readonly visible?: number;
}): string {
  const held = heldValues(properties, vocabulary);
  if (held.length === 0) return "";
  const link = (each: Held) =>
    href(withFilter(filters, { key: each.key, match: "value", value: each.value }));
  const shown = held.slice(0, visible).map((each) => `<li>${chip(each, link(each), filters)}</li>`);
  const hidden = held.length - visible;
  const more =
    hidden > 0
      ? `<li><button class="prop-more" type="button" popovertarget="${escapeHtml(id)}">+${hidden}<span class="visually-hidden">, show all ${held.length} properties</span></button>${overflow(id, held, link, filters)}</li>`
      : "";
  return `<ul class="prop-chips" aria-label="Properties">${shown.join("")}${more}</ul>`;
}

function overflow(
  id: string,
  held: readonly Held[],
  link: (each: Held) => string,
  filters: readonly ParsedFilter[],
): string {
  const groups = new Map<string, Held[]>();
  for (const each of held) groups.set(each.key, [...(groups.get(each.key) ?? []), each]);
  const rows = [...groups.values()]
    .map((values) => {
      const first = values[0]!;
      const name = keyName(first.definition, first.key);
      const items = values.map((each) => `<li>${chip(each, link(each), filters)}</li>`).join("");
      return `<div class="prop-pop-key"><p class="prop-pop-name">${escapeHtml(name)}</p><ul class="prop-chips is-wrapping">${items}</ul></div>`;
    })
    .join("");
  return `<div class="prop-pop" id="${escapeHtml(id)}" popover role="group" aria-label="All ${held.length} properties">${rows}</div>`;
}

/** The token text for an active filter, in the words a reader uses. */
function filterLabel(
  filter: ParsedFilter,
  vocabulary: PropertyList,
): {
  readonly key: string;
  readonly value: string;
  readonly mono: boolean;
} {
  const definition = vocabulary.definitions.find((each) => each.key === filter.key);
  const key = keyName(definition, filter.key);
  if (filter.match === "has") return { key, value: "any value", mono: false };
  if (filter.match === "missing") return { key, value: "not set", mono: false };
  const stored =
    (
      definition?.options?.map((option) => option.id) ??
      vocabulary.valuesInUse[filter.key] ??
      []
    ).find((value) => fold(value) === fold(filter.value)) ?? filter.value;
  return {
    key,
    value: valueName(definition, stored),
    mono: unnamed(definition, stored),
  };
}

/** The page's filters as words, for the page's title and the summary. */
export function describeFilters(
  filters: readonly ParsedFilter[],
  vocabulary: PropertyList,
): string {
  return filters
    .map((filter) => {
      const { key, value } = filterLabel(filter, vocabulary);
      return `${key}: ${value}`;
    })
    .join(", ");
}

/**
 * The library's property filter: a Filter button whose popover is a GET form, one fieldset per
 * enabled key, then the active filters as tokens that each remove themselves. Checkboxes named
 * `property` serialize to the listing's repeated parameter on their own, so filtering needs no
 * script; Apply submits, and nothing submits on change. An active filter no fieldset offers (a
 * disabled key, an option or value nobody holds now, a key the host doesn't define) rides along as
 * a checked box in its key's fieldset or a hidden field, so Apply never drops it, nor the view and
 * sort. Given bases, a "Based on" fieldset of radios named `base` leads the form, and the active
 * base is the first token.
 */
export function renderFilterBar({
  vocabulary,
  filters,
  view,
  sort = "updated",
  href,
  summary,
  base,
}: {
  readonly vocabulary: PropertyList;
  readonly filters: readonly ParsedFilter[];
  readonly view: "list" | "cards";
  /** The listing's order; Apply keeps it, and leaves the default out of the URL as links do. */
  readonly sort?: ListingSort | undefined;
  readonly href: FilterHref;
  /** What this page shows under the filters, already worded; absent without filters. */
  readonly summary: string | undefined;
  /** The bases the listing can narrow to; absent, the bar offers none. */
  readonly base?: BaseFilter | undefined;
}): string {
  const enabled = vocabulary.definitions.filter((each) => each.disabled !== true);
  const bases = base?.offered ?? [];
  const active = base?.offered.find((each) => each.id === base.active);
  if (enabled.length === 0 && bases.length === 0 && filters.length === 0) return "";
  const offered = new Set<string>();
  const fieldsets = enabled
    .map((definition) => {
      const boxes = choices(definition, vocabulary, filters);
      for (const each of boxes) offered.add(filterId(each.filter));
      const items = boxes
        .map(({ filter, label, disabled }, index) => {
          const boxId = `prop-filter-${definition.key}-${index}`;
          const checked = filters.some((each) => filterId(each) === filterId(filter));
          const note = disabled ? ` <span class="prop-note">disabled</span>` : "";
          return `<li><input type="checkbox" id="${boxId}" name="property" value="${escapeHtml(filterParam(filter))}"${checked ? " checked" : ""}><label for="${boxId}">${escapeHtml(label)}${note}</label></li>`;
        })
        .join("");
      const description =
        (definition.description ?? "") === ""
          ? ""
          : `<p class="prop-filter-desc">${escapeHtml(definition.description ?? "")}</p>`;
      return `<fieldset class="prop-filter-key"><legend>${escapeHtml(definition.name)}</legend>${description}<ul class="prop-filter-choices">${items}</ul></fieldset>`;
    })
    .join("");
  const carried = filters
    .filter((each) => !offered.has(filterId(each)))
    .map((each) => `<input type="hidden" name="property" value="${escapeHtml(filterParam(each))}">`)
    .join("");
  const count = filters.length + (active === undefined ? 0 : 1);
  // Clearing everything drops the base as well; removing one property keeps it.
  const clear = base === undefined ? href([]) : base.without([]);
  const baseSet =
    bases.length === 0
      ? ""
      : `<fieldset class="prop-filter-key"><legend>Based on</legend><ul class="prop-filter-choices">${[
          ...bases.map((each) => ({
            value: each.id,
            label: baseName(each),
            checked: each === active,
          })),
          { value: "", label: "All artifacts", checked: active === undefined },
        ]
          .map(
            ({ value, label, checked }, index) =>
              `<li><input type="radio" id="base-filter-${index}" name="base" value="${escapeHtml(value)}"${checked ? " checked" : ""}><label for="base-filter-${index}">${label}</label></li>`,
          )
          .join("")}</ul></fieldset>`;
  const control =
    enabled.length === 0 && bases.length === 0
      ? ""
      : `${button({ tone: "secondary", hook: "prop-filter-button", type: "button", label: `${icons.filter}<span>Filter</span>${count > 0 ? `<span class="prop-count">${count}</span><span class="visually-hidden"> active</span>` : ""}`, attrs: ` popovertarget="prop-filter"` })}
<search class="prop-filter-panel" id="prop-filter" popover aria-labelledby="prop-filter-title">
<form method="get" action="/">
<header class="prop-filter-head"><h2 id="prop-filter-title">${bases.length === 0 ? "Filter by properties" : "Filter artifacts"}</h2><button class="card-close" type="button" popovertarget="prop-filter" popovertargetaction="hide" autofocus>${icons.close}<span class="visually-hidden">Close filters</span></button></header>
<input type="hidden" name="view" value="${view}">${sort === "updated" ? "" : `<input type="hidden" name="sort" value="${sort}">`}${carried}
<div class="prop-filter-keys">${baseSet}${fieldsets}</div>
<footer class="prop-filter-foot">${count > 0 ? linkButton({ tone: "quiet", small: true, href: escapeHtml(clear), label: "Clear all" }) : ""}${button({ small: true, type: "submit", label: "Apply" })}</footer>
</form>
</search>`;
  const tokens =
    count === 0
      ? ""
      : `<div class="prop-active"><ul class="prop-tokens" aria-label="Active filters">${
          active === undefined || base === undefined
            ? ""
            : `<li><a class="prop-token" href="${escapeHtml(base.without(filters))}"><span>Based on:</span> <span class="prop-token-value${active.title === undefined ? " is-id" : ""}">${escapeHtml(active.title ?? active.id)}</span>${icons.close}<span class="visually-hidden">, remove this filter</span></a></li>`
        }${filters
          .map((filter) => {
            const { key, value, mono } = filterLabel(filter, vocabulary);
            return `<li><a class="prop-token" href="${escapeHtml(href(withoutFilter(filters, filter)))}"><span>${escapeHtml(key)}:</span> <span class="prop-token-value${mono ? " is-id" : ""}">${escapeHtml(value)}</span>${icons.close}<span class="visually-hidden">, remove this filter</span></a></li>`;
          })
          .join(
            "",
          )}</ul><a class="prop-clear" href="${escapeHtml(clear)}">Clear filters</a>${summary === undefined ? "" : `<p class="prop-summary">${escapeHtml(summary)}</p>`}</div>`;
  return `<div class="prop-filter">${control}</div>${tokens}`;
}

/** A base the listing can narrow to: its title when the actor may see it, else only its ID. */
export type BaseChoice = { readonly id: ArtifactId; readonly title?: string | undefined };

/** The library's base filter: only instances of one artifact. */
export type BaseFilter = {
  /** Bases the listed rows run on, the active one included. */
  readonly offered: readonly BaseChoice[];
  readonly active: ArtifactId | undefined;
  /** The library's URL for these property filters with no base. */
  readonly without: FilterHref;
};

/** A base's label, as markup: its title, or its ID set in mono. */
function baseName({ id, title }: BaseChoice): string {
  return title === undefined ? `<span class="is-id">${escapeHtml(id)}</span>` : escapeHtml(title);
}

type Choice = {
  readonly filter: ParsedFilter;
  readonly label: string;
  readonly disabled: boolean;
};

/**
 * What a key's fieldset offers: a closed key's enabled options, an open key's values in use, then
 * any active value of this key neither lists, then "Not set", which finds what nobody classified.
 */
function choices(
  definition: PropertyDefinition,
  vocabulary: PropertyList,
  filters: readonly ParsedFilter[],
): Choice[] {
  const { key } = definition;
  const value = (text: string): ParsedFilter => ({ key, match: "value", value: text });
  const listed: Choice[] =
    definition.options !== undefined
      ? definition.options
          .filter(
            (option) =>
              option.disabled !== true ||
              filters.some((each) => filterId(each) === filterId(value(option.id))),
          )
          .map((option) => ({
            filter: value(option.id),
            label: option.name,
            disabled: option.disabled === true,
          }))
      : (vocabulary.valuesInUse[key] ?? []).map((text) => ({
          filter: value(text),
          label: text,
          disabled: false,
        }));
  const ids = new Set(listed.map((each) => filterId(each.filter)));
  const extra = filters
    .filter(
      (each): each is Extract<ParsedFilter, { match: "value" }> =>
        each.key === key && each.match === "value" && !ids.has(filterId(each)),
    )
    .map((each) => ({ filter: each, label: valueName(definition, each.value), disabled: false }));
  return [
    ...listed,
    ...extra,
    { filter: { key, match: "missing" }, label: "Not set", disabled: false },
  ];
}

/** What the artifact view's Properties card shows, read with the viewer's grant. */
export type PropertiesCard = {
  readonly vocabulary: PropertyList;
  readonly values: ArtifactProperties;
  /** Whether the viewer holds `properties.write` here. */
  readonly canWrite: boolean;
  /** Whether the viewer holds `grants.manage` here, which a key set by owners also needs. */
  readonly canManage: boolean;
};

/** Whether the viewer is offered controls for this key; the host still decides each write. */
export function editable(card: PropertiesCard, definition: PropertyDefinition): boolean {
  return card.canWrite && (definition.setBy !== "grants.manage" || card.canManage);
}

/** The keys the card lists: those holding values, and those the viewer may fill, in host order. */
function listedKeys(card: PropertiesCard): PropertyDefinition[] {
  const known = new Set(card.vocabulary.definitions.map((each) => each.key));
  const held = (key: string) => (card.values[key]?.length ?? 0) > 0;
  return [
    ...card.vocabulary.definitions.filter(
      (each) => held(each.key) || (each.disabled !== true && editable(card, each)),
    ),
    // A value under a key the host no longer lists: readable, never offered.
    ...Object.keys(card.values)
      .filter((key) => !known.has(key) && held(key))
      .map((key): PropertyDefinition => ({
        key,
        name: key,
        description: "",
        cardinality: "many",
        setBy: "properties.write",
        disabled: true,
      })),
  ];
}

/** Whether the bar offers the card: something to read, or something the viewer may set. */
export function showsCard(card: PropertiesCard | undefined): card is PropertiesCard {
  return card !== undefined && (card.canWrite || listedKeys(card).length > 0);
}

/**
 * The Properties card: one section per key, its values, and for a key the viewer may change, a
 * form that adds a value and a Remove on each. The page is complete without script: the values
 * read, and the controls stay disabled until the shell's script binds them, as the listing
 * filter's field does. The script reads the card's data from the JSON beside it.
 */
export function renderPropertiesCard(card: PropertiesCard): string {
  const keys = listedKeys(card);
  const body =
    card.vocabulary.definitions.length === 0 && keys.length === 0
      ? `<div class="card-body"><p class="prop-empty">No properties are defined on this host yet. A host admin defines them with <code>bunx bricole call define_property</code> or the <code>define_property</code> tool over MCP.</p></div>`
      : keys.length === 0
        ? `<div class="card-body"><p class="prop-empty">This artifact has no properties yet.</p></div>`
        : `<div class="card-body">${keys.map((each) => keySection(card, each)).join("")}</div>`;
  const data = {
    definitions: keys,
    values: card.values,
    inUse: card.vocabulary.valuesInUse,
    // Every key the viewer may change, a disabled one too, whose values stay removable; whether
    // it takes new values is the form's presence.
    editable: keys.filter((each) => editable(card, each)).map((each) => each.key),
  };
  return `<section class="card properties" id="properties" popover aria-labelledby="properties-title" data-properties>
${cardHead()}
${body}
<p class="visually-hidden" role="status" data-properties-status></p>
<script type="application/json" data-properties-data>${JSON.stringify(data).replace(/</g, "\\u003c")}</script>
</section>`;
}

function cardHead(): string {
  return `<header class="card-head"><h2 id="properties-title">Properties</h2><button class="card-close" type="button" popovertarget="properties" popovertargetaction="hide" autofocus>${icons.close}<span class="visually-hidden">Close properties</span></button></header>`;
}

function keySection(card: PropertiesCard, definition: PropertyDefinition): string {
  const { key } = definition;
  const values = card.values[key] ?? [];
  const disabled = definition.disabled === true;
  // A disabled key still lets a curator remove what it holds.
  const removable = editable(card, definition);
  const canAdd = removable && !disabled;
  const chips =
    values.length === 0
      ? `<p class="prop-none">None yet</p>`
      : `<ul class="prop-values">${values
          .map((value) => valueItem(definition, value, removable))
          .join("")}</ul>`;
  const description =
    (definition.description ?? "") === ""
      ? ""
      : `<p class="prop-desc">${escapeHtml(definition.description ?? "")}</p>`;
  const note = disabled ? `<p class="prop-desc">Takes no new values.</p>` : "";
  return `<section class="prop-key" data-key="${escapeHtml(key)}" aria-labelledby="prop-key-${escapeHtml(key)}">
<h3 class="card-section" id="prop-key-${escapeHtml(key)}">${escapeHtml(definition.name)}</h3>${description}${note}
<div class="prop-held">${chips}</div>${canAdd ? addForm(card, definition) : ""}
<p class="prop-error" id="prop-error-${escapeHtml(key)}" hidden></p>
</section>`;
}

function valueItem(definition: PropertyDefinition, value: string, removable: boolean): string {
  const name = valueName(definition, value);
  const mono = unnamed(definition, value) ? " is-id" : "";
  const remove = removable
    ? `<button class="prop-remove" type="button" data-remove="${escapeHtml(value)}" disabled>${icons.close}<span class="visually-hidden">Remove ${escapeHtml(name)} from ${escapeHtml(definition.name)}</span></button>`
    : "";
  return `<li class="prop-value${mono}" data-value="${escapeHtml(value)}"><span class="prop-value-text">${escapeHtml(name)}</span>${remove}</li>`;
}

/**
 * A closed key adds with a select of the enabled options it doesn't hold; an open key with text
 * and the values in use as suggestions. A key holding one value replaces it, so its button says
 * Set. It is a form with a submit button, so Enter submits natively and never mid-composition.
 */
function addForm(card: PropertiesCard, definition: PropertyDefinition): string {
  const { key } = definition;
  const held = card.values[key] ?? [];
  const inputId = `prop-input-${key}`;
  const errorId = `prop-error-${key}`;
  const verb = definition.cardinality === "one" ? (held.length > 0 ? "Change" : "Set") : "Add";
  const label = `${verb} ${definition.name}`;
  let control: string;
  if (definition.options !== undefined) {
    const options = (propertyChoices(definition, held) ?? [])
      .map(
        (option) => `<option value="${escapeHtml(option.id)}">${escapeHtml(option.name)}</option>`,
      )
      .join("");
    // Rendered even when every option is held, so a removal can offer one again.
    const prompt = options === "" ? "Every option is set" : "Choose…";
    control = `${select(`<option value="">${prompt}</option>${options}`, { hook: "prop-control", attrs: ` id="${inputId}" name="value" aria-describedby="${errorId}" disabled` })}`;
  } else {
    const listId = `prop-suggest-${key}`;
    const suggestions = propertySuggestions(card.vocabulary.valuesInUse[key] ?? [], held)
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join("");
    control = `${input({ hook: "prop-control", attrs: ` id="${inputId}" name="value" type="text" list="${listId}" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" aria-describedby="${errorId}" disabled` })}<datalist id="${listId}">${suggestions}</datalist>`;
  }
  return `<form class="prop-add" data-add="${escapeHtml(key)}"><label class="visually-hidden" for="${inputId}">${escapeHtml(label)}</label>${control}${button({ tone: "secondary", small: true, type: "submit", label: verb, attrs: " disabled" })}</form>`;
}

export { propertiesCss };
