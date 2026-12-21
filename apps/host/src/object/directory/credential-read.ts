import type { ActorId, ArtifactId } from "@bricole/protocol";

// Credentials are looked up by the SHA-256 digest the edge computed. Rows come back as SQLite
// holds them, `{id, label, host_role}` of the credential's actor; decode.ts parses them. Every
// lookup that authenticates requires the actor not to be disabled.

/**
 * Binds the digest and now: the actor of a live token, while it is enabled, and the
 * token's own tok_ ID as `token`, which the event log names it by.
 */
export const tokenActor = `SELECT a.id, a.label, a.host_role, t.id AS token, t.expires_at FROM agent_tokens t
  JOIN actors a ON a.id = t.actor AND a.disabled_at IS NULL
  WHERE t.digest = ? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)`;

/** The actor of a token that has not been revoked: a revoked one stops at its next request. */
export function selectTokenActor(
  sql: SqlStorage,
  digest: string,
  now: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec(tokenActor, digest, now).next();
  return row.done ? undefined : row.value;
}

/** Binds digest, then now: the session's enabled actor while the session is unexpired. */
export const sessionActor = `SELECT a.id, a.label, a.host_role FROM sessions s
  JOIN actors a ON a.id = s.actor AND a.disabled_at IS NULL
  WHERE s.digest = ? AND s.expires_at > ?`;

/** The session's actor while `now` is before its expiry. Times are ISO 8601 UTC, so they sort. */
export function selectSessionActor(
  sql: SqlStorage,
  digest: string,
  now: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec(sessionActor, digest, now).next();
  return row.done ? undefined : row.value;
}

/** `{id, issued_at}` of each of `actor`'s live tokens, oldest first. */
export function selectLiveTokens(
  sql: SqlStorage,
  actor: ActorId,
  now: string,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      `SELECT id, issued_at FROM agent_tokens WHERE actor = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
       ORDER BY issued_at, id`,
      actor,
      now,
    )
    .toArray();
}

/**
 * `{actor, session}` of an entry ticket for `artifact` that is unused and unexpired, whose parent
 * session is still alive and whose actor is enabled. Binds digest, artifact, then now twice.
 */
export const redeemableTicket = `SELECT t.actor, t.session FROM entry_tickets t
  JOIN sessions s ON s.digest = t.session AND s.actor = t.actor
  JOIN actors a ON a.id = t.actor AND a.disabled_at IS NULL
  WHERE t.digest = ? AND t.artifact = ? AND t.used_at IS NULL AND t.expires_at > ?
    AND s.expires_at > ?`;

export function selectRedeemableTicket(
  sql: SqlStorage,
  digest: string,
  artifact: ArtifactId,
  now: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec(redeemableTicket, digest, artifact, now, now).next();
  return row.done ? undefined : row.value;
}

/** Binds digest, actor, then now: `{expires_at}` of the enabled actor's session while it is alive. */
export const liveSession = `SELECT s.expires_at FROM sessions s
  JOIN actors a ON a.id = s.actor AND a.disabled_at IS NULL
  WHERE s.digest = ? AND s.actor = ? AND s.expires_at > ?`;

/** `{expires_at}` of `actor`'s session while it is alive. */
export function selectLiveSession(
  sql: SqlStorage,
  digest: string,
  actor: ActorId,
  now: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec(liveSession, digest, actor, now).next();
  return row.done ? undefined : row.value;
}

/**
 * `{id, label, host_role, expires_at}` of an artifact cookie's enabled actor on `artifact`, while
 * both it and its parent session are alive: signing out or the session expiring ends every
 * artifact cookie bound to it. Binds digest, artifact, then now twice.
 */
export const artifactSessionActor = `SELECT a.id, a.label, a.host_role, x.expires_at
  FROM artifact_sessions x
  JOIN sessions s ON s.digest = x.session AND s.actor = x.actor
  JOIN actors a ON a.id = x.actor AND a.disabled_at IS NULL
  WHERE x.digest = ? AND x.artifact = ? AND x.expires_at > ? AND s.expires_at > ?`;

export function selectArtifactSessionActor(
  sql: SqlStorage,
  digest: string,
  artifact: ArtifactId,
  now: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec(artifactSessionActor, digest, artifact, now, now).next();
  return row.done ? undefined : row.value;
}

/** Binds digest, actor and now: the enabled actor's live token. */
export const liveTokenOf = `SELECT t.id, t.expires_at FROM agent_tokens t
  JOIN actors a ON a.id = t.actor AND a.disabled_at IS NULL
  WHERE t.digest = ? AND t.actor = ? AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)`;

/** Binds id, actor and now: the enabled actor's live connection. */
export const liveConnectionOf = `SELECT c.id, c.expires_at FROM connections c
  JOIN actors a ON a.id = c.actor AND a.disabled_at IS NULL
  WHERE c.id = ? AND c.actor = ? AND c.revoked_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > ?)`;
