import type { ArtifactId } from "@bricole/protocol";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { secretPattern } from "../../domain/secret";
import type { ArtifactSession } from "../../object/directory/artifact-sessions";
import type { ActorCaller } from "../../object/rpc";
import { credentialDigest, randomSecret } from "./secret";
import { directory } from "./store";

// The artifact cookie: the one credential an artifact's origin takes, set by
// /__bricole/enter for the actor an entry ticket names. Its value is random and the directory keeps
// only its digest, bound to the actor, the artifact and the parent session, which it never outlives.
// It never reaches app code: forward.ts passes app_ cookies only.

const cookieName = "__Host-bricole_artifact";

/** A live artifact cookie on this origin, as the routes that take it use it. */
export type ArtifactCookie = ArtifactSession & {
  readonly caller: ActorCaller;
  /** What the event stream remembers to check the cookie again before each delivery. */
  readonly digest: string;
};

/**
 * The live actor of the artifact cookie on `artifact`'s origin, asked of the directory every time,
 * or undefined when the request carries none or it ended.
 */
export async function authenticateArtifactCookie(
  c: Context<{ Bindings: Env }>,
  artifact: ArtifactId,
): Promise<ArtifactCookie | undefined> {
  const value = getCookie(c, cookieName);
  if (value === undefined || !secretPattern.test(value)) return undefined;
  const digest = await credentialDigest(value);
  const session = await directory(c.env).actorForArtifactSession(digest, artifact);
  return (
    session && {
      ...session,
      digest,
      caller: {
        actor: session.actor.id,
        credential: { kind: "session" },
        attested: { kind: "session" },
      },
    }
  );
}

/** Whether the request carried an artifact cookie at all, live or not. */
export function sentArtifactCookie(c: Context): boolean {
  return getCookie(c, cookieName) !== undefined;
}

/**
 * Spends an entry ticket for `artifact` and sets the artifact cookie for its actor, expiring with
 * the parent session. False when the ticket is unknown, spent, expired or for another artifact, or
 * its session ended: the entry has to run again.
 */
export async function enterWithTicket(
  c: Context<{ Bindings: Env }>,
  ticket: string,
  artifact: ArtifactId,
): Promise<boolean> {
  if (!secretPattern.test(ticket)) return false;
  const store = directory(c.env);
  const redeemed = await store.redeemEntryTicket(await credentialDigest(ticket), artifact);
  if (!redeemed.ok) return false;
  const secret = randomSecret();
  const started = await store.startArtifactSession({
    digest: await credentialDigest(secret),
    actor: redeemed.value.actor,
    artifact,
    parent: redeemed.value.session,
  });
  if (!started.ok) return false;
  setCookie(c, cookieName, secret, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    expires: new Date(started.value.expiresAt),
  });
  return true;
}
