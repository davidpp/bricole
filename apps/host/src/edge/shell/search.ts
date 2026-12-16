import css from "./search.css" with { type: "text" };
import { renderPageHead } from "./ui/page-head";
import { avatar, personCell } from "./ui/avatar";
import { chip, revision as uiRevision } from "./ui/chip";
import { crayonUnderline, empty } from "./ui/empty";
import { input } from "./ui/field";
import { listCard, listHead, listRow, rowLink } from "./ui/list-card";
import { icons } from "./ui/icons";
import { escapeHtml } from "./ui/html";
import { button, linkButton } from "./ui/button";
import { Hono } from "hono";
import type { ArtifactList, ListedArtifact, Role } from "@bricole/protocol";
import { decodeCursor, toPage } from "../../domain/catalog";
import type { HostEnv } from "../env";
import { sessionActor } from "../identity/session";
import { directory } from "../identity/store";
import { shellHeaders } from "./artifact";
import { initialOf, isAdmin, renderDocument } from "./layout";
import { renderErrorPage } from "./notices";

export const artifactSearch = new Hono<HostEnv>();
const limit = 20;

artifactSearch.get("/search", async (c) => {
  const url = new URL(c.req.url);
  const session = await sessionActor(c);
  if (!session)
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`, 303);
  const query = (url.searchParams.get("q") ?? "").trim();
  const cursor = url.searchParams.get("after");
  const position = cursor ? decodeCursor(cursor) : undefined;
  const actorLabel = session.actor.label;
  const admin = isAdmin(session.actor);
  try {
    const rows = await directory(c.env).searchArtifacts(
      session.actor.id,
      query,
      position?.ok ? position.value : undefined,
      limit + 1,
    );
    return c.html(renderSearch(actorLabel, query, toPage(rows, limit), admin), 200, shellHeaders);
  } catch {
    return c.html(renderErrorPage({ actorLabel, admin }), 500, shellHeaders);
  }
});

const roleNames: Record<Role, string> = {
  owner: "Owner",
  editor: "Editor",
  contributor: "Contributor",
  viewer: "Viewer",
};

const crayon = `${crayonUnderline(` src="/assets/crayon/underline-yellow.png" alt="" width="960" height="83" decoding="async"`)}`;

/** One result as the library's List draws a row: title, whose it is, your access, revision. */
function row(artifact: ListedArtifact, actorLabel: string): string {
  const mine = artifact.role === "owner";
  const names = mine ? "You" : artifact.owners.map((person) => person.label).join(", ");
  const disc = mine ? actorLabel : (artifact.owners[0]?.label ?? "?");
  const owner = `${personCell(`${avatar(escapeHtml(initialOf(disc)), { attrs: ` aria-hidden="true"` })}<span><span class="visually-hidden">Owned by </span>${escapeHtml(names)}</span>`)}`;
  const access = `${chip(`<span class="visually-hidden">Your access: </span>${roleNames[artifact.role]}`)}`;
  const revision = `${uiRevision(`<span class="visually-hidden">Revision </span><span aria-hidden="true">r</span>${artifact.revision}`)}`;
  return `${listRow(`${rowLink(escapeHtml(artifact.title), `/a/${escapeHtml(artifact.id)}`)}${owner}${access}${revision}${icons.chevron}`)}`;
}

export function renderSearch(
  actorLabel: string,
  query: string,
  page: ArtifactList,
  admin = false,
): string {
  const rows = page.artifacts.map((artifact) => row(artifact, actorLabel));
  const heading = query ? `Results for “${escapeHtml(query)}”` : "Recently added";
  const list = rows.length
    ? `<h2 class="results-title">${heading}</h2>
${listCard(
  `${listHead("<span>Artifact</span><span>Owner</span><span>Your access</span><span>Revision</span><span></span>", { attrs: ` aria-hidden="true"` })}
<ul class="results">${rows.join("")}</ul>`,
  { hook: "search-results" },
)}`
    : query
      ? `${empty(`<h2 id="search-empty">No artifacts match “${escapeHtml(query)}”</h2><p>Search looks at the titles of the artifacts you can open. Try a shorter word, or <a href="/search">see what was added recently</a>.</p>`, { tag: "section", attrs: ` aria-labelledby="search-empty"` })}`
      : `${empty(`<h2 id="search-empty">Your library is empty.${crayon}</h2><p>Artifacts you own and the ones people share with you show up here to search.</p>`, { tag: "section", attrs: ` aria-labelledby="search-empty"` })}`;
  const more = page.nextCursor
    ? `<nav class="search-more" aria-label="Results pages">${linkButton({ tone: "secondary", small: true, href: `/search?${escapeHtml(new URLSearchParams({ q: query, after: page.nextCursor }).toString())}`, label: "Next results" })}</nav>`
    : "";
  return renderDocument({
    title: query ? `${query} · Search` : "Search artifacts",
    actorLabel,
    admin,
    nav: "search",
    layout: "wide",
    css: [css],
    main: `${renderPageHead({ title: "Search", lede: "Find any artifact you can open by its title." })}
<search class="search-bar"><form action="/search" method="get"><label class="visually-hidden" for="artifact-query">Artifact title</label><div class="search-field">${icons.search}${input({ attrs: ` type="search" id="artifact-query" name="q" value="${escapeHtml(query)}" placeholder="Search by title" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search"` })}</div>${button({ type: "submit", label: "Search" })}</form></search>
${list}${more}`,
  });
}
