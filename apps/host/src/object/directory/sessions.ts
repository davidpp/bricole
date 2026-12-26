import type { ActorId, Result } from "@bricole/protocol";
import { selectActor } from "./actor-read";
import { bootstrapAdmin } from "./actors";
import { selectSessionActor } from "./credential-read";
import { deleteExpiredSessions, extendConnections, insertSession } from "./credential-write";
import { isDisabled, toActor } from "./decode";
import type { ActorRecord, CredentialDigest } from "./rpc";
import type { ActorDisabled, NoSuchActor } from "./tokens";

// Browser sessions on the host's origin, stored as digests of the cookie value.

/** Starts a session for an existing actor; a disabled one gets none. */
export function startSession(
  storage: DurableObjectStorage,
  actor: ActorId,
  digest: CredentialDigest,
  expiresAt: Date,
  verifiedEmail?: string,
  managedOwner = false,
): Result<ActorRecord, NoSuchActor | ActorDisabled> {
  const { sql } = storage;
  return storage.transactionSync((): Result<ActorRecord, NoSuchActor | ActorDisabled> => {
    const row = selectActor(sql, actor);
    const record = toActor(row);
    if (row === undefined || record === undefined)
      return { ok: false, error: { error: "not-found" } };
    if (isDisabled(row)) return { ok: false, error: { error: "disabled" } };
    const signedInAt = new Date();
    const now = signedInAt.toISOString();
    // Sign-ins are rare next to reads, so pruning here keeps the table bounded without an alarm.
    deleteExpiredSessions(sql, now);
    const end = expiresAt.toISOString();
    insertSession(sql, digest, actor, now, end, verifiedEmail);
    extendConnections(sql, actor, signedInAt);
    // Only the first live owner session can close setup. A later demotion must stick.
    const claimed = managedOwner && end > now ? bootstrapAdmin(storage, actor, now) : undefined;
    return { ok: true, value: claimed ?? record };
  });
}

/** A missing or expired session needs no special handling on a retry. */
export function endSession(storage: DurableObjectStorage, digest: CredentialDigest): void {
  storage.sql.exec("DELETE FROM sessions WHERE digest = ?", digest);
}

export function actorForSession(
  storage: DurableObjectStorage,
  digest: CredentialDigest,
): ActorRecord | undefined {
  return toActor(selectSessionActor(storage.sql, digest, new Date().toISOString()));
}

/** Only a still-live session whose provider verified the email may claim an invitation for it. */
export function verifiedSessionEmail(
  storage: DurableObjectStorage,
  actor: ActorId,
  digest: CredentialDigest,
): string | undefined {
  const row = storage.sql
    .exec<{ email: string | null }>(
      "SELECT s.verified_email AS email FROM sessions s JOIN actors a ON s.actor = a.id WHERE s.actor = ? AND s.digest = ? AND s.expires_at > ? AND a.disabled_at IS NULL",
      actor,
      digest,
      new Date().toISOString(),
    )
    .next();
  return row.value?.email ?? undefined;
}
