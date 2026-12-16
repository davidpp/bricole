import type { Binding, Digest } from "@bricole/protocol";

// The protected history. A position has one owner: claiming it is an insert, never an
// upsert, so a second attempt's claim fails while the first's row exists.

/**
 * Claims `position` for `attempt` with a pending row; false when another row holds it.
 * `baseRevision` is the base revision whose list supplied the file, for a based instance.
 */
export function claimPosition(
  sql: SqlStorage,
  position: number,
  name: string,
  digest: Digest,
  attempt: string,
  recordedAt: string,
  baseRevision: number | undefined,
): boolean {
  return (
    sql.exec(
      `INSERT INTO migration_history (position, name, digest, state, attempt, recorded_at, base_revision)
       VALUES (?, ?, ?, 'pending', ?, ?, ?) ON CONFLICT (position) DO NOTHING`,
      position,
      name,
      digest,
      attempt,
      recordedAt,
      baseRevision ?? null,
    ).rowsWritten > 0
  );
}

/** Marks `attempt`'s pending row applied; false when the row is no longer that attempt's. */
export function markApplied(
  sql: SqlStorage,
  position: number,
  attempt: string,
  recordedAt: string,
): boolean {
  return (
    sql.exec(
      `UPDATE migration_history SET state = 'applied', recorded_at = ?
       WHERE position = ? AND attempt = ? AND state = 'pending'`,
      recordedAt,
      position,
      attempt,
    ).rowsWritten > 0
  );
}

/** Frees `attempt`'s pending row, once nothing under it can commit. */
export function freePosition(sql: SqlStorage, position: number, attempt: string): void {
  sql.exec(
    "DELETE FROM migration_history WHERE position = ? AND attempt = ? AND state = 'pending'",
    position,
    attempt,
  );
}

/**
 * Records that the runtime's receipt at `position` disagrees with `attempt`'s claim there, only
 * while that attempt still owns the pending position, as markApplied and freePosition require.
 * False when the position changed hands since the receipt was read.
 */
export function recordDivergence(
  sql: SqlStorage,
  position: number,
  attempt: string,
  found: string,
  recordedAt: string,
): boolean {
  return (
    sql.exec(
      `INSERT INTO migration_divergence (position, found, recorded_at)
       SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM migration_history
         WHERE position = ? AND attempt = ? AND state = 'pending')
       ON CONFLICT (position) DO NOTHING`,
      position,
      found,
      recordedAt,
      position,
      attempt,
    ).rowsWritten > 0
  );
}

/** Records a binding as provisioned. Kept for good: a later revision that omits it removes nothing. */
export function recordProvisioned(sql: SqlStorage, binding: Binding, provisionedAt: string): void {
  sql.exec(
    "INSERT INTO provisioned_bindings (binding, provisioned_at) VALUES (?, ?) ON CONFLICT (binding) DO NOTHING",
    binding,
    provisionedAt,
  );
}
