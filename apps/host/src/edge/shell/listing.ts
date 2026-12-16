import scopeCss from "./listing-scope.css" with { type: "text" };
import askCss from "./listing-ask.css" with { type: "text" };
import grantsCss from "./listing-grants.css" with { type: "text" };
import { panel, panelBody, panelHint } from "./ui/panel";
import { icons } from "./ui/icons";
import { escapeHtml } from "./ui/html";
import { button } from "./ui/button";
import { parsePropertyFilter, sameListingScope, type ArtifactId } from "@bricole/protocol";
import type { ListingAccess, ListingGrantOf } from "../../object/directory/listing-grants";
import { listingAllowPath, listingRevokePath } from "../routes/listing-grants";
import { day } from "./home";

// Whether a page may list the viewer's artifacts is the viewer's call, or an admin's for everyone,
// never the page's. So the asking and the answer live in host chrome, outside the frame,
// where the page cannot draw over them or press them: a quiet band under the bar that asks, Stop
// allowing in the bar's More menu, and a section in Settings that lists every page allowed. Each
// is a plain form posting to the host's listing-grant routes with the session's CSRF token; the
// route answers 303, so the frame reloads and the page's next list() simply works.
//
// Every filter is the page publisher's text, shown in the host's own consent copy, so each one is
// escaped and set off as a chip, never run into the sentence where it could read as Bricole's words.

/** What the artifact page knows about this page's listing, for this viewer. */
export type ListingBar = {
  readonly artifact: ArtifactId;
  readonly access: ListingAccess;
  readonly csrf: string;
};

/** The viewer's own grant and the host-wide one, each null when there is none. */
function grantsOf(access: ListingAccess): {
  readonly own: { readonly scope: readonly string[] } | null;
  readonly everyone: { readonly scope: readonly string[] } | null;
} {
  const { granted } = access;
  return {
    own: granted !== null && !granted.hostWide ? granted : null,
    everyone: access.hostWide ?? (granted?.hostWide === true ? granted : null),
  };
}

/**
 * The page asks when its head declares a listing and the viewer's effective grant (their own, else
 * the host-wide one) is missing or holds another scope, as after a republish that asks for any
 * other: the old grant lists nothing until someone allows the new scope.
 */
export function asksToList(access: ListingAccess): boolean {
  if (access.declared === null) return false;
  const { own, everyone } = grantsOf(access);
  const effective = own ?? everyone;
  return effective === null || !sameListingScope(access.declared, effective.scope);
}

/**
 * The band under the bar that asks, or nothing. It posts the scope exactly as it shows it, as the
 * directory gave it in canonical form, and the host stores the grant only while the head still declares that scope: a
 * publish between this render and the click sends the viewer back to a band that names the new one.
 */
export function renderListingAsk({ artifact, access, csrf }: ListingBar): string {
  const scope = access.declared;
  if (scope === null || !asksToList(access)) return "";
  const { own, everyone } = grantsOf(access);
  const again = (own ?? everyone) !== null;
  const asks = again ? "now asks" : "asks";
  const what =
    scope.length === 0
      ? `This page ${asks} to list <strong>all</strong> the artifacts you can open, yours and those shared with you.`
      : `This page ${asks} to list the artifacts you can open ${describeScope(scope)}.`;
  const note = again
    ? "It lists nothing until you allow it again."
    : "It would see their titles and preview images, not what’s inside them.";
  const forEveryone = access.canGrantEveryone
    ? button({
        tone: "secondary",
        small: true,
        type: "submit",
        name: "everyone",
        value: "1",
        label: "Allow for everyone",
      })
    : "";
  return `<form class="listing-ask" method="post" action="${listingAllowPath}" aria-labelledby="listing-ask-text">
${hidden("csrf", csrf)}${hidden("artifact", artifact)}${hidden("scope", JSON.stringify(scope))}
${icons.list}<div class="listing-ask-words"><p id="listing-ask-text">${what}</p><p class="listing-ask-note">${note}</p></div>
<div class="listing-ask-actions">${button({ small: true, type: "submit", label: "Allow" })}${forEveryone}</div>
</form>`;
}

/**
 * The More menu's rows about this page's listing. The viewer stops their own grant; an admin also
 * stops the host-wide one, and may allow for everyone what they allowed for themselves. A host-wide
 * grant is named only while it answers, that is while its scope is what the page asks for now: a
 * stale one lists nothing, so it is never offered as what remains. Without the Popover API More
 * cannot open, and Settings, which the bar's face links to there, lists the same grants.
 */
export function listingMenuItems({ artifact, access, csrf }: ListingBar): string[] {
  const { own, everyone } = grantsOf(access);
  const declared = access.declared;
  const answers = (grant: { readonly scope: readonly string[] } | null) =>
    grant !== null && declared !== null && sameListingScope(declared, grant.scope);
  const form = (path: string, fields: string, label: string, icon: string) =>
    `<form class="menu-form" method="post" action="${path}">${hidden("csrf", csrf)}${hidden("artifact", artifact)}${fields}<button class="menu-item is-wrapping" type="submit">${icon}<span>${label}</span></button></form>`;
  const items: string[] = [];
  if (own !== null)
    items.push(
      form(listingRevokePath, "", "Stop allowing this page to list your artifacts", icons.close),
    );
  if (answers(everyone) && everyone !== null && (own !== null || !access.canGrantEveryone)) {
    const what =
      everyone.scope.length === 0
        ? "all the artifacts you can open"
        : `the artifacts you can open ${describeScope(everyone.scope)}`;
    const lead = own === null ? "An admin allows" : "An admin also allows";
    items.push(
      `<p class="menu-note">${icons.list}<span>${lead} this page for everyone, to list ${what}.</span></p>`,
    );
  }
  if (access.canGrantEveryone) {
    if (everyone !== null)
      items.push(
        form(
          listingRevokePath,
          hidden("everyone", "1"),
          "Stop allowing this page to list artifacts for everyone",
          icons.close,
        ),
      );
    // The band offers it while the page asks; once the admin allowed it for themselves, here.
    if (declared !== null && answers(own) && !answers(everyone))
      items.push(
        form(
          listingAllowPath,
          hidden("scope", JSON.stringify(declared)) + hidden("everyone", "1"),
          "Allow this page for everyone",
          icons.people,
        ),
      );
  }
  return items;
}

