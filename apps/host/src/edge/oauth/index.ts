import type { AuthRequest, OAuthAuthorizationServer } from "@cloudflare/workers-oauth-provider";
import {
  CliClient,
  Scope,
  cliClientPath,
  cliRedirectUri,
  type ActorId,
  type ArtifactId,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { HostEnv } from "../env";
import { csrfToken } from "../identity/csrf";
import { organizationHost } from "../identity/organization-policy";
import { sessionActor } from "../identity/session";
import { credentialDigest } from "../identity/secret";
import { directory } from "../identity/store";
import type { ActorRecord } from "../../object/directory/rpc";
import type { ConsentArtifact } from "../../object/directory/connections";
import { errorResponse } from "../respond";
import { renderConsentErrorPage, renderConsentPage } from "../shell/consent";
import { isAdmin } from "../shell/layout";
import { clientName, cliClientLabel } from "./clients";
import { openArtifact } from "./consent-artifact";
import { formFields, readBounded, withBody } from "./bounded-body";
import {
  apiResource,
  authoringResource,
  knownScopes,
  resourceOf,
  type Resource,
} from "./resources";
import {
  authorizationServer,
  authorizePath,
  oauthLibrary,
  tokenPath,
  type TokenProps,
} from "./server";

/**
 * Bricole's authorization server routes: its RFC 8414 metadata and token endpoint,
 * served by the library, the authorization endpoint, which is the consent page, and the host's own
 * CLI client. None of them sits behind Cloudflare Access; the consent page sends a browser without a
 * session through /auth/sign-in with the original consent request as its return path.
 */
export const oauth = new Hono<HostEnv>();

// An organization's provider is the only issuer for its workspace: a grant made here could be
// refreshed after the provider had removed the person.
for (const path of ["/.well-known/oauth-authorization-server", "/oauth/*"])
  oauth.use(path, async (c, next) =>
    organizationHost(c.env)
      ? errorResponse("not-found", "This workspace issues no OAuth tokens.")
      : next(),
  );

/** The resource an authorization request names, once the directory confirms an artifact one. */
type Named =
  | { readonly kind: "none" }
  | { readonly kind: "authoring" }
  | { readonly kind: "api" }
  | {
      readonly kind: "artifact";
      readonly url: string;
      readonly id: ArtifactId;
      readonly artifact: ConsentArtifact;
      readonly admitted: boolean;
    };

/**
 * Reads what an authorization request's `value` names, for the signed-in `viewer`. An artifact
 * resource counts only when the directory lists the artifact and `viewer` may open it, by a grant or
 * its workspace access, so anyone else learns nothing of it; only then are its owners read. Anything else this
 * host does not serve exactly, a malformed or ungranted artifact or `/mcp?x`, is `unknown`, and no
 * server is built to know it.
 */
async function named(
  env: Env,
  origin: string,
  value: string | undefined,
  viewer: ActorId,
): Promise<Named | "unknown"> {
  if (value === undefined) return { kind: "none" };
  const resource: Resource | undefined = resourceOf(origin, value);
  if (resource === undefined) return "unknown";
  if (resource.kind === "authoring") return { kind: "authoring" };
  if (resource.kind === "api") return { kind: "api" };
  const open = await openArtifact(env, resource.artifact, viewer);
  return open === undefined
    ? "unknown"
    : { kind: "artifact", url: resource.url, id: resource.artifact, ...open };
}

/**
 * What a request the library accepted is for: the resource it selected must be exactly what the
 * request named, /mcp, /api or the one artifact the directory confirmed. A client that named no
 * resource gets /mcp, the server's default. An `unknown` name is refused even when the library
 * would map it to /mcp, as it does `/mcp?mode=x`, because the token endpoint would refuse it.
 */
function approvedFor(
  origin: string,
  asked: Named | "unknown",
  selected: string | undefined,
): Exclude<Named, { kind: "none" }> | undefined {
  if (asked === "unknown") return undefined;
  if (asked.kind === "artifact") return selected === asked.url ? asked : undefined;
  if (asked.kind === "api") return selected === apiResource(origin) ? asked : undefined;
  return selected === authoringResource(origin) ? { kind: "authoring" } : undefined;
}

function serverFor(
  origin: string,
  env: Env,
  resource: Named | "unknown",
): Promise<OAuthAuthorizationServer<Env>> {
  return authorizationServer(
    origin,
    env,
    resource !== "unknown" && resource.kind === "artifact" ? resource.url : undefined,
  );
}

/** The Worker's own context: Hono types it as its narrower ExecutionContext, which it is at runtime. */
function executionContext(c: Context<HostEnv>): ExecutionContext {
  return c.executionCtx as ExecutionContext;
}

/** An OAuth error from the token endpoint, as RFC 6749 §5.2 shapes it. */
function tokenError(code: string, description: string, status = 400): Response {
  return Response.json({ error: code, error_description: description }, { status });
}

/** The most a token request may weigh: its fields, and a client assertion at most. */
const tokenBytes = 64 * 1024;
/** The most a consent form may weigh: four short fields and a decision. */
const consentBytes = 16 * 1024;

oauth.get("/.well-known/oauth-authorization-server", async (c) =>
  (await authorizationServer(new URL(c.req.url).origin, c.env)).fetch(
    c.req.raw,
    c.env,
    executionContext(c),
  ),
);

/**
 * The token endpoint. A code or refresh request must name its resource, as MCP's authorization
 * spec requires of clients: the library fixes its resource registry when built, so the server here
 * can know an artifact's resource only from the request itself. Nothing is looked up
 * before the library has authenticated the client: a well-formed artifact resource builds a server
 * that knows it, and the grant decides. A grant for an artifact's resource exists only once consent
 * confirmed the artifact for its person, so an unknown one is refused like any resource that does
 * not match its grant, and whether it exists is not told.
 */
oauth.all(tokenPath, async (c) => {
  const origin = new URL(c.req.url).origin;
  if (c.req.method !== "POST")
    return (await authorizationServer(origin, c.env)).fetch(c.req.raw, c.env, executionContext(c));
  const read = await readBounded(c.req.raw, tokenBytes);
  if (!read.ok)
    return tokenError("invalid_request", `A token request is at most ${tokenBytes} bytes.`, 413);
  const request = withBody(c.req.raw, read.value);
  // Decoded exactly as the library decodes it, so both read the same grant_type and resource.
  const form = await formFields(request, read.value);
  const grantType = form?.get("grant_type");
  // Anything else, revocation or a body the library refuses, goes to the server that knows /mcp.
  if (form === undefined || (grantType !== "authorization_code" && grantType !== "refresh_token"))
    return (await authorizationServer(origin, c.env)).fetch(request, c.env, executionContext(c));
  const value = form.get("resource");
  if (typeof value !== "string")
    return tokenError(
      "invalid_target",
      "Send resource, the URL of the resource this token is for, as MCP's authorization spec requires.",
    );
  const resource = resourceOf(origin, value);
  if (resource === undefined)
    return tokenError("invalid_target", "The resource is not a resource on this host.");
  const server = await authorizationServer(
    origin,
    c.env,
    resource.kind === "artifact" ? resource.url : undefined,
  );
  return server.fetch(request, c.env, executionContext(c));
});

const frameHeaders = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
};

