import type { ActorId, ArtifactId, TokenId } from "@bricole/protocol";
import { day } from "@bricole/protocol/constants";

// Only digests are written: a bearer token or session cookie never enters storage.

/** On managed Google hosts, a service token ends a day after it is issued. */
export function serviceTokenEnd(issuedAt: Date, managedGoogle: boolean): string | null {
  return managedGoogle ? new Date(issuedAt.getTime() + day).toISOString() : null;
}

/**
 * On managed Google hosts, a connection ends 30 days after its person approved it or last signed
 * in. Google does not tell the host when it suspends an account, so this bounds how long that
 * account's agents keep working when nobody disables the actor here.
 */
export function connectionEnd(provenAt: Date, managedGoogle: boolean): string | null {
  return managedGoogle ? new Date(provenAt.getTime() + 30 * day).toISOString() : null;
}

/**
 * A sign-in moves the end of the actor's live connections that have one. An ended or revoked
 * connection stays so, and one without an end keeps none.
 */
export function extendConnections(sql: SqlStorage, actor: ActorId, signedInAt: Date): void {
  sql.exec(
    `UPDATE connections SET expires_at = ?1
     WHERE actor = ?2 AND revoked_at IS NULL AND expires_at > ?3 AND expires_at < ?1`,
    connectionEnd(signedInAt, true),
    actor,
    signedInAt.toISOString(),
  );
}

export function insertAgentToken(
  sql: SqlStorage,
  id: TokenId,
  digest: string,
  actor: ActorId,
  issuedAt: string,
  expiresAt: string | null,
): void {
  sql.exec(
    "INSERT INTO agent_tokens (id, digest, actor, issued_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    id,
    digest,
    actor,
    issuedAt,
    expiresAt,
  );
}

/**
 * Revokes `actor`'s token `id` unless it already is, and returns `{id, issued_at, revoked_at}`, or
 * undefined when no live token of that actor has the ID. The row stays, so the actor keeps its kind.
 */
export function revokeAgentToken(
  sql: SqlStorage,
  id: TokenId,
  actor: ActorId,
  revokedAt: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      `UPDATE agent_tokens SET revoked_at = ?1
       WHERE id = ?2 AND actor = ?3 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?1)
       RETURNING id, issued_at, revoked_at`,
      revokedAt,
      id,
      actor,
    )
    .next();
  return row.done ? undefined : row.value;
}

export function insertSession(
  sql: SqlStorage,
  digest: string,
  actor: ActorId,
  createdAt: string,
  expiresAt: string,
  verifiedEmail?: string,
): void {
  sql.exec(
    "INSERT INTO sessions (digest, actor, created_at, expires_at, verified_email) VALUES (?, ?, ?, ?, ?)",
    digest,
    actor,
    createdAt,
    expiresAt,
    verifiedEmail ?? null,
  );
}

export function deleteExpiredSessions(sql: SqlStorage, now: string): void {
  sql.exec("DELETE FROM sessions WHERE expires_at <= ?", now);
}

export function insertEntryTicket(
  sql: SqlStorage,
  ticket: {
    readonly digest: string;
    readonly actor: ActorId;
    readonly artifact: ArtifactId;
    readonly session: string;
  },
  expiresAt: string,
): void {
  sql.exec(
    "INSERT INTO entry_tickets (digest, actor, artifact, session, expires_at) VALUES (?, ?, ?, ?, ?)",
    ticket.digest,
    ticket.actor,
    ticket.artifact,
    ticket.session,
    expiresAt,
  );
}

/** Spends a ticket: a second redemption finds it used. */
export function markTicketUsed(sql: SqlStorage, digest: string, usedAt: string): void {
  sql.exec("UPDATE entry_tickets SET used_at = ? WHERE digest = ?", usedAt, digest);
}

/** Tickets live 60 seconds, so any past their expiry, used or not, can go. */
export function deleteExpiredTickets(sql: SqlStorage, now: string): void {
  sql.exec("DELETE FROM entry_tickets WHERE expires_at <= ?", now);
}

export function insertArtifactSession(
  sql: SqlStorage,
  session: {
    readonly digest: string;
    readonly actor: ActorId;
    readonly artifact: ArtifactId;
    readonly parent: string;
  },
  createdAt: string,
  expiresAt: string,
): void {
  sql.exec(
    `INSERT INTO artifact_sessions (digest, actor, artifact, session, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    session.digest,
    session.actor,
    session.artifact,
    session.parent,
    createdAt,
    expiresAt,
  );
}

/** Artifact cookies past their expiry, which is their parent session's, can go. */
export function deleteExpiredArtifactSessions(sql: SqlStorage, now: string): void {
  sql.exec("DELETE FROM artifact_sessions WHERE expires_at <= ?", now);
}
