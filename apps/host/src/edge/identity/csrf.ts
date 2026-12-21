import type { Context } from "hono";
import { organizationHost } from "./organization-policy";
import { sessionActor, sessionSecret } from "./session";

const purpose = new TextEncoder().encode("bricole-csrf-v1");

/**
 * The CSRF token for a session: an HMAC of a fixed purpose keyed by the session secret. Only a
 * page served to that session can know it, the directory's digest of the secret cannot produce
 * it, and nothing is stored. A new session gets a new token.
 */
async function tokenFor(secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, purpose));
}

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** The token the reader page embeds for this request's session, or undefined without one. */
export async function csrfToken(c: Context): Promise<string | undefined> {
  const secret = sessionSecret(c);
  return secret === undefined ? undefined : base64url(await tokenFor(secret));
}

/**
 * Why a cookie-authenticated mutation is refused, or undefined when it may proceed: its `Origin`
 * must be this host's and its token, `X-Bricole-CSRF` unless a form's field is passed as `sent`,
 * the session's. A request without `Origin` is refused too, since a browser sends one on every
 * cross-origin and same-origin POST and PUT. The token is compared in constant time. Form routes ask
 * this once the body has arrived, so on an organization's workspace it also asks whether the session
 * still stands: a body sent slowly must not carry a change past the session's end.
 */
export async function csrfRefusal(
  c: Context,
  sent: string = c.req.header("X-Bricole-CSRF") ?? "",
): Promise<"origin" | "token" | undefined> {
  if (c.req.header("Origin") !== new URL(c.req.url).origin) return "origin";
  const refusal = await csrfTokenRefusal(c, sent);
  if (refusal !== undefined || !organizationHost(c.env)) return refusal;
  return (await sessionActor(c)) === undefined ? "token" : undefined;
}

/**
 * The token half of csrfRefusal alone, for a same-origin read, on which a browser may send no
 * Origin: "token" unless `sent` is this request's session's token.
 */
export async function csrfTokenRefusal(
  c: Context,
  sent: string = c.req.header("X-Bricole-CSRF") ?? "",
): Promise<"token" | undefined> {
  const expected = await csrfToken(c);
  const sentBytes = new TextEncoder().encode(sent);
  if (expected === undefined) return "token";
  const want = new TextEncoder().encode(expected);
  return sentBytes.byteLength === want.byteLength && crypto.subtle.timingSafeEqual(sentBytes, want)
    ? undefined
    : "token";
}
