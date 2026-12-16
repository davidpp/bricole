import { deleteConfirmationField } from "./delete-confirmation";
import { panelActions, panelBody, panelCss, panelFoot } from "./ui/panel";
import css from "./home.css" with { type: "text" };
import { renderListingFilter } from "./ui/field";
import { renderPageHead } from "./ui/page-head";
import { avatar, personCell } from "./ui/avatar";
import { chip, revision } from "./ui/chip";
import { crayonUnderline, empty as uiEmpty } from "./ui/empty";
import { listCard, listHead, listRow, rowLink } from "./ui/list-card";
import { segmented } from "./ui/segmented";
import { icons } from "./ui/icons";
import { escapeHtml } from "./ui/html";
import { button, linkButton } from "./ui/button";
import type { ShellAssets } from "./assets";
import type {
  ArtifactId,
  ArtifactList,
  ListedArtifact,
  ListingSort,
  ParsedFilter,
  PropertyList,
  Relation,
  Role,
} from "@bricole/protocol";
import { initialOf, menuLink, renderBarMenu, renderDocument } from "./layout";
import {
  describeFilters,
  filterParam,
  propertiesCss,
  renderChips,
  renderFilterBar,
  type BaseChoice,
} from "./properties";

/** One section of the home: a page of one relation's listing, and where that page started. */
export type HomeSection = {
  readonly list: ArtifactList;
  /** The cursor this page was read from; absent on the first page. */
  readonly cursor?: string | undefined;
};

export type HomePage = {
  readonly actorLabel: string;
  readonly admin?: boolean | undefined;
  readonly csrf?: string | undefined;
  readonly deleted?: boolean;
  readonly compact?: boolean;
  readonly assets?: ShellAssets | undefined;
  /** Absent when the actor cannot create and owns nothing, so the section could never fill. */
  readonly owned?: HomeSection | undefined;
  readonly shared: HomeSection;
  /** This host's MCP address, shown to a creator with nothing yet; absent, the empty state names the path. */
  readonly mcpUrl?: string | undefined;
  /** The host's property keys; absent or empty, the page offers no property filter. */
  readonly vocabulary?: PropertyList | undefined;
  /** The `property` filters the sections were listed with. */
  readonly filters?: readonly ParsedFilter[] | undefined;
  /** The order both sections were listed in; absent, last updated first. */
  readonly sort?: ListingSort | undefined;
  /** The `base` the sections were listed with: only instances of that artifact. */
  readonly base?: ArtifactId | undefined;
  /** The active base's title, present only while the actor holds a role on the base. */
  readonly baseTitle?: string | undefined;
};

/** The `sort` query parameter as the home reads it: anything but `created` is the default. */
export function homeSort(value: string | undefined): ListingSort {
  return value === "created" ? "created" : "updated";
}

const sortNames: Record<ListingSort, string> = { updated: "Last updated", created: "Created" };

const noVocabulary: PropertyList = { definitions: [], valuesInUse: {} };

/** The query parameter that carries each section's cursor, so the two page independently. */
export const cursorParam: Record<Relation, string> = { owned: "owned", shared: "shared" };

const headings: Record<Relation, { readonly id: string; readonly text: string }> = {
  owned: { id: "yours", text: "Yours" },
  shared: { id: "shared", text: "Shared with you" },
};

const empty: Record<Relation, string> = {
  owned: "You don’t own any artifacts yet.",
  shared: "Nothing has been shared with you yet.",
};

const filteredEmpty: Record<Relation, string> = {
  owned: "None of yours match these filters.",
  shared: "Nothing shared with you matches these filters.",
};

const roleNames: Record<Role, string> = {
  owner: "Owner",
  editor: "Editor",
  contributor: "Contributor",
  viewer: "Viewer",
};

