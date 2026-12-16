import {
  withViewPath,
  shareablePath,
  PageErrorReport,
  Revision,
  type ArtifactId,
  type BricoleContext,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { Denied } from "../../object/rpc";
import { readBytes } from "../body";
import { artifactObject } from "../dispatch";
import type { HostEnv } from "../env";
import {
  authenticateArtifactCookie,
  enterWithTicket,
  type ArtifactCookie,
} from "../identity/artifact-cookie";
import { refusal } from "../operations/refusal";
import { nameActor, namePeople } from "../people";
import { errorResponse, invalidRequest } from "../respond";
import { safeNext } from "../routes/session";
import { artifactOfHostname, hostOrigin } from "../../domain/origins";
import { framedByShell } from "./framing";
import { asksUpgrade, notAnUpgrade, openStream } from "./stream";

/**
 * Each artifact's own origin, `art-<26>.<APPS_DOMAIN>`: the host's
 * `/__bricole/` paths, then the app's files and server code through the supervisor. Its one
 * credential is the artifact cookie, which `/__bricole/enter` sets from an entry ticket. A request
 * that changes something must come from this origin's own pages, no service worker may be
 * registered here, only the host's shell may frame what it answers, and a refusal for lost access
 * clears what the origin kept.
 */
export const origin = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const answer = await routes.fetch(request, env, ctx);
    const shell = hostOrigin(new URL(request.url).protocol, env.APPS_DOMAIN, env.HOST_DOMAIN);
    return framedByShell(answer, shell);
  },
};

const routes = new Hono<HostEnv>();

type OriginContext = Context<HostEnv>;

// A service worker could intercept /__bricole/enter and keep serving after access ends, so its
// script is never served: browsers send this header when fetching one.
routes.use(async (c, next) => {
  if (c.req.header("Service-Worker") === "script") return new Response(null, { status: 404 });
  return next();
});

/** Lost access takes what the app kept in this browser with it. */
const clearSiteData = { "Clear-Site-Data": '"cache", "storage"' };

const noStore = { "Cache-Control": "private, no-store" };

const unsafe = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * The frame's handover: the host's entry page POSTs an entry ticket here,
 * and the answer sets the artifact cookie and sends the frame on to the path it asked for. Only the
 * host's own origin may post it; the ticket travels in the body, never in a URL.
 */
routes.post("/__bricole/enter", async (c) => {
  const url = new URL(c.req.url);
  const artifact = artifactOfHostname(url.hostname, c.env.APPS_LABEL_SUFFIX);
  if (artifact === undefined) return notHere();
  const host = hostOrigin(url.protocol, c.env.APPS_DOMAIN, c.env.HOST_DOMAIN);
  if (c.req.header("Origin") !== host)
    return errorResponse("forbidden", "Only Bricole's own entry page can open this app.");
  const form = await c.req.parseBody();
  const ticket = form["ticket"];
  const path = form["path"];
  const next = safeNext(typeof path === "string" ? path : undefined, "/");
  if (typeof ticket !== "string" || !(await enterWithTicket(c, ticket, artifact)))
    return c.html(
      reenterPage(withViewPath(`${host}/a/${artifact}`, shareablePath(next) ? next : "/")),
      401,
      { ...noStore, ...clearSiteData },
    );
  // The redirect carries the cookie enterWithTicket set on this context.
  c.header("Cache-Control", noStore["Cache-Control"]);
  return c.redirect(next, 303);
});

/** Who is asking on this origin, or the answer for a request without a live artifact cookie. */
async function viewer(
  c: OriginContext,
): Promise<{ artifact: ArtifactId; cookie: ArtifactCookie } | Response> {
  const url = new URL(c.req.url);
  const artifact = artifactOfHostname(url.hostname, c.env.APPS_LABEL_SUFFIX);
  if (artifact === undefined) return notHere();
  const cookie = await authenticateArtifactCookie(c, artifact);
  if (cookie === undefined) return signedOut(c, url, artifact);
  // SameSite=Lax would let a sibling artifact's page post here with this cookie: a change must come
  // from this origin's own pages.
  if (unsafe.has(c.req.method) && c.req.header("Origin") !== url.origin)
    return errorResponse(
      "forbidden",
      "A request that changes this app must come from the app's own pages.",
    );
  return { artifact, cookie };
}

