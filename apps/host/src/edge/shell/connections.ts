import css from "./connections.css" with { type: "text" };
import { escapeHtml } from "./ui/html";
import { callout, calloutCss } from "./ui/callout";
import { panel, panelBody, panelCss, panelHint } from "./ui/panel";
import { renderListingFilter } from "./ui/field";
import { renderPageHead } from "./ui/page-head";
import { crayonUnderline, empty } from "./ui/empty";
import { button } from "./ui/button";
import type { ShellAssets } from "./assets";
import type { ArtifactId, ConnectionListing, Scope } from "@bricole/protocol";
import { clientName, type ClientName } from "../oauth/clients";
import { resourceOf } from "../oauth/resources";
import { artifactAbilities, authoringAbilities } from "./consent";
import { day } from "./home";
import { initialOf, renderDocument } from "./layout";
import { checkList, partIcons, partsCss } from "./page-parts";

// Connected agents: the apps a person allowed to act as them, grouped by client ID,
// each connection with what it may do, where, since when, and a Disconnect. The page works without
// JavaScript: every Disconnect is a plain form posting to /connections/disconnect, which answers
// 303 back here, so the list as it now stands is the result. Every string an app wrote about itself
// (its name, its domain, its redirect host) is escaped.

export type ConnectionsPage = {
  readonly actorLabel: string;
  readonly admin?: boolean | undefined;
  readonly assets?: ShellAssets | undefined;
  /** This host's origin, against which each connection's resource is read. */
  readonly origin: string;
  /** The session's CSRF token, for the disconnect forms. */
  readonly csrf: string;
  /** The person's live connections, oldest first, as the directory lists them. */
  readonly connections: readonly ConnectionListing[];
  /**
   * What the directory said of each artifact the connections reach: its title while the person
   * holds a role there, null once they hold none. An artifact missing from the map was not looked up
   * or its lookup failed, so its row shows its address and claims nothing about the person's access.
   */
  readonly titles: ReadonlyMap<ArtifactId, string | null>;
  /** How long an unused connection lasts, lifetimes.oauthRefreshIdleSeconds, as said: "30 days". */
  readonly idle: string;
  readonly temporary?: boolean;
  /** The host's own CLI client ID, named by product; undefined before the host created one. */
  readonly cliClient?: string | undefined;
};

/** Where the disconnect forms post. */
export const disconnectPath = "/connections/disconnect";

/** What a connection reaches, as the person can be told it. */
type Reach =
  | { readonly kind: "host"; readonly host: string }
  | { readonly kind: "artifact"; readonly title: string }
  | { readonly kind: "artifact-gone" }
  | { readonly kind: "artifact-unnamed"; readonly path: string }
  | { readonly kind: "other"; readonly url: string };