/** `/`: the artifacts the signed-in actor can open, its own first. */
export function renderHomePage(page: HomePage): string {
  const cursors = { owned: page.owned?.cursor, shared: page.shared.cursor };
  const compact = page.compact === true;
  const sort = page.sort ?? "updated";
  const filters = page.filters ?? [];
  const vocabulary = page.vocabulary ?? noVocabulary;
  const base = page.base;
  const filtered = filters.length > 0 || base !== undefined;
  const shown = (page.owned?.list.artifacts.length ?? 0) + page.shared.list.artifacts.length;
  const populated = shown > 0;
  const paged = cursors.owned !== undefined || cursors.shared !== undefined;
  const assets = populated ? page.assets : undefined;
  // A filter or sort change starts both sections from the top, so its links carry no cursor.
  const top = { owned: undefined, shared: undefined };
  const href = (next: readonly ParsedFilter[]) => listingUrl(top, compact, next, sort, base);
  const without = (next: readonly ParsedFilter[]) => listingUrl(top, compact, next, sort);
  const context: Listing = { cursors, compact, filters, vocabulary, href, sort, base, filtered };
  const bases = basesOf(page, base);
  const sorts = segmented(
    (["updated", "created"] as const)
      .map(
        (each) =>
          `<a href="${escapeHtml(listingUrl(top, compact, filters, each, base))}"${each === sort ? ' aria-current="true"' : ""}>${sortNames[each]}</a>`,
      )
      .join(""),
    { hook: "sort-switch", attrs: ` aria-label="Sort artifacts"` },
  );
  const views = segmented(
    `${[false, true]
      .map(
        (asList) =>
          `<a href="${escapeHtml(listingUrl(cursors, asList, filters, sort, base))}"${asList === compact ? ' aria-current="true"' : ""}>${asList ? icons.list : icons.cards}<span>${asList ? "List" : "Cards"}</span></a>`,
      )
      .join("")}`,
    { hook: "view-switch", attrs: ` aria-label="Artifact layout"` },
  );
  const actions = populated || filtered ? `${sorts}${views}` : "";
  const sections =
    populated || paged
      ? [
          page.owned === undefined ? "" : section("owned", page.owned, context, page.actorLabel, 0),
          section(
            "shared",
            page.shared,
            context,
            page.actorLabel,
            page.owned?.list.artifacts.length ?? 0,
          ),
        ].join("\n")
      : filtered
        ? noMatch(without([]))
        : emptyLibrary(page.owned !== undefined, page.mcpUrl);
  const deleted = page.deleted ? '<p class="home-status" role="status">Artifact deleted.</p>' : "";
  const more = page.owned?.list.nextCursor != null || page.shared.list.nextCursor !== null;
  const summary = filtered ? matchSummary(shown, more) : undefined;
  const bar = renderFilterBar({
    vocabulary,
    filters,
    view: compact ? "list" : "cards",
    sort,
    href,
    summary,
    base: bases.length === 0 ? undefined : { offered: bases, active: base, without },
  });
  const field = assets ? renderListingFilter("Filter artifacts on this page") : "";
  const toolbar =
    field !== "" || bar !== ""
      ? `<div class="home-toolbar">${field}${bar}</div>${
          field === ""
            ? ""
            : `\n<p class="filter-empty" data-filter-empty hidden>No artifacts on this page match. Try fewer letters, or <a href="/search">search all your artifacts</a>.</p>`
        }`
      : "";
  // A status region present at load is not announced, so the title carries what the filter found,
  // led by a deletion the reader was just sent back from.
  const activeBase = bases.find((each) => each.id === base);
  const described = [
    activeBase === undefined ? "" : `Based on: ${activeBase.title ?? activeBase.id}`,
    describeFilters(filters, vocabulary),
  ]
    .filter((each) => each !== "")
    .join(", ");
  const listed = filtered ? `Artifacts, ${described}: ${summary}` : "Artifacts";
  const title = page.deleted ? `Artifact deleted. ${listed}` : listed;
  return renderDocument({
    title,
    components: page.csrf ? [panelCss] : [],
    css: [css, propertiesCss],
    actorLabel: page.actorLabel,
    admin: page.admin,
    assets,
    homeLink: false,
    nav: "artifacts",
    layout: "wide",
    main: `${renderPageHead({ title: "Artifacts", actions })}${deleted}\n${toolbar}\n${sections}${page.csrf ? deleteDialog(page.csrf) : ""}`,
  });
}

function deleteDialog(csrf: string): string {
  const message =
    "Everyone will lose access. Shared links will stop working, and the artifact will leave every member’s library. Bricole keeps the stored data. You cannot undo this in Bricole.";
  return `<dialog id="delete-dialog" aria-labelledby="delete-title" aria-describedby="delete-description">
<form method="post">
<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
${panelBody(`<h2 id="delete-title"><span class="visually-hidden">Delete artifact: </span><bdi></bdi></h2><p id="delete-description">${message}</p>${deleteConfirmationField()}`)}
${panelFoot(panelActions(button({ tone: "secondary", type: "button", label: "Cancel", attrs: " data-cancel autofocus" }) + button({ tone: "danger", type: "submit", label: "Delete artifact", attrs: " disabled" })))}
</form></dialog>`;
}

