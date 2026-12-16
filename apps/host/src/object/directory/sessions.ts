import type { ActorId, Result } from "@bricole/protocol";
import { selectActor } from "./actor-read";
import { selectSessionActor } from "./credential-read";
import { deleteExpiredSessions, insertSession } from "./credential-write";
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
): Result<ActorRecord, NoSuchActor | ActorDisabled> {
  const { sql } = storage;
  return storage.transactionSync((): Result<ActorRecord, NoSuchActor | ActorDisabled> => {
    const row = selectActor(sql, actor);
    const record = toActor(row);
    if (row === undefined || record === undefined)
      return { ok: false, error: { error: "not-found" } };
    if (isDisabled(row)) return { ok: false, error: { error: "disabled" } };
    const now = new Date().toISOString();
    // Sign-ins are rare next to reads, so pruning here keeps the table bounded without an alarm.
    deleteExpiredSessions(sql, now);
    insertSession(sql, digest, actor, now, expiresAt.toISOString(), verifiedEmail);
    return { ok: true, value: record };
  });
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
