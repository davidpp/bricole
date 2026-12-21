import type { ActorId } from "@bricole/protocol";

// Rows come back as SQLite holds them, `{id, label, host_role}`; decode.ts parses them.

/** `{id, label, host_role, disabled_at}`: disabled or not, since grants still name the actor. */
export function selectActor(
  sql: SqlStorage,
  id: ActorId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT id, label, host_role, disabled_at FROM actors WHERE id = ?", id)
    .next();
  return row.done ? undefined : row.value;
}

export function selectAccessLink(
  sql: SqlStorage,
  issuer: string,
  subject: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      `SELECT a.id, a.label, a.host_role FROM access_links l JOIN actors a ON a.id = l.actor
       WHERE l.issuer = ? AND l.subject = ?`,
      issuer,
      subject,
    )
    .next();
  return row.done ? undefined : row.value;
}

/** Whether `actor` signs in through `issuer`; an undefined issuer links nobody. */
export function linkedBy(sql: SqlStorage, actor: ActorId, issuer: string | undefined): boolean {
  return (
    issuer !== undefined &&
    !sql.exec("SELECT 1 FROM access_links WHERE issuer = ? AND actor = ?", issuer, actor).next()
      .done
  );
}

const actorListing = `SELECT a.id, a.label, a.host_role, a.created_at, a.disabled_at,
    EXISTS (SELECT 1 FROM access_links l WHERE l.actor = a.id) AS access_linked
  FROM actors a`;

/** Every actor, oldest first, with `access_linked` 1 when an Access identity links to it. */
export function selectActorListing(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql.exec(`${actorListing} ORDER BY a.created_at, a.id`).toArray();
}

/** One actor as the operator's listing shows it. */
export function selectListedActor(
  sql: SqlStorage,
  id: ActorId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec(`${actorListing} WHERE a.id = ?`, id).next();
  return row.done ? undefined : row.value;
}

/**
 * `{id, label, access_linked, has_token}` of each listed actor that exists, for naming the people
 * on an artifact. `has_token` counts revoked tokens too, so revoking one keeps an agent an agent.
 * The IDs travel as one JSON array, so any number fits in one bound parameter.
 */
export function selectNamed(
  sql: SqlStorage,
  ids: readonly ActorId[],
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      `SELECT a.id, a.label,
         EXISTS (SELECT 1 FROM access_links l WHERE l.actor = a.id) AS access_linked,
         EXISTS (SELECT 1 FROM agent_tokens t WHERE t.actor = a.id) AS has_token
       FROM actors a WHERE a.id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(ids),
    )
    .toArray();
}