/**
 * The bases the page's rows run on, in the order they first appear, each titled when its own row is
 * on the page, then the active base if no row named it. Under a base filter the base itself is not
 * an instance, so its title comes from `baseTitle`; without it, the actor holds no role on the base
 * and the ID stands in.
 */
function basesOf(page: HomePage, active: ArtifactId | undefined): BaseChoice[] {
  const rows = [...(page.owned?.list.artifacts ?? []), ...page.shared.list.artifacts];
  const titles = new Map(rows.map((each) => [each.id, each.title]));
  if (active !== undefined && page.baseTitle !== undefined && !titles.has(active))
    titles.set(active, page.baseTitle);
  const ids = new Set(
    rows.flatMap((each) => (each.base === undefined ? [] : [each.base.artifact])),
  );
  if (active !== undefined) ids.add(active);
  return [...ids].map((id) => ({ id, title: titles.get(id) }));
}

/** What the page shows under its filters; the listing has no totals, so this page's rows. */
function matchSummary(shown: number, more: boolean): string {
  if (more) return `${shown} shown, more on the next page`;
  return shown === 1 ? "1 artifact matches" : `${shown} artifacts match`;
}

/** Filters that match nothing in either section: say so, and offer the way back. */
function noMatch(clear: string): string {
  return `${uiEmpty(
    `<h2 id="empty-title">No artifacts match these filters</h2>
<p>Remove a filter above, or <a href="${escapeHtml(clear)}">clear them all</a> to see every artifact you can open.</p>`,
    { tag: "section", attrs: ` aria-labelledby="empty-title"` },
  )}`;
}

/** The whole library is empty: say what will appear here and how it gets here. */
function emptyLibrary(canCreate: boolean, mcpUrl: string | undefined): string {
  const underline = `${crayonUnderline(` src="/assets/crayon/underline-yellow.png" alt="" width="960" height="83" decoding="async"`)}`;
  return canCreate
    ? `${uiEmpty(
        `<h2 id="empty-title">No artifacts yet${underline}</h2>
<p>Artifacts you or your agents publish show up here, with everything people share with you. Connect an agent to this host’s MCP server, then ask it to publish one.</p>
<pre class="empty-command"><code>claude mcp add --transport http bricole ${escapeHtml(mcpUrl ?? "https://<this host>/mcp")}</code></pre>`,
        { tag: "section", attrs: ` aria-labelledby="empty-title"` },
      )}`
    : `${uiEmpty(
        `<h2 id="empty-title">${escapeHtml(empty.shared)}${underline}</h2>
<p>When someone shares an artifact with you, it shows up here, and you can open it from this page.</p>`,
        { tag: "section", attrs: ` aria-labelledby="empty-title"` },
      )}`;
}

type Cursors = Readonly<Record<Relation, string | undefined>>;

/** What every section, row and card on the page needs to link back into the library. */
type Listing = {
  readonly cursors: Cursors;
  readonly compact: boolean;
  readonly filters: readonly ParsedFilter[];
  readonly vocabulary: PropertyList;
  readonly href: (filters: readonly ParsedFilter[]) => string;
  readonly sort: ListingSort;
  readonly base: ArtifactId | undefined;
  /** Whether a property or base filter narrows the sections. */
  readonly filtered: boolean;
};

// Columns per section: yours needs no owner or role, since both are you. The last one is the date
// the section is ordered by.
const columns: Record<Relation, readonly string[]> = {
  owned: ["Artifact", "Owner", "Your access", "Revision"],
  shared: ["Artifact", "Owner", "Your access", "Revision"],
};

/** What the date column says for each order: when the head was published, or when the actor joined. */
const dateLabels: Record<ListingSort, Record<Relation, string>> = {
  updated: { owned: "Updated", shared: "Updated" },
  created: { owned: "Yours since", shared: "Shared" },
};

