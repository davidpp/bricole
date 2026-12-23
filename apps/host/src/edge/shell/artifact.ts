import css from "./artifact.css" with { type: "text" };
import { actorKind, peopleList, person, personName, personRole, personYou } from "./ui/avatar";
import { icons } from "./ui/icons";
import { escapeHtml } from "./ui/html";
import { revisionList } from "./revision-list";
import { withViewPath } from "@bricole/protocol";
import type { Action, ActorId, ArtifactId, Member, Role, ToolEntry } from "@bricole/protocol";
import type { ShellAssets } from "./assets";
import { initialOf, isAdmin, menuCard, menuLink, renderBarMenu, renderDocument } from "./layout";
import { listingAskCss, listingMenuItems, renderListingAsk, type ListingBar } from "./listing";
import { copyable, copyableCss } from "./page-parts";
import {
  generalAccess,
  shareCss,
  workspaceAccess,
  type ShareLinkCard,
  type WorkspaceAccessCard,
} from "./share";
import { propertiesCss, renderPropertiesCard, showsCard, type PropertiesCard } from "./properties";

/** The artifact view's own sheet: the bar, the frame filling the window and the cards. */
export { css as framedCss };

/** What the shell page around one artifact shows, read with the viewer's grant. */
export type ArtifactPage = {
  readonly id: ArtifactId;
  readonly path: string;
  readonly artifactUrl: string;
  readonly title: string;
  /** The head when the page was served. */
  readonly revision: number;
  /** For an instance, the base revision it served then. */
  readonly base?: number;
  /** `hostRole` decides the account menu's Admin row; a page without it shows none. */
  readonly actor: { readonly id: ActorId; readonly label: string; readonly hostRole?: string };
  /** The viewer's effective actions here, which decide what the panel offers. */
  readonly actions: ReadonlySet<Action>;
  /** Owners first; absent when the viewer may not list people. */
  readonly people: readonly Member[] | undefined;
  /** `http://art-<26>.<APPS_DOMAIN>`, the only origin the shell's port may go to. */
  readonly appOrigin: string;
  readonly canDelete?: boolean;
  readonly canInvite?: boolean;
  readonly csrfToken: string | undefined;
  readonly assets: ShellAssets | undefined;
  /** The artifact's own MCP server and the tools this viewer may call there; absent without mcp. */
  readonly mcp: ArtifactTools | undefined;
  /** The artifact's properties and what the viewer may change; absent when they could not be read. */
  readonly properties?: PropertiesCard | undefined;
  /**
   * Whether this page may list the viewer's artifacts and what it asks for; absent
   * without a session's CSRF token, or when the read failed, which costs only the band and the row.
   */
  readonly listing?: ListingBar | undefined;
  /**
   * Who besides the people listed can open the artifact: the controls for an owner's
   * session, a line for a member; absent when it could not be read or is not the viewer's to see.
   */
  readonly shareLink?: ShareLinkCard | undefined;
  /** What everyone signed in to the workspace may do, shown beside the share link's controls. */
  readonly workspace?: WorkspaceAccessCard | undefined;
  /**
   * Whether the bar shows who is here now: the viewer may list people and the head declares live.
   * The shell fills it in from listPresence; without script it stays empty.
   */
  readonly presence?: boolean;
};

export type ArtifactTools = {
  /** `<host origin>/a/{id}/mcp`, the resource its OAuth tokens are bound to. */
  readonly server: string;
  /** The head's registry as tools/list answers this viewer, in its order. */
  readonly tools: readonly ToolEntry[];
  /** The revision whose registry this is. */
  readonly revision: number;
};

/**
 * The shell is framed by nothing. An artifact's origin is same-site with the host, so without this
 * a sibling app could frame the signed-in shell and trick a click on the panel.
 */
export const shellHeaders = { "Content-Security-Policy": "frame-ancestors 'none'" } as const;

/** A clock turning back, for the revision that opens the history; only this page draws it. */
const historyIcon = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.78"/><path d="M2.5 2.75v2.5H5"/><path d="M8 5.25V8l1.75 1.25"/></svg>`;

