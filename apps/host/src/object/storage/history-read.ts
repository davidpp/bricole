// Rows come back as SQLite holds them; operations/publish.ts decodes them.

/** `{position, name, digest, state, attempt}` of every claimed position, in order. */
export function selectHistory(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql
    .exec("SELECT position, name, digest, state, attempt FROM migration_history ORDER BY position")
    .toArray();
}

/** `{position, found}` of the first position where the records disagree, if any. */
export function selectDivergence(sql: SqlStorage): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT position, found FROM migration_divergence ORDER BY position LIMIT 1")
    .next();
  return row.done ? undefined : row.value;
}

/** `{position}` of every position recorded as diverged. */
export function selectDivergedPositions(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql.exec("SELECT position FROM migration_divergence").toArray();
}

/** `{binding}` of every binding a revision has declared, provisioned once and kept. */
export function selectProvisioned(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql.exec("SELECT binding FROM provisioned_bindings").toArray();
}
