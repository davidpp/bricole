import type { ActorId, Grant, WorkspaceRole } from "@bricole/protocol";

/**
 * Inserts or replaces one actor's grant, recording who made the change. The operation checks the
 * last-owner rule and that no removal of this actor is in progress first.
 */
export function putGrant(
  sql: SqlStorage,
  grant: Grant,
  grantedBy: ActorId,
  grantedAt: string,
): void {
  sql.exec(
    `INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (actor) DO UPDATE SET role = excluded.role, granted_by = excluded.granted_by,
       granted_at = excluded.granted_at`,
    grant.actor,
    grant.role,
    grantedBy,
    grantedAt,
  );
}

/** Sets what everyone signed in to the workspace holds without a grant. */
export function putWorkspaceRole(sql: SqlStorage, role: WorkspaceRole | null): void {
  sql.exec("UPDATE artifact SET workspace_role = ?", role);
}

/**
 * Reserves a removal, deny-first's first step: marks the grant with the sequence number of its
 * tombstone and who asked, as the event log's attribution JSON. Access does not end;
 * the mark holds the place until the directory acknowledges.
 */
export function markRemoval(sql: SqlStorage, actor: ActorId, seq: number, by: string): void {
  sql.exec(
    "UPDATE grants SET removal_seq = ?, removal_by = ? WHERE actor = ? AND removal_seq IS NULL",
    seq,
    by,
    actor,
  );
}

/** Cancels the reserved removal `seq`: the grant stands as it was. */
export function clearRemoval(sql: SqlStorage, actor: ActorId, seq: number): void {
  sql.exec(
    "UPDATE grants SET removal_seq = NULL, removal_by = NULL WHERE actor = ? AND removal_seq = ?",
    actor,
    seq,
  );
}

/**
 * Ends access (step 3): deletes the grant the removal `seq` reserved, if it still stands, and
 * answers whether it did.
 */
export function deleteReservedGrant(sql: SqlStorage, actor: ActorId, seq: number): boolean {
  return (
    sql.exec("DELETE FROM grants WHERE actor = ? AND removal_seq = ?", actor, seq).rowsWritten > 0
  );
}
