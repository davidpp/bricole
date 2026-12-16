import type { ActorId, ArtifactId, Result } from "@bricole/protocol";
import { selectArtifactSessionActor, selectLiveSession } from "./credential-read";
import { deleteExpiredArtifactSessions, insertArtifactSession } from "./credential-write";
import { toActor } from "./decode";
import type { NoTicket } from "./entry-tickets";
import type { ActorRecord, CredentialDigest } from "./rpc";

// The artifact cookie's sessions, bound to one artifact and to their parent session,
// which they never outlive: each expires with it, and each lookup also checks that it is alive.

/** A live artifact cookie: who it is, and when it ends at the latest. */
export type ArtifactSession = { readonly actor: ActorRecord; readonly expiresAt: string };

/**
 * Records an artifact cookie's digest for the actor of a live parent session, expiring with it,
 * and answers that expiry for the cookie's own.
 */
export function startArtifactSession(
  storage: DurableObjectStorage,
  session: {
    readonly digest: CredentialDigest;
    readonly actor: ActorId;
    readonly artifact: ArtifactId;
    readonly parent: CredentialDigest;
  },
): Result<{ readonly expiresAt: string }, NoTicket> {
  const { sql } = storage;
  return storage.transactionSync((): Result<{ readonly expiresAt: string }, NoTicket> => {
    const now = new Date().toISOString();
    const parent = selectLiveSession(sql, session.parent, session.actor, now);
    const expiresAt = parent?.["expires_at"];
    if (typeof expiresAt !== "string") return { ok: false, error: { error: "not-found" } };
    // Each entry starts one, so pruning here keeps the table bounded without an alarm.
    deleteExpiredArtifactSessions(sql, now);
    insertArtifactSession(sql, session, now, expiresAt);
    return { ok: true, value: { expiresAt } };
  });
}

/**
 * The live actor of an artifact cookie on `artifact`, with its expiry, or undefined once it or its
 * parent session ended. Asked on every request and before every event delivery; nothing is cached.
 */
export function actorForArtifactSession(
  storage: DurableObjectStorage,
  digest: CredentialDigest,
  artifact: ArtifactId,
): ArtifactSession | undefined {
  const row = selectArtifactSessionActor(storage.sql, digest, artifact, new Date().toISOString());
  const actor = toActor(row);
  const expiresAt = row?.["expires_at"];
  if (actor === undefined || typeof expiresAt !== "string") return undefined;
  return { actor, expiresAt };
}