/** A sign-in that stops here: shown on this host's page, never sent to an unverified redirect. */
function stopped(
  c: Context<HostEnv>,
  status: 400 | 401 | 403,
  title: string,
  body: readonly string[],
  actorLabel?: string,
): Response {
  return c.html(renderConsentErrorPage({ title, body, actorLabel }), status, frameHeaders);
}

const startAgain = "Start signing in again from the app.";

/**
 * Renders a failure of the library's request checks: back to the client when it says that is safe,
 * otherwise on this host's page. Anything else is a bug or an outage, and surfaces as a 500.
 */
async function refused(c: Context<HostEnv>, error: unknown, actor: ActorRecord): Promise<Response> {
  const { AuthorizationError, CimdFetchError } = await oauthLibrary();
  if (error instanceof AuthorizationError && error.redirectTo !== undefined)
    return c.redirect(error.redirectTo, 302);
  if (error instanceof CimdFetchError)
    return stopped(
      c,
      400,
      "This app couldn’t be checked",
      [
        "Bricole couldn’t read the description the app publishes about itself, so it can’t say who is asking.",
        "Try again in a minute. If it keeps happening, the app may be misconfigured.",
      ],
      actor.label,
    );
  if (error instanceof AuthorizationError)
    return stopped(
      c,
      400,
      "This sign-in can’t continue",
      [`The app’s request was refused: ${error.description}`, startAgain],
      actor.label,
    );
  throw error;
}

