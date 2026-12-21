import type { ArtifactId, BricoleContext } from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { Denied, VisitCaller } from "../../object/rpc";
import { hostOrigin, visitedOfHostname } from "../../domain/origins";
import { secretPattern } from "../../domain/secret";
import { anonymousViewer } from "../../domain/share-link";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import { organizationHost } from "../identity/organization-policy";
import { credentialDigest, randomSecret } from "../identity/secret";
import { originVisit, setOriginVisit } from "../identity/visit-cookie";
import { refusal } from "../operations/refusal";
import { errorResponse } from "../respond";
import { safeNext } from "../routes/session";
import { framedNotice } from "../shell/notices";
import { framedByShell } from "./framing";

/**
 * An artifact's visitor origin, `view-<26>.<APPS_DOMAIN>`: where a share-link
 * visit opens the app, apart from the members' `art-<26>`, so a member's app cookies and storage are
 * never a visitor's. Its one credential is the visit cookie, which `/__bricole/enter` sets from a
 * visit's ticket; a member's entry ticket means nothing here. What it answers is an allowlist: the
 * visit's context, the app's files and its server code read only. Every other path under
 * `/__bricole/` is not-found, and a request that would change something is refused before app code.
 * The artifact's object checks the visit again on each request.
 */
export const view = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // An organization's workspace has no visitors, so nothing answers on their origin.
    const answer = organizationHost(env) ? notHere() : await routes.fetch(request, env, ctx);
    const shell = hostOrigin(new URL(request.url).protocol, env.APPS_DOMAIN, env.HOST_DOMAIN);
    return framedByShell(answer, shell);
  },
};

const routes = new Hono<HostEnv>();

type ViewContext = Context<HostEnv>;

/** As on the members' origin: no service worker may outlive the visit. */
routes.use(async (c, next) => {
  if (c.req.header("Service-Worker") === "script") return new Response(null, { status: 404 });
  return next();
});

const clearSiteData = { "Clear-Site-Data": '"cache", "storage"' };

const noStore = { "Cache-Control": "private, no-store" };

/**
 * The visit's handover: the host's entry page POSTs a visit's ticket, in a
 * field named `visit`, and the answer sets the visit cookie and sends the frame on. A visit that
 * starts without a live one before it starts from an empty origin.
 */
routes.post("/__bricole/enter", async (c) => {
  const url = new URL(c.req.url);
  const artifact = visitedOfHostname(url.hostname, c.env.APPS_LABEL_SUFFIX);
  if (artifact === undefined) return notHere();
  const host = hostOrigin(url.protocol, c.env.APPS_DOMAIN, c.env.HOST_DOMAIN);
  if (c.req.header("Origin") !== host)
    return errorResponse("forbidden", "Only Bricole's own entry page can open this app.");
  const form = await c.req.parseBody();
  const ticket = form["visit"];
  const path = form["path"];
  const next = safeNext(typeof path === "string" ? path : undefined, "/");
  const entered = typeof ticket === "string" ? await enter(c, ticket, artifact) : undefined;
  if (entered === undefined)
    return c.html(reenterPage(host, artifact), 401, { ...noStore, ...clearSiteData });
  if (!entered.wasLive) c.header("Clear-Site-Data", clearSiteData["Clear-Site-Data"]);
  c.header("Cache-Control", noStore["Cache-Control"]);
  return c.redirect(next, 303);
});

/** Spends a visit's ticket and sets the visit cookie, expiring with the visit; undefined if spent. */
async function enter(
  c: ViewContext,
  ticket: string,
  artifact: ArtifactId,
): Promise<{ readonly wasLive: boolean } | undefined> {
  if (!secretPattern.test(ticket)) return undefined;
  const presented = await originVisit(c);
  const secret = randomSecret();
  const entered = await artifactObject(c.env, artifact).enterVisit(
    await credentialDigest(ticket),
    await credentialDigest(secret),
    presented?.visit.digest,
  );
  if (!entered.ok) return undefined;
  setOriginVisit(c, secret, entered.value.expiresAt);
  return { wasLive: entered.value.wasLive };
}