/**
 * The redirect hosts RFC 8252 §7.3 counts as loopback, as the OAuth library decides for the consent
 * page: `localhost`, `::1` and 127.0.0.0/8. Nothing stores the flag, so it is derived again here.
 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  const ipv4 = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return ipv4 !== null && ipv4.slice(1).every((octet) => Number(octet) <= 255);
}

export function renderConnectionsPage(page: ConnectionsPage): string {
  const groups = groupByClient(page.connections);
  const unnamed = page.connections.some(
    (connection) => reachOf(connection, page).kind === "artifact-unnamed",
  );
  const unnamedNote = unnamed
    ? `${callout(`${partIcons.info}<p>Some artifacts appear by their address because their names didn’t load. Disconnect works for them all the same.</p>`, { hook: "connections-unnamed" })}\n`
    : "";
  const body =
    groups.length === 0
      ? `${empty(
          `
<h2 id="connections-empty-title">No agents are connected.${crayon}</h2>
<p>To connect one, <a href="/">open an artifact</a> that has tools and choose <strong>MCP</strong> in the bar. An agent you allow appears here, with what it may do.</p>
`,
          {
            tag: "section",
            hook: "connections-empty",
            attrs: ` aria-labelledby="connections-empty-title"`,
          },
        )}`
      : `${unnamedNote}${groups.map((group) => renderGroup(group, page)).join("\n")}
<p class="filter-empty" data-filter-empty hidden>No connected agents match. Try fewer letters.</p>
<p class="connections-note">${page.temporary ? `An agent stops working if you haven’t used it for ${page.idle}, or haven’t signed in here for 30 days. Using it again means allowing it again.` : `An agent you haven’t used for ${page.idle} stops working and leaves this list. Using it again means allowing it again.`}</p>
${panel(
  `
${hidden("csrf", page.csrf)}
${panelBody(
  `<div><h2 id="disconnect-all-title">Disconnect every agent</h2>
${panelHint("Each one loses access on its next request. You can allow an agent again from the agent itself.")}</div>
${button({ tone: "danger", type: "submit", label: "Disconnect all" })}`,
  { row: true },
)}
`,
  {
    tag: "form",
    danger: true,
    hook: "connections-all",
    attrs: ` method="post" action="${disconnectPath}" aria-labelledby="disconnect-all-title"`,
  },
)}`;
  const assets = groups.length > 0 ? page.assets : undefined;
  return renderDocument({
    title: "Connected agents",
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    actorLabel: page.actorLabel,
    admin: page.admin,
    assets,
    main: `<section class="connections" aria-labelledby="connections-title">
${renderPageHead({ title: "Connected agents", titleId: "connections-title", lede: "The apps you allowed to act as you, and what each may do. Disconnecting one stops its access on its next request." })}
${assets ? `<div class="connections-toolbar">${renderListingFilter("Filter connected agents")}</div>` : ""}
${body}
</section>`,
  });
}

const crayon = `${crayonUnderline(` src="/assets/crayon/underline-yellow.png" alt="" width="960" height="83" decoding="async"`)}`;

type Group = { readonly clientId: string; readonly connections: readonly ConnectionListing[] };

/** Connections by client ID, in the order each client first connected. */
function groupByClient(connections: readonly ConnectionListing[]): Group[] {
  const groups = new Map<string, ConnectionListing[]>();
  for (const connection of connections) {
    const group = groups.get(connection.clientId);
    if (group === undefined) groups.set(connection.clientId, [connection]);
    else group.push(connection);
  }
  return [...groups].map(([clientId, members]) => ({ clientId, connections: members }));
}

function nameOf(connection: ConnectionListing, page: ConnectionsPage): ClientName {
  return clientName(
    connection.clientId,
    connection.clientDomain ?? undefined,
    connection.clientName,
    page.cliClient,
  );
}

function renderGroup(group: Group, page: ConnectionsPage): string {
  // The newest consent carries what the app last said of itself.
  const latest = group.connections.at(-1);
  if (latest === undefined) return "";
  const app = nameOf(latest, page);
  const loopback = group.connections.map((connection) => isLoopbackHost(connection.redirectHost));
  const allLocal = loopback.every(Boolean);
  const heading =
    app.kind === "product"
      ? escapeHtml(app.label)
      : `An app from ${escapeHtml(app.domain)} <span class="agent-says">that calls itself “${escapeHtml(app.selfDeclared)}”</span>`;
  const where = allLocal ? `<p class="agent-where">On this computer</p>` : "";
  const count = group.connections.length;
  const rows = group.connections
    .map((connection, index) =>
      renderConnection(connection, app, page, !allLocal && loopback[index] === true),
    )
    .join("\n");
  const mark = initialOf(app.kind === "product" ? app.label : app.domain);
  return `<section class="agent" aria-label="${escapeHtml(appLabel(app))}">
<header class="agent-head"><span class="agent-mark" aria-hidden="true">${escapeHtml(mark)}</span><div class="agent-name">
<h2>${heading}</h2>
${where}</div><span class="agent-count">${count} ${count === 1 ? "connection" : "connections"}</span></header>
<ul class="agent-connections">
${rows}
</ul>
</section>`;
}