function section(
  relation: Relation,
  { list, cursor }: HomeSection,
  listing: Listing,
  actorLabel: string,
  /** How many cards come before this section on the page, so only the first row loads eagerly. */
  before: number,
): string {
  const { compact } = listing;
  const { id, text } = headings[relation];
  const rows = list.artifacts
    .map((artifact, index) =>
      compact
        ? row(relation, artifact, actorLabel, chipsOf(relation, artifact, listing), listing.sort)
        : card(
            relation,
            artifact,
            listing.sort,
            before + index < eagerCards,
            chipsOf(relation, artifact, listing, cardChips),
          ),
    )
    .join("\n");
  // Keep action labels outside the rows: the library filter reads each row's text.
  const menus = compact
    ? ""
    : list.artifacts
        .filter((artifact) => artifact.role === "owner")
        .map((artifact) =>
          renderBarMenu(actionsId(artifact), `Actions for ${artifact.title}`, [
            menuLink(
              `/a/${artifact.id}/delete`,
              icons.trash,
              "Delete…",
              ` data-delete-title="${escapeHtml(artifact.title)}"`,
            ),
          ]),
        )
        .join("");
  // The header row is visual only: each cell names itself to a screen reader.
  const head = compact
    ? `${listHead(`${[...columns[relation], dateLabels[listing.sort][relation]].map((name) => `<span>${name}</span>`).join("")}<span></span>`, { attrs: ` aria-hidden="true"` })}\n`
    : "";
  const body =
    rows !== ""
      ? compact
        ? listCard(`\n${head}<ul class="artifacts">\n${rows}\n</ul>`, {
            hook: `listing-${relation}`,
          })
        : `<ul class="artifacts cards">\n${rows}\n</ul>`
      : `<p class="section-empty">${cursor !== undefined ? "No more artifacts." : escapeHtml((listing.filtered ? filteredEmpty : empty)[relation])}</p>`;
  return `<section class="listing" id="${id}" aria-labelledby="${id}-title">
<h2 id="${id}-title">${escapeHtml(text)}</h2>
${body}${menus}${pager(relation, list.nextCursor, cursor, listing)}
</section>`;
}

// The popover's ID names the section too: one artifact can't be in both, but the IDs stay unique
// on the page whatever the listing answers.
function chipsOf(
  relation: Relation,
  artifact: ListedArtifact,
  listing: Listing,
  visible?: number,
): string {
  return renderChips({
    id: `props-${relation}-${artifact.id}`,
    properties: artifact.properties,
    vocabulary: listing.vocabulary,
    filters: listing.filters,
    href: listing.href,
    ...(visible === undefined ? {} : { visible }),
  });
}

/** A card's tags share one line with its date, so one value shows before the `+n`. */
const cardChips = 1;

/** Who owns a shared artifact: the first owner's disc, then every owner's name. */
function ownersCell(artifact: ListedArtifact): string {
  const names = artifact.owners.map((owner) => owner.label).join(", ");
  const first = artifact.owners[0]?.label ?? "?";
  return `${personCell(`${avatar(escapeHtml(initialOf(first)), { attrs: ` aria-hidden="true"` })}<span><span class="visually-hidden">Owned by </span>${escapeHtml(names)}</span>`)}`;
}

function revisionOf(artifact: ListedArtifact): string {
  return `${revision(`<span class="visually-hidden">Revision </span><span aria-hidden="true">r</span>${artifact.revision}`)}`;
}

// The date the section is ordered by. `since` is when the actor joined, which is creation only for
// an owner who never held another role.
function dateOf(relation: Relation, artifact: ListedArtifact, sort: ListingSort): string {
  const iso = sort === "updated" ? artifact.updated : artifact.since;
  return `<time class="since" datetime="${escapeHtml(iso)}"><span class="visually-hidden">${dateLabels[sort][relation]} </span>${escapeHtml(day(iso))}</time>`;
}

function link(artifact: ListedArtifact): string {
  return `${rowLink(escapeHtml(artifact.title), `/a/${escapeHtml(artifact.id)}`)}`;
}

function access(artifact: ListedArtifact): string {
  return `${chip(`<span class="visually-hidden">Your access: </span>${escapeHtml(roleNames[artifact.role])}`)}`;
}

/** A list row: the columns the section's header names, two lines on a phone. */
function row(
  relation: Relation,
  artifact: ListedArtifact,
  actorLabel: string,
  chips: string,
  sort: ListingSort,
): string {
  const who =
    relation === "owned"
      ? `${personCell(`${avatar(escapeHtml(initialOf(actorLabel)), { attrs: ` aria-hidden="true"` })}<span>You</span>`)}`
      : ownersCell(artifact);
  // The title and its properties share the first column; the row link still spans the row.
  const cells = [
    chips === "" ? link(artifact) : `<div class="row-main">${link(artifact)}${chips}</div>`,
    who,
    access(artifact),
    revisionOf(artifact),
    dateOf(relation, artifact, sort),
  ];
  return `${listRow(`${cells.join("")}${icons.chevron}`)}`;
}

function actionsId(artifact: ListedArtifact): string {
  return `actions-${artifact.id}`;
}