oauth.get(authorizePath, async (c) => {
  const url = new URL(c.req.url);
  const signedIn = await sessionActor(c);
  // The host's sign-in provider (Access, email codes or OIDC) stays the only place a person proves
  // who they are: a first sign-in creates the actor there, as every other sign-in does, and comes
  // back here.
  if (signedIn === undefined)
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`, 303);
  const { actor } = signedIn;
  const resource = await named(c.env, url.origin, c.req.query("resource"), actor.id);
  // An unknown artifact builds a server that does not know it, so the library refuses the request
  // as invalid_target, back to the client once its redirect is verified.
  const oauthApi = (await serverFor(url.origin, c.env, resource)).getOAuthApi(c.env);
  let request: AuthRequest;
  try {
    request = await oauthApi.parseAuthRequest(c.req.raw);
  } catch (error) {
    return refused(c, error, actor);
  }
  const confirmed = approvedFor(url.origin, resource, request.resource);
  // The client and its redirect are verified by now, so the refusal goes back to it.
  if (confirmed === undefined)
    return c.redirect(
      (await oauthLibrary()).authorizationErrorRedirect(request, "invalid_target"),
      302,
    );
  let details;
  try {
    details = await oauthApi.describeConsent(request);
  } catch (error) {
    return refused(c, error, actor);
  }
  const consent = await oauthApi.beginConsent(request);
  const page = renderConsentPage({
    app: clientName(
      details.clientId,
      details.clientDomain,
      details.clientName,
      await directory(c.env).cliClient(),
    ),
    actorLabel: actor.label,
    admin: isAdmin(actor),
    host: url.host,
    ...(confirmed.kind === "artifact" ? { artifact: confirmed.artifact } : {}),
    scopes: grantedScopes(details.scope),
    redirectHost: details.redirectHost,
    redirectIsLoopback: details.redirectIsLoopback,
    form: {
      action: authorizePath,
      handle: consent.handle,
      actor: actor.id,
      csrf: (await csrfToken(c)) ?? "",
    },
  });
  const headers = new Headers(consent.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  return new Response(page, { status: 200, headers });
});

/** How long a request waits for another request's creation of the CLI client before a 503. */
const cliClientWaitMs = 5_000;
const cliClientPollMs = 200;

/**
 * The host's own public client for its CLI, answered from the directory. Until one is recorded,
 * the directory hands one request a lease: that request creates the client in the library's store
 * and records its ID under the lease, while the others wait for the ID, and answer 503 if it is
 * slow to come. A creation interrupted after the store wrote its client leaves that one client
 * unused, and its lease is taken over a minute later. A recorded client is never replaced, even
 * when the store does not show it yet: a store read at another location can lag, and a replacement
 * would strand every sign-in made with the first.
 */
oauth.get(cliClientPath, async (c) => {
  const store = directory(c.env);
  const deadline = Date.now() + cliClientWaitMs;
  for (;;) {
    const claim = await store.claimCliClient();
    if (claim.kind === "recorded") return c.json(CliClient.parse({ client_id: claim.clientId }));
    if (claim.kind === "lease") {
      const oauthApi = (await authorizationServer(new URL(c.req.url).origin, c.env)).getOAuthApi(
        c.env,
      );
      const created = await oauthApi.createClient({
        redirectUris: [cliRedirectUri],
        tokenEndpointAuthMethod: "none",
        clientName: cliClientLabel,
      });
      const recorded = await store.recordCliClient(claim.lease, created.clientId);
      if (recorded !== undefined) return c.json(CliClient.parse({ client_id: recorded }));
    }
    if (Date.now() >= deadline)
      return errorResponse(
        "unavailable",
        "This host is still setting up its sign-in for bricole. Try again in a few seconds.",
        {},
        { "Retry-After": "5" },
      );
    await scheduler.wait(cliClientPollMs);
  }
});

/**
 * Every scope the client asked for that Bricole knows: Allow has no per-scope ticks.
 * A client that asked for none gets every scope, as the 401 challenge advertised.
 */
function grantedScopes(requested: readonly string[]): Scope[] {
  return requested.length === 0 ? [...Scope.options] : knownScopes(requested);
}

/** Whether two strings are equal, compared in constant time. */
function sameSecret(sent: string, expected: string): boolean {
  const a = new TextEncoder().encode(sent);
  const b = new TextEncoder().encode(expected);
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

oauth.post(authorizePath, async (c) => {
  const url = new URL(c.req.url);
  // The session is authenticated again, before the form is read, and must be the one the page
  // was shown to. recordConnection checks it is still live in the insert's own transaction.
  const signedIn = await sessionActor(c);
  if (signedIn === undefined) return signedOutPage(c);
  const { actor } = signedIn;
  const read = await readBounded(c.req.raw, consentBytes);
  const form = read.ok ? await formFields(c.req.raw, read.value) : undefined;
  if (form === undefined)
    return stopped(c, 400, "This sign-in can’t continue", [startAgain], actor.label);
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };
  const expected = await csrfToken(c);
  if (
    c.req.header("Origin") !== url.origin ||
    expected === undefined ||
    !sameSecret(field("csrf"), expected) ||
    field("actor") !== actor.id
  )
    return stopped(
      c,
      403,
      "This approval wasn’t accepted",
      [
        "It came from a page shown to someone else, or not from this site, so nothing was approved.",
        startAgain,
      ],
      actor.label,
    );
  const handle = field("handle");
  // Answering a consent needs no resource: the request it answers, resource included, comes back
  // from the library's storage, never from the form, so no field of the form can spend a handle
  // that the browser's own answer would have used.
  const oauthApi = (await authorizationServer(url.origin, c.env)).getOAuthApi(c.env);
  // The library checks the handle against this browser's transaction cookie and consumes it
  // first, so a forged or cookie-less answer spends nothing and records nothing. Its consume is a
  // KV read then a delete, so two answers sent at once could both pass it; the directory then takes
  // the one decision on the handle in a single transaction, and only that answer goes on to deny or
  // to record a connection.
  const decided = async () => directory(c.env).decideConsent(await credentialDigest(handle));
  if (field("decision") !== "allow") {
    let denied;
    try {
      denied = await oauthApi.denyConsent(c.req.raw, handle);
    } catch (error) {
      return expiredOr(c, error, actor);
    }
    if (!(await decided())) return expiredPage(c, actor);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  let approved;
  try {
    approved = await oauthApi.approveConsent(c.req.raw, handle);
  } catch (error) {
    return expiredOr(c, error, actor);
  }
  if (!(await decided())) return expiredPage(c, actor);
  const { request } = approved;
  // The stored request's resource, checked again for this person now: an artifact they no longer
  // hold a role on gets no connection.
  const resource = await named(c.env, url.origin, request.resource, actor.id);
  if (
    approvedFor(url.origin, resource, request.resource) === undefined ||
    request.resource === undefined
  )
    return stopped(c, 400, "This sign-in can’t continue", [startAgain], actor.label);
  const completing = (await serverFor(url.origin, c.env, resource)).getOAuthApi(c.env);
  const details = await completing.describeConsent(request);
  const scopes = grantedScopes(request.scope);
  const connection = await directory(c.env).recordConnection({
    actor: actor.id,
    clientId: details.clientId,
    clientDomain: details.clientDomain,
    clientName: details.clientName,
    redirectHost: details.redirectHost,
    scopes,
    resource: request.resource,
    ...(resource !== "unknown" && resource.kind === "artifact"
      ? { artifact: resource.id, admitted: resource.admitted }
      : {}),
    session: signedIn.session,
    managedGoogle: c.env.MANAGED_GOOGLE_HOST === true,
  });
  if (!connection.ok) {
    if (connection.error.error === "not-member")
      return stopped(c, 400, "This sign-in can’t continue", [startAgain], actor.label);
    // Disabled after the session was read above: the directory refused in the same transaction
    // as the insert, so no connection exists.
    if (connection.error.error === "disabled")
      return stopped(c, 403, "Access to this site is turned off", [
        "Your access was turned off while you were approving, so nothing was approved.",
        "Ask the person who runs this site if you think this is a mistake.",
      ]);
    // The session ended after it was read above, by a sign-out or a disable, even one an enable
    // has since undone: the approval it carried is void.
    if (connection.error.error === "credential-ended") return signedOutPage(c);
    throw new Error("a signed-in actor has no directory row");
  }
  const props: TokenProps = { actor: actor.id, connection: connection.value };
  const { redirectTo } = await completing.completeAuthorization({
    request,
    userId: actor.id,
    metadata: { connection: connection.value },
    scope: scopes,
    props,
    // Two laptops, or Claude on the web and Claude Code, hold separate connections.
    revokeExistingGrants: false,
  });
  const headers = new Headers(approved.headers);
  headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers });
});

function signedOutPage(c: Context<HostEnv>): Response {
  return stopped(c, 401, "You’re signed out", [
    "Your session ended before you answered, so nothing was approved.",
    startAgain,
  ]);
}

/** The handle was missing, used, expired or from another browser: say so and start again. */
async function expiredOr(
  c: Context<HostEnv>,
  error: unknown,
  actor: ActorRecord,
): Promise<Response> {
  const { AuthorizationError } = await oauthLibrary();
  if (!(error instanceof AuthorizationError)) throw error;
  return expiredPage(c, actor);
}

function expiredPage(c: Context<HostEnv>, actor: ActorRecord): Response {
  return stopped(
    c,
    400,
    "This approval page has expired",
    [
      "It was already answered, it’s more than ten minutes old, or it was opened in another browser. Nothing was approved.",
      startAgain,
    ],
    actor.label,
  );
}
