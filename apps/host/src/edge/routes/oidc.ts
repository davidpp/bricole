import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { tenantOidc } from "../../hosting/broker";
import type { HostEnv } from "../env";
import { emailService } from "../identity/email";
import { organizationHost } from "../identity/organization-policy";
import { signInProvider } from "../identity/provider";
import { completeSignIn } from "../identity/sign-in";
import { acceptsHtml, errorResponse } from "../respond";
import { renderConsentErrorPage } from "../shell/consent";
import { safeNext } from "./session";

/**
 * Sign-in through the operator's OIDC provider. The identity Worker runs Better Auth
 * on this host's origin and the browser only ever reaches the host: `GET /auth/oidc` asks the
 * Worker for the IdP's authorization URL, and the IdP returns to `GET /auth/oidc/callback/oidc`,
 * which the host relays. Between the two, one short-lived cookie holds the return path and Better
 * Auth's state cookie, which its callback refuses to run without.
 */
export const oidcRoutes = new Hono<HostEnv>();

const flowCookie = "__Host-bricole_oidc";
const flowCookieOptions = {
  path: "/",
  secure: true,
  httpOnly: true,
  // Lax, so the IdP's top-level GET back to the callback carries it.
  sameSite: "Lax",
} as const;

/** Room for the cookie's value once its name and attributes take theirs. */
const flowCookieBytes = 3800;

oidcRoutes.use("*", async (c, next) => {
  // An organization signs people in on routes of its own: this flow would link them by its rules.
  if (organizationHost(c.env) || signInProvider(c.env) !== "oidc")
    return errorResponse("not-found", "There is nothing here.");
  if (c.env.MANAGED_GOOGLE_HOST === true) return tenantOidc(c);
  c.header("Referrer-Policy", "no-referrer");
  return next();
});

// Better Auth allows three starts from one address in ten seconds.
const retryAfter = { "Retry-After": "60" };

function ip(c: Context<HostEnv>): string {
  return c.req.header("CF-Connecting-IP") ?? "127.0.0.1";
}

function failed(
  c: Context<HostEnv>,
  status: 400 | 503,
  message: string,
  body: readonly string[],
  headers: Record<string, string> = {},
): Response {
  // Through the context, unlike errorResponse, so the flow cookie's removal is sent too.
  if (!acceptsHtml(c.req.header("Accept")))
    return c.json(
      { error: status === 400 ? "invalid-request" : "unavailable", message },
      status,
      headers,
    );
  return c.html(
    renderConsentErrorPage({ title: "Sign-in didn’t go through", body }),
    status,
    headers,
  );
}

function unavailable(c: Context<HostEnv>): Response {
  return failed(c, 503, "OIDC sign-in is unavailable on this host. No session was started.", [
    "This site couldn’t reach its sign-in provider, so you weren’t signed in.",
    "Try again in a minute.",
  ]);
}

oidcRoutes.get("/", async (c) => {
  const service = emailService(c.env);
  if (!service) return unavailable(c);
  const next = safeNext(c.req.query("next"), "/");
  let started;
  try {
    started = await service.startOidc(ip(c));
  } catch (error) {
    console.error("the identity Worker could not start an OIDC sign-in", error);
    return unavailable(c);
  }
  if (started.status === 429)
    return failed(
      c,
      503,
      "Too many sign-in attempts from this address. No session was started. Try again in a minute.",
      [
        "There were too many sign-in attempts from your network, so this one didn’t start.",
        "Try again in a minute.",
      ],
      retryAfter,
    );
  const { url, state } = started;
  if (started.status !== 200 || !url || !state) return unavailable(c);
  // A browser drops a cookie over 4,096 bytes, and the sign-in with it: a return path that long
  // gives way to the home page instead.
  const flow = (path: string) => new URLSearchParams({ next: path, state }).toString();
  const value = encodeURIComponent(flow(next)).length <= flowCookieBytes ? flow(next) : flow("/");
  setCookie(c, flowCookie, value, { ...flowCookieOptions, maxAge: 600 });
  return c.redirect(url, 302);
});

oidcRoutes.get("/callback/oidc", async (c) => {
  const service = emailService(c.env);
  if (!service) return unavailable(c);
  const saved = new URLSearchParams(getCookie(c, flowCookie) ?? "");
  // Signed in or not, this flow is over: the next attempt starts from /auth/oidc again.
  deleteCookie(c, flowCookie, flowCookieOptions);
  const state = saved.get("state");
  if (!state)
    return failed(
      c,
      400,
      "This sign-in expired or began in another browser. No session was started.",
      [
        "This sign-in took too long or began in another browser, so you weren’t signed in.",
        "Go back to the page you were on and sign in again.",
      ],
    );
  let proof;
  try {
    proof = await service.finishOidc(new URL(c.req.url).search, state, ip(c));
  } catch (error) {
    console.error("the identity Worker could not finish an OIDC sign-in", error);
    return unavailable(c);
  }
  if (proof.status !== 200) {
    // Better Auth's code, which may echo the IdP's own `error` parameter: named only when it is one.
    const code = /^[a-z0-9_]{1,64}$/.test(proof.error) ? proof.error : "invalid";
    console.warn(`OIDC sign-in refused: ${code}`);
    if (proof.status === 503) return unavailable(c);
    return failed(
      c,
      400,
      `The sign-in provider's answer was refused (${code}). No session was started.`,
      [
        "Your sign-in provider’s answer couldn’t be verified, so you weren’t signed in.",
        "Go back to the page you were on and sign in again.",
      ],
    );
  }
  return completeSignIn(
    c,
    {
      issuer: proof.issuer,
      subject: proof.subject,
      email: proof.email,
      emailVerified: proof.emailVerified,
      // An ID token's expiry bounds the token, not the person's session at the IdP.
      expiresAt: undefined,
    },
    safeNext(saved.get("next") ?? undefined, "/"),
  );
});
