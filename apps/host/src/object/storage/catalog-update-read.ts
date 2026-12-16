import type { ActorId } from "@bricole/protocol";

// Rows come back as SQLite holds them; operations/stored.ts decodes them.

/** `{seq, actor, role, since}` of the first `limit` updates after `afterSeq`, oldest first. */
export function selectUpdatesAfter(
  sql: SqlStorage,
  afterSeq: number,
  limit: number,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      "SELECT seq, actor, role, since FROM catalog_updates WHERE seq > ? ORDER BY seq LIMIT ?",
      afterSeq,
      limit,
    )
    .toArray();
}

/** `{seq, actor, role, since}` of each actor's latest update, oldest first: the current memberships. */
export function selectLatestUpdates(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      `SELECT seq, actor, role, since FROM catalog_updates c
       WHERE seq = (SELECT max(seq) FROM catalog_updates WHERE actor = c.actor) ORDER BY seq`,
    )
    .toArray();
}

/** `{seq}`: the newest update's sequence number, 0 before any. */
export function selectLastSeq(sql: SqlStorage): Record<string, SqlStorageValue> {
  return sql.exec("SELECT coalesce(max(seq), 0) AS seq FROM catalog_updates").one();
}

/** `{since}` of the actor's first update: when it joined the artifact. */
export function selectFirstSince(
  sql: SqlStorage,
  actor: ActorId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT since FROM catalog_updates WHERE actor = ? ORDER BY seq LIMIT 1", actor)
    .next();
  return row.done ? undefined : row.value;
}

/** `{seq, revision}` the directory has acknowledged, or undefined before its first delivery. */
export function selectListingDelivery(
  sql: SqlStorage,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT seq, revision, properties_version, served FROM listing_delivery WHERE id = 1")
    .next();
  return row.done ? undefined : row.value;
}
