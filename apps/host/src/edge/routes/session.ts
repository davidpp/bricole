import { googleSignIn } from "../shell/workspaces";
import { day } from "@bricole/protocol/constants";
import { ActorId } from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { HostEnv } from "../env";
import { accessConfig, accessKeys, accessSignIn, verifyAccessAssertion } from "../identity/access";
import { devSignInAllowed } from "../identity/dev-sign-in";
import { organizationHost } from "../identity/organization-policy";
import { signInProvider } from "../identity/provider";
import { startSession } from "../identity/session";
import { completeSignIn, signIn } from "../identity/sign-in";
import { renderSignedOutPage, renderSignInUnavailablePage, type SignedOut } from "../shell/notices";
import { acceptsHtml, bearerChallenge, errorResponse, invalidRequest } from "../respond";

export const session = new Hono<HostEnv>();

const devSessionLifetimeMs = day / 2;

/**
 * A same-origin path to return to after sign-in, or `fallback` when `next` is missing or could
 * leave the host: absolute URLs, `//host`, `/\host` and anything else that resolves off-origin.
 */
export function safeNext(next: string | undefined, fallback: string): string {
  // URL parsing drops tabs and newlines and reads a backslash as a slash, so "/\t/host" or
  // "/\\host" would resolve off-origin: refuse them before parsing.
  const sneaky = [...(next ?? "")].some((char) => char === "\\" || char.charCodeAt(0) < 0x20);
  if (next === undefined || !next.startsWith("/") || sneaky) return fallback;
  const base = "https://bricole.invalid";
  let target: URL;
  try {
    target = new URL(next, base);
  } catch {
    return fallback;
  }
  const path = target.pathname + target.search;
  // Dot segments can normalise "/.//host" into "//host", a protocol-relative URL: judge the
  // result, not only the input.
  return target.origin === base && !path.startsWith("//") ? path : fallback;
}

/** Where sign-in returns without a usable `next`: a browser to the home, any other client to the API. */
function returnTo(c: Context<HostEnv>): string {
  return safeNext(c.req.query("next"), acceptsHtml(c.req.header("Accept")) ? "/" : "/api");
}

/**
 * Why no session was started: Access answered and did not vouch for the browser, Access is the
 * provider but its settings are missing, or the host names no provider at all.
 */
type Failure = "rejected" | "access-unconfigured" | "no-provider";

/** The 401 for a sign-in that did not happen, saying what failed and what works on this host. */
function signedOut(c: Context<HostEnv>, failure: Failure): Response {
  const local = devSignInAllowed(c.env.DEV_SIGNIN, c.req.url, c.req.header("Host"));
  const state: SignedOut =
    failure === "rejected"
      ? {
          reason: "rejected",
          retryHref: `/auth/sign-in?next=${encodeURIComponent(returnTo(c))}`,
        }
      : { reason: local ? "local" : "unconfigured" };
  if (!acceptsHtml(c.req.header("Accept")))
    return errorResponse("unauthenticated", message(failure, local));
  return c.html(renderSignedOutPage(state), 401, bearerChallenge);
}

function message(failure: Failure, local: boolean): string {
  if (failure === "rejected")
    return "Cloudflare Access did not vouch for this request, so no session was started.";
  const missing =
    failure === "no-provider"
      ? "No sign-in provider is configured on this host (set SIGN_IN_PROVIDER to email, access or oidc)"
      : "Cloudflare Access is not configured on this host (ACCESS_TEAM_DOMAIN, ACCESS_AUD)";
  return local
    ? `${missing}, so no session was started. On this local host, sign in with /auth/dev?actor=act_…&next=<path>.`
    : `${missing}, so no session was started.`;
}

// Access answers again within seconds of an outage in practice; a minute keeps retries polite.
const retryAfter = { "Retry-After": "60" };

function signInUnavailable(c: Context<HostEnv>): Response {
  if (!acceptsHtml(c.req.header("Accept")))
    return errorResponse(
      "unavailable",
      "Sign-in could not be checked because Cloudflare Access's signing keys could not be fetched. No session was started. Try again in a minute.",
      {},
      retryAfter,
    );
  const retryHref = `/auth/sign-in?next=${encodeURIComponent(returnTo(c))}`;
  return c.html(renderSignInUnavailablePage({ retryHref }), 503, retryAfter);
}

/** Every browser enters here, including a delegated client returning to OAuth consent. */
session.get("/auth/sign-in", (c) => {
  c.header("Cache-Control", "no-store");
  if (c.env.MANAGED_GOOGLE_HOST && acceptsHtml(c.req.header("Accept"))) {
    return c.html(googleSignIn(c.env.HOST_DOMAIN, returnTo(c)));
  }
  const provider = signInProvider(c.env);
  if (provider === undefined) return signedOut(c, "no-provider");
  return c.redirect(`/auth/${provider}?next=${encodeURIComponent(returnTo(c))}`, 303);
});

/** Cloudflare Access has admitted the browser: link its identity to an actor and start a session. */
session.get("/auth/access", async (c) => {
  if (organizationHost(c.env) || signInProvider(c.env) !== "access")
    return errorResponse("not-found", "There is nothing here.");
  const config = accessConfig(c.env);
  const assertion = c.req.header("Cf-Access-Jwt-Assertion");
  const verified =
    config === undefined || assertion === undefined
      ? undefined
      : await verifyAccessAssertion(assertion, config, accessKeys(config));
  if (verified?.ok === false && verified.error.reason === "unavailable") {
    console.error(`Cloudflare Access signing keys unavailable: ${verified.error.detail}`);
    return signInUnavailable(c);
  }
  if (verified?.ok !== true)
    return signedOut(c, config === undefined ? "access-unconfigured" : "rejected");
  return completeSignIn(c, accessSignIn(verified.value, c.env), returnTo(c));
});

/**
 * Local development only: sign in as an existing actor, whichever provider the host
 * names. A 404 everywhere else.
 */
session.get("/auth/dev", async (c) => {
  if (
    organizationHost(c.env) ||
    !devSignInAllowed(c.env.DEV_SIGNIN, c.req.url, c.req.header("Host"))
  )
    return errorResponse("not-found", "There is nothing here.");
  const actor = ActorId.safeParse(c.req.query("actor"));
  if (!actor.success) return invalidRequest("Pass ?actor=act_… naming an existing actor.");
  return signIn(
    c,
    () => startSession(c, actor.data, new Date(Date.now() + devSessionLifetimeMs)),
    returnTo(c),
    () =>
      invalidRequest(
        `No actor ${actor.data} exists. Ask your host's operator to create one with bricole-operator admin actor add.`,
      ),
  );
});
