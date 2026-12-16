import css from "./website.css" with { type: "text" };
import { escapeHtml } from "./ui/html";
import { callout, calloutCss } from "./ui/callout";
import { panel, panelActions, panelBody, panelCss, panelFoot, panelHint } from "./ui/panel";
import { renderPageHead } from "./ui/page-head";
import { chip } from "./ui/chip";
import { button, linkButton } from "./ui/button";
import { errorRegistry, parseArtifactId, Revision } from "@bricole/protocol";
import { Hono } from "hono";
import type { HostEnv } from "../env";
import { authenticate } from "../identity/authenticate";
import { csrfRefusal, csrfToken } from "../identity/csrf";
import { formFields, readBounded } from "../oauth/bounded-body";
import { getWebsite, setWebsite } from "../operations/website";
import { shellHeaders } from "./artifact";
import { isAdmin, renderDocument } from "./layout";
import { icons as layoutIcons } from "./ui/icons";
import { renderNotFoundPage, renderNotice } from "./notices";
import { partIcons, partsCss } from "./page-parts";

export const website = new Hono<HostEnv>();
website.on(["GET", "POST"], "/a/:artifactId/website", async (c) => {
  const auth = await authenticate(c);
  if (!auth) return c.redirect(`/auth/sign-in?next=${encodeURIComponent(c.req.path)}`, 303);
  if (auth.presented !== "session")
    return c.text("Use the website API with an agent credential.", 403);
  const actorLabel = auth.actor.label;
  const admin = isAdmin(auth.actor);
  const id = parseArtifactId(c.req.param("artifactId"));
  if (!id.ok) return c.html(renderNotFoundPage({ actorLabel, admin }), 404, shellHeaders);
  const url = new URL(c.req.url);
  const live = `/a/${id.value}`;
  const call = { auth, env: c.env, url } as const;
  const input = { path: { artifact: id.value }, query: undefined, expected: undefined };
  const errorPage = (message: string) =>
    renderNotice({
      title: "Website settings",
      body: [escapeHtml(message)],
      action: { href: `${live}/website`, label: "Reload website settings" },
      secondary: { href: live, label: "Back to artifact" },
      actorLabel,
      admin,
    });
  if (c.req.method === "POST") {
    const read = await readBounded(c.req.raw, 2048);
    const fields = read.ok ? await formFields(c.req.raw, read.value) : undefined;
    const csrf = fields?.get("csrf");
    if (typeof csrf !== "string" || (await csrfRefusal(c, csrf)))
      return c.html(errorPage("Reload website settings and try again."), 403, shellHeaders);
    const value = fields?.get("revision");
    const revision = Revision.nullable().safeParse(value === "offline" ? null : Number(value));
    if (!revision.success)
      return c.html(
        errorPage("Choose the current revision or take the website offline."),
        400,
        shellHeaders,
      );
    const changed = await setWebsite({
      ...call,
      input: { ...input, body: { revision: revision.data } },
    });
    if (!changed.ok)
      return c.html(
        errorPage(changed.error.message),
        errorRegistry[changed.error.error].status,
        shellHeaders,
      );
    return c.redirect(c.req.path, 303);
  }
  const found = await getWebsite({ ...call, input: { ...input, body: undefined } });
  if (!found.ok)
    return c.html(
      errorPage(found.error.message),
      errorRegistry[found.error.error].status,
      shellHeaders,
    );
  return c.html(
    renderWebsitePage({
      actorLabel,
      admin,
      artifact: id.value,
      site: found.json,
      csrf: (await csrfToken(c)) ?? "",
    }),
    200,
    shellHeaders,
  );
});

/** Where an artifact's published web files answer, and whether its head is live there. */
export function renderWebsitePage({
  actorLabel,
  admin,
  artifact,
  site,
  csrf,
}: {
  readonly actorLabel: string;
  readonly admin?: boolean | undefined;
  readonly artifact: string;
  readonly site: {
    readonly headRevision: number;
    readonly liveRevision: number | null;
    readonly url: string;
    readonly customUrls: readonly string[];
    readonly title: string;
  };
  readonly csrf: string;
}): string {
  const { headRevision, liveRevision, url: address, customUrls, title } = site;
  const live = `/a/${artifact}`;
  const isLive = liveRevision !== null;
  const addressRow = (href: string) => {
    const safe = escapeHtml(href);
    return isLive
      ? `<li><a class="address" href="${safe}">${safe}${layoutIcons.external}</a></li>`
      : `<li><span class="address">${safe}</span></li>`;
  };
  const release = headRevision !== liveRevision;
  const state = isLive
    ? `${chip("Live", { hook: "status" })}<span class="state-text">Revision ${liveRevision} is live</span>`
    : `${chip("Offline", { hook: "status is-off" })}<span class="state-text">Website offline</span>`;
  const next = release
    ? `${callout(`${partIcons.info}<p><a href="${live}/revisions/${headRevision}">Review revision ${headRevision}</a> before publishing it to this address.</p>`)}`
    : `${panelHint("New revisions go live only when you publish them here.")}`;
  const buttons = [
    liveRevision !== null
      ? button({
          tone: "secondary",
          type: "submit",
          name: "revision",
          value: "offline",
          label: "Take website offline",
        })
      : "",
    release
      ? button({
          type: "submit",
          name: "revision",
          value: String(headRevision),
          label: "Publish to website",
        })
      : "",
  ].join("");
  return renderDocument({
    title: `Public website · ${title}`,
    actorLabel,
    admin,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    main: `${renderPageHead({
      title: "Public website",
      lede: `Anyone can open the published web files of ${title} and submit to its public forms without signing in. Its review link still requires sign-in.`,
      actions: linkButton({
        tone: "secondary",
        href: live,
        label: `${partIcons.back}Back to artifact`,
      }),
    })}
${panel(
  `
${panelBody(`
<h2 class="website-state" id="website-state">${state}</h2>
<ul class="addresses" aria-label="Website addresses">${[address, ...customUrls].map(addressRow).join("")}</ul>
${next}
`)}
${panelFoot(
  `
<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
${panelActions(buttons)}
`,
  { tag: "form", attrs: ` action="${live}/website" method="post"` },
)}
`,
  { attrs: ` aria-labelledby="website-state"` },
)}
${panel(
  `<summary><span><strong>Use a custom domain</strong>${panelHint("Serve this website at an address you own.", { tag: "span" })}</span>${layoutIcons.chevron}</summary>
${panelBody(`<p>Your domain’s DNS zone must be active in your host operator’s Cloudflare account. Ask your operator to map your hostname to <code>${artifact}</code> in the <code>websites</code> section of their operator file and run <code>bricole-operator deploy</code> with that file. Cloudflare sets up DNS and HTTPS for the hostname.</p>`)}`,
  { tag: "details", hook: "custom-domain" },
)}`,
  });
}
