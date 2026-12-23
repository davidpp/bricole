import type { ActorId, Result } from "@bricole/protocol";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { secretPattern } from "../../domain/secret";
import type { ActorRecord, CredentialDigest } from "../../object/directory/rpc";
import type { ActorDisabled, NoSuchActor } from "../../object/directory/tokens";
import { credentialDigest, randomSecret } from "./secret";
import { directory } from "./store";

// `__Host-`: a browser accepts it only from this host, Secure, with Path=/ and no Domain, so no
// artifact origin on a sibling hostname can set a cookie that shadows it.
const cookieName = "__Host-bricole_session";

/** The session secret the browser sent, or undefined when it sent none that could be one. */
export function sessionSecret(c: Context): string | undefined {
  const value = getCookie(c, cookieName);
  return value !== undefined && secretPattern.test(value) ? value : undefined;
}

/** A live browser session: its actor, and its digest, which a write checks again in its transaction. */
export type SignedIn = { readonly actor: ActorRecord; readonly session: CredentialDigest };

/**
 * The browser session's live actor, asked of the directory every time. Only the cookie counts: an
 * `Authorization` header is not read here, so a route that takes this alone takes no bearer.
 */
export async function sessionActor(c: Context<{ Bindings: Env }>): Promise<SignedIn | undefined> {
  const secret = sessionSecret(c);
  if (secret === undefined) return undefined;
  const session = await credentialDigest(secret);
  const actor = await directory(c.env).actorForSession(session);
  return actor && { actor, session };
}

/** What starting a session answers: the actor, or why the directory started none. */
export type SessionStart = Result<ActorRecord, NoSuchActor | ActorDisabled>;

/**
 * Starts a session for an existing, enabled actor and sets its cookie on the response. The cookie
 * holds a random secret; the directory stores only its digest. A disabled actor gets no session
 * and no cookie.
 */
export async function startSession(
  c: Context<{ Bindings: Env }>,
  actor: ActorId,
  expiresAt: Date,
  verifiedEmail?: string,
  managedOwner = false,
): Promise<SessionStart> {
  const secret = randomSecret();
  const started = await directory(c.env).startSession(
    actor,
    await credentialDigest(secret),
    expiresAt,
    verifiedEmail,
    managedOwner,
  );
  if (!started.ok) return started;
  setSessionCookie(c, secret, expiresAt);
  return started;
}

/** Keep the cookie for a retry if the directory can't confirm the deletion. */
export async function endSession(c: Context<{ Bindings: Env }>): Promise<void> {
  const secret = sessionSecret(c);
  if (secret) await directory(c.env).endSession(await credentialDigest(secret));
  setSessionCookie(c, "", new Date(0));
}

export function setSessionCookie(
  c: Context<{ Bindings: Env }>,
  secret: string,
  expiresAt: Date,
): void {
  setCookie(c, cookieName, secret, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
  });
}
