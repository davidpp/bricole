import type { ActorId } from "@bricole/protocol";

// Rows come back as SQLite holds them; operations/stored.ts and stored-grants.ts decode them.

/** `{role}` of the actor's grant. */
export function selectRole(
  sql: SqlStorage,
  actor: ActorId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      "SELECT role FROM grants WHERE actor = ? AND NOT EXISTS (SELECT 1 FROM artifact_deletion)",
      actor,
    )
    .next();
  return row.done ? undefined : row.value;
}

/** `{workspace_role}`, null while only grants open the artifact, or undefined once it is deleted. */
export function selectWorkspaceRole(sql: SqlStorage): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT workspace_role FROM artifact WHERE NOT EXISTS (SELECT 1 FROM artifact_deletion)")
    .next();
  return row.done ? undefined : row.value;
}

/**
 * `{actor, role}` of every grant in the order the actors joined: by their first membership update,
 * which a later role change keeps.
 */
export const grantsInJoinOrder = `SELECT g.actor, g.role FROM grants g
  ORDER BY (SELECT min(c.seq) FROM catalog_updates c WHERE c.actor = g.actor), g.actor`;

export function selectGrants(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql.exec(grantsInJoinOrder).toArray();
}

/** `{role, removal_seq}` of the actor's grant, removal_seq set while a removal is in progress. */
export function selectGrant(
  sql: SqlStorage,
  actor: ActorId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec("SELECT role, removal_seq FROM grants WHERE actor = ?", actor).next();
  return row.done ? undefined : row.value;
}

/**
 * `{actor, removal_seq, removal_by, since, changed_by}` of each grant whose removal is in progress,
 * oldest first. removal_by is null on a removal reserved before the event log, whose
 * tombstone's changed_by still names who asked.
 */
export const pendingRemovalRows = `SELECT g.actor, g.removal_seq, g.removal_by, c.since, c.changed_by FROM grants g
  JOIN catalog_updates c ON c.seq = g.removal_seq
  WHERE g.removal_seq IS NOT NULL ORDER BY g.removal_seq`;

export function selectPendingRemovals(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql.exec(pendingRemovalRows).toArray();
}

/**
 * `{owners}`: how many owners other than `except` remain, counting a removal in progress as done,
 * so two owners removing each other at once cannot leave none.
 */
export const standingOwnerCount = `SELECT count(*) AS owners FROM grants
  WHERE role = 'owner' AND removal_seq IS NULL AND actor <> ?`;

export function selectStandingOwners(
  sql: SqlStorage,
  except: ActorId,
): Record<string, SqlStorageValue> {
  return sql.exec(standingOwnerCount, except).one();
}