const roleNames: Record<Role, string> = {
  owner: "Owner",
  editor: "Editor",
  contributor: "Contributor",
  viewer: "Viewer",
};

/**
 * `/a/{id}` for a browser: the host bar, the app's frame filling the window below it, and the
 * comments, sharing and how to connect an agent. The bar's end holds Share and
 * Comments; Search, the releases, the activity, Connect and Properties wait behind More. The
 * comments float over the frame's right edge, full height, and never narrow it; on a phone they
 * rise as a sheet. The other cards hang from the button that opens them, or from More for the
 * ones it holds. The frame's first document is the host's entry page, which hands the viewer to the
 * artifact's own origin. The cards open from the bar through the Popover API, so
 * sharing and the agent card need no script; the comments need the shell's, and so do the copy
 * buttons.
 */
export function renderArtifactPage(page: ArtifactPage): string {
  const { id, title, revision, actions, assets, people, mcp, properties, listing } = page;
  const classified = showsCard(properties);
  const readsComments = actions.has("comments.read");
  const history = `/a/${id}/revisions`;
  const revisionLabel = `${historyIcon}<span class="visually-hidden">History, revision </span><span class="bar-revision-number">r${revision}</span>`;
  const barItems = `<a class="bar-revision history-link" href="${history}">${revisionLabel}</a>
<button class="bar-revision history-button" type="button" popovertarget="history" aria-controls="history">${revisionLabel}</button>${readsComments ? `<p class="bar-revised" role="status" hidden></p>` : ""}`;
  // Share and Comments are the bar's two primary actions; everything else waits behind More.
  const more = [
    menuLink("/search", icons.search, "Search"),
    menuCard("history", historyIcon, "App releases"),
    menuLink(`/a/${id}/activity`, icons.list, "Activity"),
    // Who else is here, for the narrowest bar, which has no room for their faces (artifact.css).
    page.presence === true
      ? `<button class="menu-item here-item" type="button" popovertarget="here-list" aria-controls="here-list">${icons.people}<span>Here now</span></button>`
      : "",
    mcp === undefined || mcp.tools.length === 0
      ? ""
      : menuCard("connect", icons.plug, "Connect an agent"),
    classified ? menuCard("properties", icons.tag, "Properties") : "",
    ...(listing === undefined ? [] : listingMenuItems(listing)),
  ].filter((item) => item !== "");
  const barActions = [
    page.presence === true ? hereNow(page.actor.id) : "",
    people === undefined ? "" : shareButton(people, (page.workspace?.role ?? null) !== null),
    readsComments
      ? `<button class="bar-button comments-button" type="button" popovertarget="comments" aria-controls="comments" title="Comments">${icons.comments}<span class="visually-hidden">Comments</span><span class="comments-count" hidden></span></button>`
      : "",
    // Without the Popover API, More cannot open, so the bar keeps a plain Search link instead.
    `<a class="bar-button bar-search" href="/search" title="Search">${icons.search}<span class="visually-hidden">Search</span></a>`,
    `<button class="bar-button more-button" type="button" popovertarget="more-actions" aria-controls="more-actions" title="More actions">${icons.more}<span class="visually-hidden">More actions</span></button>`,
    renderBarMenu("more-actions", "More actions", more),
  ].join("");
  const comments = readsComments
    ? `<section class="card comments-panel" id="comments" popover="manual" aria-labelledby="comments-title" data-artifact="${escapeHtml(id)}" data-revision="${revision}"${page.base === undefined ? "" : ` data-base="${page.base}"`} data-actor="${escapeHtml(page.actor.id)}" data-actions="${escapeHtml([...actions].join(" "))}">
${cardHead("comments", "Comments")}
<div class="card-body" id="comments-mount"><p class="panel-note">If comments don’t appear, reload this page with JavaScript enabled.</p></div>
</section>`
    : "";
  // The band asks in host chrome, above the frame and outside every card, so it needs no script
  // and no Popover API, and the page inside the frame can neither draw over it nor press it.
  const ask = listing === undefined ? "" : renderListingAsk(listing);
  const main = `${ask}<iframe class="app-frame" src="${escapeHtml(withViewPath(`/a/${id}/entry`, page.path))}" data-artifact="${escapeHtml(id)}" title="${escapeHtml(title)}" data-app-origin="${escapeHtml(page.appOrigin)}" allow="clipboard-write ${escapeHtml(page.appOrigin)}"></iframe>
<section class="card history" id="history" popover aria-labelledby="history-title">
${cardHead("history", "App releases")}
<div class="card-body"><p>Each release saves the app’s files. Its records are managed separately.</p>
${revisionList(history, revision, revision, Math.max(1, revision - 4), "Current at page load")}
<a class="history-all" href="${history}">View full history</a>
<a class="history-all" href="/a/${id}/activity">View activity</a></div></section>
${comments}${accessCard(page)}${classified ? renderPropertiesCard(properties) : ""}${connectCard(page)}`;
  const head =
    page.csrfToken === undefined
      ? ""
      : `<meta name="bricole-csrf" content="${escapeHtml(page.csrfToken)}">\n`;
  return renderDocument({
    title,
    head,
    css: [
      css,
      copyableCss,
      clientsCss,
      ...(classified ? [propertiesCss] : []),
      ...(listing === undefined ? [] : [listingAskCss]),
      ...((page.shareLink ?? page.workspace) === undefined || people === undefined
        ? []
        : [shareCss]),
    ],
    assets,
    actorLabel: page.actor.label,
    admin: isAdmin(page.actor),
    barItems,
    barActions,
    layout: "frame",
    main,
  });
}

