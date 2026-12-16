/**
 * Applies the migrations a Durable Object's SQLite database has not seen, each in its own
 * transaction with its version row. `migrations` is append-only: version n is migrations[n - 1].
 * Both objects share this runner so the ledger and its guards evolve together; each keeps its own
 * list and decides when to call it.
 */
export function applyMigrations(
  storage: DurableObjectStorage,
  migrations: readonly string[],
  name: string,
): void {
  const { sql } = storage;
  sql.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );
  const applied = Number(
    sql
      .exec<{ version: number | null }>("SELECT max(version) AS version FROM schema_migrations")
      .one().version ?? 0,
  );
  // Rolled back past a schema this code cannot read: refuse rather than misread saved data.
  if (applied > migrations.length)
    throw new Error(`${name} is at schema ${applied}; this code knows ${migrations.length}`);
  migrations.slice(applied).forEach((statements, index) => {
    storage.transactionSync(() => {
      sql.exec(statements);
      sql.exec(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
        applied + index + 1,
        new Date().toISOString(),
      );
    });
  });
}