/** The app as plain text, for accessible names. */
function appLabel(app: ClientName): string {
  return app.kind === "product" ? app.label : `An app from ${app.domain}`;
}

function reachOf(connection: ConnectionListing, page: ConnectionsPage): Reach {
  const resource = resourceOf(page.origin, connection.resource);
  if (resource === undefined) return { kind: "other", url: connection.resource };
  if (resource.kind === "authoring" || resource.kind === "api")
    return { kind: "host", host: new URL(page.origin).host };
  const title = page.titles.get(resource.artifact);
  if (title === undefined) return { kind: "artifact-unnamed", path: `/a/${resource.artifact}` };
  if (title === null) return { kind: "artifact-gone" };
  return { kind: "artifact", title };
}

function renderConnection(
  connection: ConnectionListing,
  app: ClientName,
  page: ConnectionsPage,
  onThisComputer: boolean,
): string {
  const reach = reachOf(connection, page);
  const [what, where] = describe(reach);
  const abilities = abilitiesFor(reach);
  const list =
    connection.scopes.length === 0
      ? `<p class="connection-abilities-none">It may do nothing here: it holds no permission this site grants.</p>`
      : checkList(connection.scopes.map(abilities), "connection-abilities");
  const used =
    connection.lastUsedAt === null
      ? `<span>Not used yet</span>`
      : `<time datetime="${escapeHtml(connection.lastUsedAt)}">Last used ${escapeHtml(day(connection.lastUsedAt))}</time>`;
  const meta = [
    `<time datetime="${escapeHtml(connection.createdAt)}">Connected ${escapeHtml(day(connection.createdAt))}</time>`,
    used,
    onThisComputer ? `<span>On this computer</span>` : "",
  ]
    .filter((part) => part !== "")
    .join("");
  return `<li class="connection">
<div class="connection-what">
<p class="connection-reach">${what}</p>
${list}
<p class="connection-meta">${meta}</p>
</div>
<form class="connection-disconnect" method="post" action="${disconnectPath}">
${hidden("csrf", page.csrf)}
${hidden("connection", connection.id)}
${button({ tone: "secondary", small: true, type: "submit", label: `Disconnect<span class="visually-hidden"> ${escapeHtml(appLabel(app))} from ${escapeHtml(where)}, connected ${escapeHtml(day(connection.createdAt))}</span>` })}
</form>
</li>`;
}

/** What a connection reaches, as markup for its row and as plain text for its button's name. */
function describe(reach: Reach): readonly [string, string] {
  switch (reach.kind) {
    case "host":
      return [`Acts as you on <strong>${escapeHtml(reach.host)}</strong>`, reach.host];
    case "artifact":
      return [`Uses the tools of <strong>${escapeHtml(reach.title)}</strong>`, reach.title];
    case "artifact-gone":
      return [
        "Uses the tools of an artifact you can no longer open",
        "an artifact you can no longer open",
      ];
    case "artifact-unnamed":
      return [
        `Uses the tools of the artifact at <code>${escapeHtml(reach.path)}</code>`,
        `the artifact at ${reach.path}`,
      ];
    case "other":
      return [`Reaches <code>${escapeHtml(reach.url)}</code>`, reach.url];
  }
}

/**
 * Each scope as list-item markup. A resource this host does not serve gets the scope's own name:
 * neither the host's words nor an artifact's would be true of it.
 */
function abilitiesFor(reach: Reach): (scope: Scope) => string {
  switch (reach.kind) {
    case "host":
      return words(authoringAbilities);
    case "artifact":
      return words(artifactAbilities(reach.title));
    case "artifact-gone":
    case "artifact-unnamed":
      return words(artifactAbilities("it"));
    case "other":
      return (scope) => `<code>${escapeHtml(scope)}</code>`;
  }
}

function words(abilities: Record<Scope, string>): (scope: Scope) => string {
  return (scope) => escapeHtml(abilities[scope]);
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}