/** The bar's Share button: who can open the artifact as a stack of faces, then the word. */
function shareButton(people: readonly Member[], everyone: boolean): string {
  const shown = people.slice(0, 3);
  const more = people.length - shown.length;
  const faces = shown.map((member) => face(member)).join("");
  const extra = more > 0 ? `<span class="face face-more">+${more}</span>` : "";
  const count = people.length === 1 ? "1 person has access" : `${people.length} people have access`;
  return `<button class="bar-button share-button" type="button" popovertarget="access" aria-controls="access"><span class="faces" aria-hidden="true">${faces}${extra}</span>${icons.people.replace('class="icon"', 'class="icon share-icon"')}<span class="bar-label">Share</span><span class="visually-hidden">, ${count}${everyone ? ", and so does everyone in this workspace" : ""}</span></button>`;
}

/**
 * Who else has the artifact open, beside Share and apart from it: its own stack of faces and the
 * word, a button whose name says who, opening the list of their names. The shell fills and shows
 * it, leaving out the viewer; the status line says when that changes.
 */
const hereNow = (viewer: ActorId) =>
  `<button class="bar-button here-button" type="button" popovertarget="here-list" aria-controls="here-list" data-viewer="${escapeHtml(viewer)}" hidden><span class="faces here-faces" aria-hidden="true"></span><span class="bar-label" aria-hidden="true">here</span><span class="visually-hidden here-name"></span></button>${renderBarMenu("here-list", "Here now", [], '<p class="menu-head">Here now</p>')}<span class="visually-hidden here-said" role="status"></span>`;

/** A person's initial on an ink disc; an agent's on a rounded square, as the comments draw them. */
function face(member: Pick<Member, "label" | "kind">): string {
  return `<span class="face${member.kind === "agent" ? " face-agent" : ""}">${escapeHtml(initialOf(member.label))}</span>`;
}

function cardHead(
  id: "comments" | "access" | "connect" | "history",
  title: string,
  count?: string,
): string {
  const badge = count === undefined ? "" : ` <span class="card-count">${escapeHtml(count)}</span>`;
  return `<header class="card-head"><h2 id="${id}-title">${escapeHtml(title)}${badge}</h2><button class="card-close" type="button" popovertarget="${id}" popovertargetaction="hide" autofocus>${icons.close}<span class="visually-hidden">Close ${escapeHtml(title.toLowerCase())}</span></button></header>`;
}