function cardActions(artifact: ListedArtifact): string {
  if (artifact.role !== "owner") return "";
  const label = escapeHtml(`Actions for ${artifact.title}`);
  const fallbackLabel = escapeHtml(`Delete ${artifact.title}…`);
  const trigger = button({
    tone: "quiet",
    small: true,
    hook: "card-actions",
    type: "button",
    label: icons.more,
    attrs: ` popovertarget="${escapeHtml(actionsId(artifact))}" aria-label="${label}" title="${label}"`,
  });
  const fallback = linkButton({
    tone: "quiet",
    small: true,
    hook: "card-actions",
    href: `/a/${escapeHtml(artifact.id)}/delete`,
    label: icons.trash,
    attrs: ` aria-label="${fallbackLabel}" title="${fallbackLabel}"`,
  });
  return trigger + fallback;
}

// A wide grid's first row: a preview there is likely the page's largest paint, so it loads eagerly.
const eagerCards = 5;

const dot = '<span class="card-dot" aria-hidden="true">·</span>';

/**
 * A card leads with the artifact's preview when it has one, then its title, then one line of when
 * it changed and how it is tagged: in "Yours" the date and revision, in "Shared with you" the owner,
 * your role in plain text, so it never reads as a tag, and the date. The owner's actions come last,
 * so focus reaches them after the title and tags; CSS floats them over the preview's corner.
 */
function card(
  relation: Relation,
  artifact: ListedArtifact,
  sort: ListingSort,
  eager: boolean,
  chips: string,
): string {
  const date = dateOf(relation, artifact, sort);
  const facts =
    relation === "owned"
      ? `${date}${dot}${revisionOf(artifact)}`
      : `<span class="visually-hidden">Your access: </span>${escapeHtml(roleNames[artifact.role])}${dot}${date}`;
  const owner = relation === "owned" ? "" : ownersCell(artifact);
  const actions = cardActions(artifact);
  return `<li class="artifact-card">${preview(artifact.preview, eager)}<div class="card-body">${link(artifact)}<div class="card-meta">${owner}<div class="card-line"><span class="card-facts">${facts}</span>${chips}</div></div></div>${actions === "" ? "" : `<div class="card-menu">${actions}</div>`}</li>`;
}

// The title names the artifact, so the image is decorative; the card's link already covers it.
function preview(src: string | undefined, eager: boolean): string {
  if (src === undefined || src === "") return "";
  return `<div class="card-preview"><img src="${escapeHtml(src)}" alt="" width="320" height="200"${eager ? "" : ' loading="lazy"'} decoding="async"></div>`;
}

const covers = ["snail", "submarine", "seesaw", "rocket"] as const;

/** The old illustrated cover for an artifact; only the search page still shows one. */
export function coverImage(id: string): string {
  return covers[id.charCodeAt(id.length - 1) % covers.length]!;
}
const dayFormat = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** A listing date, such as "Nov 20, 2026", in UTC so every reader of the page sees the same day. */
export function day(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dayFormat.format(date);
}

/** Links to this section's next page and back to its first, keeping the other section's page. */
function pager(
  relation: Relation,
  nextCursor: string | null,
  cursor: string | undefined,
  { cursors, compact, filters, sort, base }: Listing,
): string {
  const pageHref = (value: string | undefined) =>
    escapeHtml(
      `${listingUrl({ ...cursors, [relation]: value }, compact, filters, sort, base)}#${headings[relation].id}`,
    );
  const links = [
    cursor === undefined
      ? ""
      : linkButton({
          tone: "secondary",
          small: true,
          href: pageHref(undefined),
          label: "First page",
        }),
    nextCursor === null
      ? ""
      : linkButton({
          tone: "secondary",
          small: true,
          href: pageHref(nextCursor),
          label: "Next page",
        }),
  ].filter((each) => each !== "");
  if (links.length === 0) return "";
  const label = `${headings[relation].text}, pages`;
  return `\n<nav class="pager" aria-label="${escapeHtml(label)}">${links.join("")}</nav>`;
}

/**
 * The library's URL, unescaped: each section's cursor, the view, the sort when it is not the
 * default, the base when one narrows the listing, then each `property` filter.
 */
export function listingUrl(
  cursors: Cursors,
  compact: boolean,
  filters: readonly ParsedFilter[] = [],
  sort: ListingSort = "updated",
  base?: ArtifactId | undefined,
): string {
  const params = new URLSearchParams();
  for (const each of ["owned", "shared"] as const) {
    const value = cursors[each];
    if (value !== undefined) params.set(cursorParam[each], value);
  }
  params.set("view", compact ? "list" : "cards");
  if (sort !== "updated") params.set("sort", sort);
  if (base !== undefined) params.set("base", base);
  for (const filter of filters) params.append("property", filterParam(filter));
  return `/?${params.toString()}`;
}