/**
 * No live artifact cookie. A navigation in the shell's frame runs the entry
 * again on the host, which mints a new ticket; one at the top level goes to the artifact's page on
 * the host, so the shell is never nested; anything else is 401. A frame that has just come back
 * from the entry page still without a cookie stops instead of looping: the browser did not keep it.
 */
function signedOut(c: OriginContext, url: URL, artifact: ArtifactId): Response {
  const host = hostOrigin(url.protocol, c.env.APPS_DOMAIN, c.env.HOST_DOMAIN);
  const headers = { ...noStore, ...clearSiteData };
  if (c.req.header("Sec-Fetch-Mode") === "navigate") {
    const next = url.pathname + url.search;
    const shell = withViewPath(`${host}/a/${artifact}`, shareablePath(next) ? next : "/");
    if (c.req.header("Sec-Fetch-Dest") !== "iframe")
      return new Response(null, {
        status: 303,
        headers: { ...headers, Location: shell },
      });
    // The entry page sends its origin alone as Referer (entry.ts).
    if (c.req.header("Referer") === `${host}/`) return c.html(reenterPage(shell), 401, headers);
    const path = encodeURIComponent(url.pathname + url.search);
    return new Response(null, {
      status: 303,
      headers: { ...headers, Location: `${host}/a/${artifact}/entry?path=${path}` },
    });
  }
  return errorResponse(
    "unauthenticated",
    `Open this app from Bricole at ${host}/a/${artifact}, which signs this browser in to it.`,
    {},
    headers,
  );
}

/** A request on an app origin for nothing there. */
function notHere(): Response {
  return errorResponse("not-found", "There is nothing here.");
}