/** The visit asking on this origin, or the answer for a request without a live one. */
async function visitor(
  c: ViewContext,
): Promise<{ artifact: ArtifactId; caller: VisitCaller } | Response> {
  const url = new URL(c.req.url);
  const artifact = visitedOfHostname(url.hostname, c.env.APPS_LABEL_SUFFIX);
  if (artifact === undefined) return notHere();
  const caller = await originVisit(c);
  if (caller === undefined) return unvisited(c, url, artifact);
  // A navigation is where a visit that ended can start again, so it is checked here first; every
  // other request has the object's own check, which answers an ended visit as not-found.
  if (c.req.header("Sec-Fetch-Mode") === "navigate") {
    const found = await artifactObject(c.env, artifact).discover(caller, {});
    if (!found.ok) return unvisited(c, url, artifact);
  }
  return { artifact, caller };
}

/**
 * No live visit. A navigation in the shell's frame runs the entry again on the host, where the
 * host's visit cookie mints a new ticket; one at the top level goes to the link's page on the host;
 * anything else is 401. A frame just back from the entry page still without a visit stops instead
 * of looping.
 */
function unvisited(c: ViewContext, url: URL, artifact: ArtifactId): Response {
  const host = hostOrigin(url.protocol, c.env.APPS_DOMAIN, c.env.HOST_DOMAIN);
  const headers = { ...noStore, ...clearSiteData };
  const page = `${host}/s/${artifact}`;
  if (c.req.header("Sec-Fetch-Mode") === "navigate") {
    if (c.req.header("Sec-Fetch-Dest") !== "iframe")
      return new Response(null, { status: 303, headers: { ...headers, Location: page } });
    if (c.req.header("Referer") === `${host}/`)
      return c.html(reenterPage(host, artifact), 401, headers);
    const path = encodeURIComponent(url.pathname + url.search);
    return new Response(null, {
      status: 303,
      headers: { ...headers, Location: `${host}/a/${artifact}/entry?path=${path}` },
    });
  }
  return errorResponse(
    "unauthenticated",
    `Open this app from the link you were given, which opens it at ${page}.`,
    {},
    headers,
  );
}

function notHere(): Response {
  return errorResponse("not-found", "There is nothing here.");
}

/** A page for a frame whose entry did not hold, with one way forward that cannot loop. */
function reenterPage(host: string, artifact: ArtifactId): string {
  return framedNotice({
    title: "This page needs to reopen",
    body: ["Your view of it has ended. Reopen it to keep looking."],
    action: { href: `${host}/s/${artifact}`, label: "Reopen" },
    host,
  });
}

/** The object's refusal; an ended visit takes what the origin kept with it. */
function refused(denied: Denied): Response {
  const { error, headers } = refusal(denied);
  return errorResponse(
    error.error,
    error.message,
    {},
    { ...noStore, ...headers, ...(denied.error === "not-found" ? clearSiteData : {}) },
  );
}

/** The visit's context: the anonymous viewer, with the actions a link holds and no id or label. */
routes.get("/__bricole/context", async (c) => {
  const asked = await visitor(c);
  if (asked instanceof Response) return asked;
  const found = await artifactObject(c.env, asked.artifact).discover(asked.caller, {});
  if (!found.ok) return refused(found.error);
  const context: BricoleContext = {
    artifact: found.value.artifact,
    viewer: anonymousViewer(found.value.actions),
    shellOrigin: hostOrigin(new URL(c.req.url).protocol, c.env.APPS_DOMAIN, c.env.HOST_DOMAIN),
    bindings: [...found.value.bindings],
  };
  return c.json(context, 200, noStore);
});

// The rest of the reserved prefix, a route added for members later included, answers nothing here.
routes.all("/__bricole/*", () => notHere());

routes.on(["GET", "HEAD"], "*", async (c) => {
  const asked = await visitor(c);
  if (asked instanceof Response) return asked;
  return artifactObject(c.env, asked.artifact).serveApp(asked.caller, c.req.raw);
});

routes.all("*", () =>
  errorResponse("forbidden", "A shared link opens this app read only.", {}, noStore),
);
