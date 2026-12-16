// Rows come back as SQLite holds them; operations/stored-events.ts decodes them.

/** `{seq, at, type, actor, via, credential, refs}` of the first `limit` facts after `after`. */
export function selectEventsAfter(
  sql: SqlStorage,
  after: number,
  limit: number,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      "SELECT seq, at, type, actor, via, credential, refs FROM events WHERE seq > ? ORDER BY seq LIMIT ?",
      after,
      limit,
    )
    .toArray();
}
