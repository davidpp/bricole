import css from "./consent.css" with { type: "text" };
import { escapeHtml } from "./ui/html";
import { callout, calloutCss } from "./ui/callout";
import { panel, panelActions, panelBody, panelCss, panelFoot, panelHint } from "./ui/panel";
import { avatar } from "./ui/avatar";
import { button } from "./ui/button";
import type { Scope } from "@bricole/protocol";
import type { ClientName } from "../oauth/clients";
import { initialOf, renderDocument } from "./layout";
import { renderNotice } from "./notices";
import { checkList, partIcons, partsCss } from "./page-parts";

// The consent page: an app asks to act as the signed-in person. Every string that
// came from the client (its self-declared name, its domain, the redirect host) is escaped. The page
// works without JavaScript; its headers, set by the caller, forbid framing.

export type ConsentView = {
  readonly app: ClientName;
  /** The signed-in person the app will act as. */
  readonly actorLabel: string;
  readonly admin?: boolean | undefined;
  /** The host Bricole answers at, such as pew.bricole.app. */
  readonly host: string;
  /** For an artifact's own MCP server: the artifact as its listing names it. */
  readonly artifact?: { readonly title: string; readonly owners: readonly string[] };
  readonly scopes: readonly Scope[];
  readonly redirectHost: string;
  readonly redirectIsLoopback: boolean;
  /** What the form posts back; none of it is trusted on its own. */
  readonly form: {
    readonly action: string;
    readonly handle: string;
    readonly actor: string;
    readonly csrf: string;
  };
};

/** What each scope lets an app do at `/mcp`, in the words the person approved; Connected agents repeats them. */
export const authoringAbilities: Record<Scope, string> = {
  "bricole:read": "Read the artifacts you can open",
  "bricole:write": "Comment, publish and create artifacts as you",
  "bricole:share": "Share your artifacts with other people",
};

/** The same, at one artifact's own MCP server, named by `title` (already plain text). */
export function artifactAbilities(title: string): Record<Scope, string> {
  return {
    "bricole:read": `Use the tools that read ${title}`,
    "bricole:write": `Use the tools that change ${title}`,
    "bricole:share": `Use the tools that share ${title}`,
  };
}

function appName(app: ClientName): string {
  return app.kind === "product"
    ? `<strong>${escapeHtml(app.label)}</strong>`
    : `an app from <strong>${escapeHtml(app.domain)}</strong>`;
}

function appTitle(app: ClientName): string {
  return app.kind === "product" ? app.label : `an app from ${app.domain}`;
}

/** Owners as a sentence: "Ada", "Ada and Ben", "Ada, Ben and Cy". */
function joined(names: readonly string[]): string {
  const strong = names.map((name) => `<strong>${escapeHtml(name)}</strong>`);
  return strong.length <= 1
    ? (strong[0] ?? "")
    : `${strong.slice(0, -1).join(", ")} and ${strong.at(-1) ?? ""}`;
}

export function renderConsentPage(view: ConsentView): string {
  const { app, artifact } = view;
  const who = `<strong>${escapeHtml(view.actorLabel)}</strong>`;
  const title =
    artifact === undefined
      ? `Allow ${appTitle(app)} to act as you?`
      : `Allow ${appTitle(app)} to use ${artifact.title} as you?`;
  const lead =
    artifact === undefined
      ? `${capitalised(appName(app))} wants to act as ${who} on Bricole at <strong>${escapeHtml(view.host)}</strong>. It can do only what your role allows on each artifact.`
      : `${capitalised(appName(app))} wants to use the tools of <strong>${escapeHtml(artifact.title)}</strong>${artifact.owners.length === 0 ? "" : `, owned by ${joined(artifact.owners)},`} as ${who}. It reaches this artifact only.`;
  const selfDeclared =
    app.kind === "domain"
      ? `<p class="consent-note">The app calls itself “${escapeHtml(app.selfDeclared)}”. Only ${escapeHtml(app.domain)} vouches for that name.</p>`
      : "";
  const abilities = artifact === undefined ? authoringAbilities : artifactAbilities(artifact.title);
  const list =
    view.scopes.length === 0
      ? `${panelHint("The app requested no permissions that Bricole grants.", { hook: "consent-none" })}`
      : checkList(
          view.scopes.map((scope) => escapeHtml(abilities[scope])),
          "consent-abilities",
        );
  const destination = view.redirectIsLoopback
    ? `${callout(
        `${partIcons.alert}<div>
<p>Access will be sent to <code>${escapeHtml(view.redirectHost)}</code>, an app on your computer.</p>
<p><strong>Continue only if you just started signing in from it.</strong></p>
</div>`,
        { tone: "attention", hook: "consent-destination", attrs: ` role="note"` },
      )}`
    : `${callout(`${partIcons.info}<div><p>Access will be sent to <code>${escapeHtml(view.redirectHost)}</code>.</p></div>`, { hook: "consent-destination" })}`;
  // The two parties, drawn: the app's initial and the person's. Decorative; the title says it.
  const parties = `<div class="consent-parties" aria-hidden="true"><span class="party-app">${escapeHtml(initialOf(appTitle(app).replace(/^an app from /, "")))}</span><span class="party-link"></span>${avatar(escapeHtml(initialOf(view.actorLabel)), { hook: "party-you" })}</div>`;
  const main = `<section class="consent" aria-labelledby="consent-title">
${panel(
  `
${panelBody(`
${parties}
<h1 id="consent-title">${escapeHtml(title)}</h1>
<p class="consent-lead">${lead}</p>
${selfDeclared}
${view.scopes.length === 0 ? "" : "<h2>It will be able to</h2>\n"}${list}
${destination}
`)}
${panelFoot(
  `
${hidden("handle", view.form.handle)}
${hidden("actor", view.form.actor)}
${hidden("csrf", view.form.csrf)}
${panelActions(`
${button({ tone: "secondary", type: "submit", name: "decision", value: "deny", label: "Deny" })}
${button({ type: "submit", name: "decision", value: "allow", label: "Allow" })}
`)}
`,
  {
    tag: "form",
    hook: "consent-actions",
    attrs: ` method="post" action="${escapeHtml(view.form.action)}"`,
  },
)}
`,
  { tag: "div", hook: "consent-card" },
)}
<p class="consent-after">You can disconnect it at any time from <a href="/connections">Connected agents</a>.</p>
</section>`;
  return renderDocument({
    title,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    actorLabel: view.actorLabel,
    admin: view.admin,
    main,
  });
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

function capitalised(html: string): string {
  return html.startsWith("an ") ? `An ${html.slice(3)}` : html;
}

/** Why a sign-in stopped on this host's own page, rather than going back to the app. */
export function renderConsentErrorPage({
  title,
  body,
  actorLabel,
  admin,
}: {
  readonly title: string;
  /** Paragraphs as plain text; escaped here. */
  readonly body: readonly string[];
  readonly actorLabel?: string | undefined;
  readonly admin?: boolean | undefined;
}): string {
  return renderNotice({ title, body: body.map(escapeHtml), actorLabel, admin });
}