/** Sharing: the link to send first, then who can open it, then the owner's other ways out. */
function accessCard({
  people,
  actor,
  actions,
  artifactUrl,
  canDelete,
  canInvite,
  id,
  shareLink,
  workspace,
}: ArtifactPage): string {
  if (people === undefined) return "";
  const rows = people
    .map((member) => {
      const you = member.id === actor.id ? ` ${personYou("(you)")}` : "";
      const agent = member.kind === "agent" ? ` ${actorKind("Agent")}` : "";
      return `<li>${face(member)}${person(`${personName(escapeHtml(member.label))}${agent}${you}`)}${personRole(roleNames[member.role])}</li>`;
    })
    .join("\n");
  const count = people.length === 1 ? "1 person" : `${people.length} people`;
  const owner = [
    canInvite
      ? `<a class="card-link" href="/a/${escapeHtml(id)}/invitations">Invite by email${icons.chevron}</a>`
      : "",
    actions.has("grants.manage")
      ? `<a class="card-link" href="/a/${escapeHtml(id)}/website">Public website settings${icons.chevron}</a>`
      : "",
    canDelete
      ? `<a class="card-link delete-artifact" href="/a/${escapeHtml(id)}/delete">Delete artifact…</a>`
      : "",
  ].join("");
  return `<section class="card access" id="access" popover aria-labelledby="access-title">
${cardHead("access", "Share")}
<div class="card-body"><p class="field-label" id="access-url-label">Artifact link</p>
${copyable("access-url", artifactUrl, "the artifact link", "access-url-label")}
<p class="access-status" role="status"></p></div>
${workspace === undefined ? "" : workspaceAccess(workspace)}
${shareLink === undefined ? "" : generalAccess(shareLink)}
<div class="card-body"><h3 class="card-section">Who has access <span class="card-count">${count}</span></h3>
${peopleList(`
${rows}
`)}</div>
${owner === "" ? "" : `<div class="card-body card-links">${owner}</div>`}
</section>`;
}
/**
 * How to reach the artifact's own MCP server as yourself, and what you can call there. Everything
 * about a tool is the app author's text, so all of it is escaped and none of it trusted to be
 * well formed: a schema without properties, or with odd ones, still renders.
 *
 * The server URL comes first, once; below it the reader picks their agent and sees only its way in.
 * The picker is a radio group the page's CSS answers, so it works without script; the shell's
 * script only remembers the last choice.
 */
function connectCard({ id, title, revision, mcp }: ArtifactPage): string {
  if (mcp === undefined || mcp.tools.length === 0) return "";
  const name = serverName(title, id);
  const ways: Record<Client, string> = {
    claude:
      copyable(
        "connect-claude",
        `claude mcp add --transport http ${name} ${mcp.server}`,
        "the Claude Code command",
      ) + `<p class="client-then">Then choose Authenticate in <code>/mcp</code>.</p>`,
    codex:
      copyable("connect-codex", `codex mcp add ${name} --url ${mcp.server}`, "the Codex command") +
      `<p class="client-then">Codex starts sign-in as it adds the server. If sign-in doesn't finish, run <code>codex mcp login ${name}</code>.</p>`,
    chatgpt: chatgptSteps(title),
    other: `<p class="client-then">Add the server URL to any MCP client that signs in with OAuth and registers with a Client ID Metadata Document (CIMD).</p>`,
  };
  const pick = clients
    .map(
      (client, index) =>
        `<input class="visually-hidden" type="radio" name="connect-client" id="client-${client}" value="${client}"${index === 0 ? " checked" : ""} data-remember><label for="client-${client}">${clientLabels[client]}</label>`,
    )
    .join("");
  const panels = clients
    .map((client) => `<div class="client" data-client="${client}">\n${ways[client]}\n</div>`)
    .join("\n");
  const count = mcp.tools.length;
  const note =
    mcp.revision === revision
      ? `Listed from r${revision}, the revision in the bar.`
      : `Listed from r${mcp.revision}, which was published after this page loaded.`;
  return `<section class="card connect" id="connect" popover aria-labelledby="connect-title">
${cardHead("connect", "Connect an agent")}
<div class="card-body">
<p class="connect-lede">Call this artifact's tools from your own agent, signed in as you.</p>
<p class="field-label" id="connect-url-label">Server URL</p>
${copyable("connect-url", mcp.server, "the server URL", "connect-url-label")}
<fieldset class="client-pick">
<legend class="field-label">Add it to</legend>
<div class="segments">${pick}</div>
</fieldset>
${panels}
<p class="connect-note">Sign-in goes through Bricole. A consent page names what the agent may do, and its token reaches only this artifact.</p>
<p class="visually-hidden" role="status" id="connect-status"></p>
</div>
<div class="card-body">
<h3 class="card-section">Tools you can call <span class="card-count">${count}</span></h3>
<ul class="tool-list">
${mcp.tools.map(toolItem).join("\n")}
</ul>
<p class="tools-note">${note}</p>
</div>
</section>`;
}