/**
 * A scope as words: "tagged" then a chip per key, its values joined by "or" (a filter ORs the
 * values of one key) and the keys by "and", then "and not tagged" for the keys that must be
 * missing. Only for a scope that has filters; the empty one is said in stronger words above.
 */
export function describeScope(scope: readonly string[]): string {
  const values = new Map<string, string[]>();
  const any: string[] = [];
  const missing: string[] = [];
  for (const text of scope) {
    const filter = parsePropertyFilter(text);
    if (filter === undefined) continue;
    if (filter.match === "missing") missing.push(filter.key);
    else if (filter.match === "has") any.push(filter.key);
    else values.set(filter.key, [...(values.get(filter.key) ?? []), filter.value]);
  }
  const tagged = [
    ...[...values].map(([key, each]) => each.map((value) => chip(`${key}: ${value}`)).join(" or ")),
    ...any.map((key) => `${chip(key)} <span class="scope-any">with any value</span>`),
  ];
  const parts = [
    tagged.length === 0 ? "" : `tagged ${joinAnd(tagged)}`,
    missing.length === 0 ? "" : `not tagged ${joinAnd(missing.map(chip))}`,
  ].filter((part) => part !== "");
  return parts.join(" and ");
}

function chip(text: string): string {
  return `<span class="scope-tag">${escapeHtml(text)}</span>`;
}

function joinAnd(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** A scope in Settings: plain for all, the scope's words otherwise. */
function scopeLine(scope: readonly string[]): string {
  return scope.length === 0
    ? `Lists <strong>all</strong> the artifacts you can open`
    : `Lists the artifacts you can open ${describeScope(scope)}`;
}

/**
 * Settings' "Pages that can list your artifacts": one row per page, its title, what it may list and
 * a Revoke. A host-wide row says an admin allowed it; only an admin has its Revoke. The route answers
 * a Revoke with the page itself, whose bar then shows what holds.
 */
export function renderListingGrants({
  grants,
  csrf,
  admin,
}: {
  /** Undefined when the read failed: the section says so and the rest of Settings still works. */
  readonly grants: readonly ListingGrantOf[] | undefined;
  readonly csrf: string;
  readonly admin: boolean;
}): string {
  const head = `${panelBody(
    `<h2 id="listing-grants-title">Pages that can list your artifacts</h2>
${panelHint("A page asks in the bar above it before it can see the titles of the artifacts you can open. Revoking one stops it at once.")}`,
    { hook: "listing-grants-head" },
  )}`;
  const body =
    grants === undefined
      ? `<p class="listing-grants-empty">These pages couldn’t be read just now. Reload Settings to try again.</p>`
      : grants.length === 0
        ? `<p class="listing-grants-empty">No page can list your artifacts. When a page asks, Allow in the bar above it, and it appears here.</p>`
        : `<ul class="listing-grants">${grants.map((grant) => grantRow(grant, csrf, admin)).join("\n")}</ul>`;
  return `${panel(
    `
${head}
${body}
`,
    { attrs: ` aria-labelledby="listing-grants-title"` },
  )}`;
}

function grantRow(grant: ListingGrantOf, csrf: string, admin: boolean): string {
  // A page the viewer left keeps its grant until they revoke it, but its title is no longer theirs.
  const title =
    grant.title === null ? "an artifact you can no longer open" : escapeHtml(grant.title);
  const name =
    grant.title === null
      ? `<span class="listing-grant-gone">An artifact you can no longer open</span>`
      : `<a href="/a/${escapeHtml(grant.artifact)}">${title}</a>`;
  const who = grant.hostWide
    ? `<span>Allowed for everyone by an admin</span>`
    : `<time datetime="${escapeHtml(grant.grantedAt)}">Allowed ${escapeHtml(day(grant.grantedAt))}</time>`;
  const revoke =
    grant.hostWide && !admin
      ? ""
      : `<form class="listing-grant-revoke" method="post" action="${listingRevokePath}">
${hidden("csrf", csrf)}${hidden("artifact", grant.artifact)}${grant.hostWide ? hidden("everyone", "1") : ""}${hidden("return", "settings")}
${button({ tone: "secondary", small: true, type: "submit", label: `Revoke<span class="visually-hidden"> ${title}${grant.hostWide ? " for everyone" : ""}</span>` })}
</form>`;
  return `<li class="listing-grant">
<div class="listing-grant-what">
<p class="listing-grant-title">${name}</p>
<p class="listing-grant-scope">${scopeLine(grant.scope)}</p>
<p class="listing-grant-meta">${who}</p>
</div>
${revoke}
</li>`;
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

/** The scope's chips, shared by the band and Settings. */
/**
 * The band: wash under the bar's hairline, one line where it fits, the buttons at its end; on a
 * phone the buttons drop under the words. It takes its height from the frame, never covers it.
 */
export const listingAskCss = scopeCss + askCss;
/** Settings' section: rows like Connected agents', each with its Revoke at the end. */
export const listingGrantsCss = scopeCss + grantsCss;
