import css from "./settings.css" with { type: "text" };
import { calloutCss } from "./ui/callout";
import {
  panel,
  panelActions,
  panelBody,
  panelCss,
  panelFoot,
  panelHead,
  panelHint,
} from "./ui/panel";
import { renderPageHead } from "./ui/page-head";
import { icons } from "./ui/icons";
import { escapeHtml } from "./ui/html";
import { button } from "./ui/button";
import type { ActorId } from "@bricole/protocol";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { HostEnv } from "../env";
import { csrfRefusal, csrfToken } from "../identity/csrf";
import { sessionActor } from "../identity/session";
import { formFields, readBounded } from "../oauth/bounded-body";
import { acceptsHtml, errorResponse } from "../respond";
import { renderDocument } from "./layout";
import { listingGrantsCss, renderListingGrants } from "./listing";
import type { ListingGrantOf } from "../../object/directory/listing-grants";
import { directory } from "../identity/store";
import { partIcons, partsCss } from "./page-parts";

type LibraryView = "cards" | "list";
const cookieName = (actor: ActorId) => `__Host-bricole_list_${actor}`;

export function preferredView(c: Context, actor: ActorId): LibraryView {
  return getCookie(c, cookieName(actor)) === "1" ? "list" : "cards";
}

export const settings = new Hono<HostEnv>();
settings.on(["GET", "POST"], "/settings", async (c) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Content-Security-Policy", "frame-ancestors 'none'");
  c.header("X-Frame-Options", "DENY");
  if (c.req.header("Authorization") !== undefined)
    return errorResponse("forbidden", "Personal settings require a signed-in browser.");
  const signedIn = await sessionActor(c);
  if (!signedIn) {
    if (c.req.method === "GET" && acceptsHtml(c.req.header("Accept")))
      return c.redirect("/auth/sign-in?next=%2Fsettings", 303);
    return errorResponse("unauthenticated", "Sign in to open your personal settings.");
  }
  const { actor } = signedIn;
  if (c.req.method === "POST") {
    const read = await readBounded(c.req.raw, 4096);
    const fields = read.ok ? await formFields(c.req.raw, read.value) : undefined;
    const csrf = fields?.get("csrf");
    if (typeof csrf !== "string" || (await csrfRefusal(c, csrf)) !== undefined)
      return errorResponse("csrf", "Reload Settings and save your choice again.");
    const view = fields?.get("view");
    if (view !== "cards" && view !== "list")
      return errorResponse("invalid-request", "Choose Cards or List.");
    const cookie = { secure: true, httpOnly: true, sameSite: "Lax", path: "/" } as const;
    if (view === "list") setCookie(c, cookieName(actor.id), "1", { ...cookie, maxAge: 31536000 });
    else deleteCookie(c, cookieName(actor.id), cookie);
    return c.redirect("/settings?saved=1", 303);
  }
  const view = preferredView(c, actor.id);
  const csrf = await csrfToken(c);
  const saved = c.req.query("saved") === "1";
  const grants = await listingGrantsFor(c.env, actor.id);
  return c.html(
    renderSettingsPage({
      actor,
      view,
      csrf: csrf ?? "",
      saved,
      grants,
      managed: c.env.MANAGED_DOMAIN !== undefined,
      switchHost: c.env.MANAGED_GOOGLE_HOST ? c.env.MANAGED_GOOGLE : undefined,
    }),
  );
});

/** Settings: the library view this browser prefers, connected agents and listing grants. */
export function renderSettingsPage({
  actor,
  view,
  csrf,
  saved,
  grants,
  switchHost,
  managed = false,
}: {
  readonly managed?: boolean;
  readonly switchHost?: string | undefined;
  readonly actor: { readonly label: string; readonly hostRole: string };
  readonly view: LibraryView;
  readonly csrf: string;
  readonly saved: boolean;
  /** Undefined when the read failed. */
  readonly grants: ListingGrantOf[] | undefined;
}): string {
  const option = (value: LibraryView, name: string, hint: string) => `<label class="layout-choice">
<span class="preview ${value}" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
<span class="layout-name"><input type="radio" name="view" value="${value}"${value === view ? " checked" : ""}> ${name}</span>
<span class="layout-hint">${hint}</span></label>`;
  return renderDocument({
    // The saved status is present at load and may go unread, so the title leads with it.
    title: saved ? "Preference saved. Settings" : "Settings",
    actorLabel: actor.label,
    admin: actor.hostRole === "admin",
    components: [panelCss, calloutCss],
    css: [partsCss, listingGrantsCss, css],
    main: `${renderPageHead({ title: "Settings", lede: `For ${actor.label} on this browser.` })}
${panel(
  `
<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
${panelBody(
  `<legend>Default library view</legend>
${panelHead(`${panelHint("How Artifacts opens. The switch on that page still changes it for one visit.", { attrs: ` id="library-view-hint"` })}`)}
<div class="layouts">${option("cards", "Cards", "Each artifact as a small frame")}${option("list", "List", "Rows with owner, access and revision")}</div>`,
  { tag: "fieldset", attrs: ` aria-describedby="library-view-hint"` },
)}
${panelFoot(`${saved ? `<p class="saved" role="status">${partIcons.check}Preference saved.</p>` : "<p>Kept in a cookie on this browser only.</p>"}${panelActions(button({ type: "submit", label: "Save preference" }))}`)}`,
  { tag: "form", hook: "settings-form", attrs: ` action="/settings" method="post"` },
)}
${switchHost ? panel(`<span><strong>Switch workspace</strong>${panelHint("Choose another workspace with your Google account.", { tag: "span" })}</span>${icons.chevron}`, { tag: "a", hook: "settings-link", attrs: ` href="https://${escapeHtml(switchHost)}/workspaces"` }) : ""}
${panel(`<span><strong>Connected agents</strong>${panelHint("The apps you allowed to act as you, and what each may do.", { tag: "span" })}</span>${icons.chevron}`, { tag: "a", hook: "settings-link", attrs: ` href="/connections"` })}
${renderListingGrants({ grants, csrf, admin: actor.hostRole === "admin" })}${actor.hostRole === "admin" ? adminLink(managed) : ""}`,
  });
}

/** The pages this person allowed to list their artifacts; undefined when the read failed. */
async function listingGrantsFor(env: Env, actor: ActorId): Promise<ListingGrantOf[] | undefined> {
  try {
    return await directory(env).listingGrantsOf({ actor });
  } catch {
    // A fixed reason, never the exception, which may name the actor.
    console.error("settings: listing grants unavailable", { reason: "directory" });
    return undefined;
  }
}

// Only an admin's Settings links to the Admin section, Usage then People; each page is decided by
// its own read's host gate, never by this link.
const adminLink = (managed: boolean) => `
${panel(`<span><strong>Admin</strong>${panelHint(managed ? "Monthly workspace usage and people with access." : "What the host costs to run, and the people, tokens and connections that act on it.", { tag: "span" })}</span>${icons.chevron}`, { tag: "a", hook: "settings-link", attrs: ` href="/usage"` })}`;