/** The agents the card knows by name, in the picker's order; the first is the default. */
const clients = ["claude", "codex", "chatgpt", "other"] as const;
type Client = (typeof clients)[number];
const clientLabels: Record<Client, string> = {
  claude: "Claude Code",
  codex: "Codex",
  chatgpt: "ChatGPT",
  other: "Other",
};

/**
 * ChatGPT on the web takes no command: the person creates the connection in its own settings, with
 * the labels OpenAI documents. What it needs comes before the
 * steps, so nobody follows them on a plan or a host that cannot work. Which plans and workspace
 * roles may connect is OpenAI's to state, so the card names the gist and links to their page. The
 * name it suggests is the title, which ChatGPT shows the person, rather than the commands' slug.
 */
function chatgptSteps(title: string): string {
  return `<p class="client-needs">Needs a ChatGPT plan with custom MCP servers: Pro can read; Business, Enterprise and Edu can also write. <a class="external" href="https://help.openai.com/en/articles/12584461" target="_blank" rel="noopener noreferrer">Plans and roles<span class="visually-hidden"> at OpenAI, in a new tab</span>${icons.external}</a></p>
<p class="client-needs">For these steps, paste a public HTTPS URL that ChatGPT can reach directly.</p>
<ol class="client-steps">
<li>In ChatGPT on the web, open <b>Plugins</b>, then <b>+</b> and <b>Add custom MCP server</b>.</li>
<li>Name it <b class="step-title">${escapeHtml(title)}</b>, paste the server URL and choose <b>OAuth</b> with <b>CIMD</b>.</li>
<li>Acknowledge the warning, then choose <b>Create as a plugin</b>.</li>
<li>Install it and select it with <b>@</b> in a new chat.</li>
</ol>`;
}

/**
 * The name a client files the server under: the title's words in `[a-z0-9-]`, never starting with
 * a hyphen that a shell would read as a flag, then the ID's first six characters, so two artifacts
 * with the same title keep two connections. `art` stands in when the title leaves nothing.
 */
export function serverName(title: string, id: ArtifactId): string {
  const slug = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 24)
    .replace(/-+$/, "");
  return `${slug === "" ? "art" : slug}-${id.slice("art_".length, "art_".length + 6)}`;
}

/**
 * One row per tool: its name, the action it needs and one line, the title or else the start of
 * the description. The row opens on the rest: the description, the parameters and the schemas.
 */
function toolItem(tool: ToolEntry): string {
  const titled = tool.title !== undefined && tool.title !== "";
  const { parameters, more, none } = inputsOf(tool.inputSchema);
  const list =
    parameters.length === 0
      ? ""
      : `<dl class="tool-params">${parameters.map(parameterItem).join("")}</dl>`;
  // "No parameters" only when the schema provably takes none; anything a list of names cannot
  // carry points to the schema itself.
  const said =
    parameters.length === 0
      ? none
        ? "No parameters."
        : "See the input schema."
      : more
        ? "More inputs in the input schema."
        : "";
  const schemas = [
    `<p class="schema-label">Input</p><pre><code>${escapeHtml(JSON.stringify(tool.inputSchema, null, 2))}</code></pre>`,
    tool.outputSchema === undefined
      ? ""
      : `<p class="schema-label">Output</p><pre><code>${escapeHtml(JSON.stringify(tool.outputSchema, null, 2))}</code></pre>`,
  ].join("");
  return `<li><details class="tool">
<summary>${icons.chevron}<span class="tool-head"><code class="tool-name">${escapeHtml(tool.name).replace(/([_.-])/g, "$1<wbr>")}</code><span class="tool-action"><span class="visually-hidden">Needs </span>${escapeHtml(tool.action)}</span></span><span class="tool-line">${escapeHtml(titled ? (tool.title ?? "") : tool.description)}</span></summary>
<div class="tool-body">
${titled ? `<p class="tool-description">${escapeHtml(tool.description)}</p>\n` : ""}${list}${said === "" ? "" : `<p class="tool-params-none">${said}</p>`}
<details class="tool-schemas"><summary>Schemas</summary>${schemas}</details>
</div>
</details></li>`;
}