/** A page for a frame whose entry did not hold, with one way forward that cannot loop. */
function reenterPage(artifactPage: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Open again</title><p>This view could not sign in. <a href="${artifactPage}" target="_top">Open it again</a>.</p></html>`;
}

/** The gate's refusal on this origin: a grant that is gone clears what the origin kept. */
function refused(denied: Denied): Response {
  const { error, headers } = refusal(denied);
  return errorResponse(
    error.error,
    error.message,
    {},
    { ...noStore, ...headers, ...(denied.error === "not-found" ? clearSiteData : {}) },
  );
}

/**
 * GET /__bricole/context, which the browser SDK's connect() reads: the artifact and revision, the
 * viewer with their actions, the shell's origin whose port the SDK may accept, and the head's
 * bindings, so `live` exists only where declared.
 */
routes.get("/__bricole/context", async (c) => {
  const asked = await viewer(c);
  if (asked instanceof Response) return asked;
  const { cookie } = asked;
  const found = await artifactObject(c.env, asked.artifact).discover(cookie.caller, {});
  if (!found.ok) return refused(found.error);
  const { label, kind } = await nameActor(c.env, cookie.actor.id);
  const context: BricoleContext = {
    artifact: found.value.artifact,
    viewer: {
      id: cookie.actor.id,
      label,
      kind,
      role: found.value.role,
      actions: [...found.value.actions],
    },
    shellOrigin: hostOrigin(new URL(c.req.url).protocol, c.env.APPS_DOMAIN, c.env.HOST_DOMAIN),
    bindings: [...found.value.bindings],
    ...(found.value.base === undefined ? {} : { base: found.value.base }),
  };
  return c.json(context, 200, noStore);
});

/** GET /__bricole/people: who the artifact is shared with, as listPeople answers it. */
routes.get("/__bricole/people", async (c) => {
  const asked = await viewer(c);
  if (asked instanceof Response) return asked;
  const listed = await artifactObject(c.env, asked.artifact).listPeople(asked.cookie.caller, {});
  if (!listed.ok) return refused(listed.error);
  return c.json({ people: await namePeople(c.env, listed.value) }, 200, noStore);
});

/** A report is a few fields under a 2 KiB log entry; anything this long is not one. */
const reportBytes = 8 * 1024;

/**
 * POST /__bricole/errors: an uncaught error or unhandled rejection in this app's page, which the
 * browser SDK's connect() reports. Same-origin with the artifact cookie, so the page
 * holds no credential and only someone who may view the artifact can add one; the artifact keeps
 * them in its log, marked as the page's, for whoever may read the logs.
 */
routes.post("/__bricole/errors", async (c) => {
  const asked = await viewer(c);
  if (asked instanceof Response) return asked;
  const read = await readBytes(c.req.raw, reportBytes);
  if (!read.ok)
    return read.error === "too-large"
      ? errorResponse("too-large", "An error report is at most 8 KiB of JSON.")
      : invalidRequest("Send the error report as JSON, with Content-Length.");
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(read.value));
  } catch {
    return invalidRequest("The request body must be JSON.");
  }
  const report = PageErrorReport.safeParse(body);
  if (!report.success)
    return invalidRequest(
      `The error report is not valid. ${report.error.issues
        .map((issue) => `${issue.path.map(String).join(".") || "body"}: ${issue.message}`)
        .join("; ")}.`,
    );
  const reported = await artifactObject(c.env, asked.artifact).reportPageError(
    asked.cookie.caller,
    report.data,
  );
  if (reported.ok) return new Response(null, { status: 204, headers: noStore });
  return reported.error.error === "invalid-request"
    ? invalidRequest(reported.error.message)
    : refused(reported.error);
});

/**
 * GET /__bricole/events: the browser's event stream, with the artifact cookie only. A browser
 * sends Origin on a WebSocket upgrade, and it must be this origin's, which stops another site's
 * page from opening one with the cookie.
 */
routes.get("/__bricole/events", async (c) => {
  const url = new URL(c.req.url);
  if (c.req.header("Origin") !== url.origin)
    return errorResponse("forbidden", "Only this app's own pages can open its event stream.");
  const asked = await viewer(c);
  if (asked instanceof Response) return asked;
  if (!asksUpgrade(c.req.raw)) return notAnUpgrade();
  const { cookie } = asked;
  return openStream(
    c.env,
    url,
    asked.artifact,
    {
      actor: cookie.actor.id,
      credential: cookie.caller.credential,
      proof: { kind: "artifact-cookie", digest: cookie.digest },
      expiresAt: cookie.expiresAt,
    },
    { ...noStore, ...clearSiteData },
  );
});

/**
 * Revision n's files, inert, for the shell's "Open revision n". The host never
 * redirects inside the prefix, which would drop the path from the policy's match.
 */
routes.on(["GET", "HEAD"], "/__bricole/revisions/:revision/*", async (c) => {
  const asked = await viewer(c);
  if (asked instanceof Response) return asked;
  const url = new URL(c.req.url);
  const named = c.req.param("revision");
  const revision = Revision.safeParse(Number(named));
  const prefix = `/__bricole/revisions/${named}`;
  if (!revision.success || !url.pathname.startsWith(`${prefix}/`)) return notHere();
  return artifactObject(c.env, asked.artifact).servePinned(asked.cookie.caller, {
    revision: revision.data,
    path: url.pathname.slice(prefix.length),
    request: c.req.raw,
    hostOrigin: hostOrigin(url.protocol, c.env.APPS_DOMAIN, c.env.HOST_DOMAIN),
  });
});

// The rest of the reserved prefix is the host's and answers nothing.
routes.all("/__bricole/*", () => notHere());

/**
 * Everything else is the app: its files, then its server code, then its fallback.
 * The supervisor checks the grant again and builds what app code receives. A request with an
 * unsafe method has passed the Origin check above by the time it gets there.
 */
routes.all("*", async (c) => {
  const asked = await viewer(c);
  if (asked instanceof Response) return asked;
  return artifactObject(c.env, asked.artifact).serveApp(asked.cookie.caller, c.req.raw);
});