type Parameter = {
  readonly name: string;
  readonly type: string | undefined;
  readonly required: boolean;
  readonly description: string | undefined;
  readonly choices: readonly string[] | undefined;
};

/** Keywords that let a schema take or demand inputs its named properties do not list. */
const beyondProperties = [
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "$ref",
  "if",
  "patternProperties",
  "propertyNames",
  "unevaluatedProperties",
  "dependentSchemas",
  "dependentRequired",
  "minProperties",
];

/**
 * The top-level properties of an input schema, read as loosely as an author may have written it;
 * whether it takes more than they say (combined or referenced schemas, other named inputs, a
 * required name it never describes, properties too malformed to read); and whether it provably
 * takes nothing: no properties, `additionalProperties: false` and none of the keywords above.
 */
function inputsOf(schema: Readonly<Record<string, unknown>>): {
  parameters: Parameter[];
  more: boolean;
  none: boolean;
} {
  const properties = recordOf(schema["properties"]);
  const required = schema["required"];
  const requiredNames = Array.isArray(required) ? required : [];
  const additional = schema["additionalProperties"];
  const more =
    (schema["properties"] !== undefined && properties === undefined) ||
    (required !== undefined && !Array.isArray(required)) ||
    requiredNames.some((name) => typeof name !== "string" || properties?.[name] === undefined) ||
    (additional !== undefined && additional !== false) ||
    beyondProperties.some((keyword) => keyword in schema);
  const parameters = Object.entries(properties ?? {}).map(([name, value]) => {
    const property = recordOf(value) ?? {};
    const description = property["description"];
    const choices = property["enum"];
    return {
      name,
      type: typeOf(property),
      required: requiredNames.includes(name),
      description: typeof description === "string" && description !== "" ? description : undefined,
      choices: Array.isArray(choices) ? choices.map((choice) => JSON.stringify(choice)) : undefined,
    };
  });
  return { parameters, more, none: parameters.length === 0 && additional === false && !more };
}

function recordOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** `string`, `string | null`, or `object[]` for an array of objects; undefined when unsaid. */
function typeOf(property: Readonly<Record<string, unknown>>): string | undefined {
  const type = property["type"];
  if (Array.isArray(type) && type.every((each) => typeof each === "string"))
    return type.join(" | ");
  if (typeof type !== "string") return undefined;
  const items = recordOf(property["items"])?.["type"];
  return type === "array" && typeof items === "string" ? `${items}[]` : type;
}

function parameterItem(parameter: Parameter): string {
  const type =
    parameter.type === undefined
      ? ""
      : ` <span class="param-type">${escapeHtml(parameter.type)}</span>`;
  const required = parameter.required ? ` <span class="param-required">required</span>` : "";
  const choices =
    parameter.choices === undefined
      ? ""
      : ` One of ${parameter.choices.map((choice) => `<code>${escapeHtml(choice)}</code>`).join(", ")}.`;
  const description = parameter.description === undefined ? "" : escapeHtml(parameter.description);
  const detail = `${description}${choices}`.trim();
  return `<div class="param"><dt><code>${escapeHtml(parameter.name)}</code>${type}${required}</dt>${detail === "" ? "" : `<dd>${detail}</dd>`}</div>`;
}

/** The Connect card shows one client's steps at a time, by which radio is checked. */
const clientsCss = `${clients.map((client) => `.connect:has(#client-${client}:not(:checked)) [data-client="${client}"]`).join(",\n")} { display: none; }`;
