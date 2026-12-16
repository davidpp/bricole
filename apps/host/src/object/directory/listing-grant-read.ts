import type { ActorId, ArtifactId } from "@bricole/protocol";

// The reads of which pages may list their viewers' artifacts. Rows come back as SQLite
// holds them, `scope` and `listing` as JSON arrays of canonical filters; listing-grants.ts parses
// them.

/**
 * `{scope, host_wide}` of the grant that decides for `actor` on `artifact`: the actor's own row
 * when there is one, otherwise the host-wide row, otherwise undefined.
 */
export function selectEffectiveGrant(
  sql: SqlStorage,
  actor: ActorId,
  artifact: ArtifactId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      `SELECT scope, actor IS NULL AS host_wide FROM listing_grants
       WHERE artifact = ? AND (actor = ? OR actor IS NULL) ORDER BY actor IS NULL LIMIT 1`,
      artifact,
      actor,
    )
    .next();
  return row.done ? undefined : row.value;
}

/**
 * `{title, listing}` of an artifact the listing index holds and that is not deleted: `listing` is
 * the scope its head asks for, or NULL. Undefined for any other artifact.
 */
export function selectListedArtifact(
  sql: SqlStorage,
  artifact: ArtifactId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      `SELECT d.title, d.listing FROM artifacts d
       WHERE d.id = ? AND NOT EXISTS (SELECT 1 FROM deleted_artifacts x WHERE x.id = d.id)`,
      artifact,
    )
    .next();
  return row.done ? undefined : row.value;
}

/** Whether `actor` holds a role on `artifact` now: a removed membership is a NULL role. */
export function isMember(sql: SqlStorage, actor: ActorId, artifact: ArtifactId): boolean {
  return !sql
    .exec(
      "SELECT 1 FROM memberships WHERE actor = ? AND artifact = ? AND role IS NOT NULL",
      actor,
      artifact,
    )
    .next().done;
}

const grantColumns = `g.artifact, d.title, g.scope, g.actor IS NULL AS host_wide, g.granted_by,
  g.granted_at FROM listing_grants g JOIN artifacts d ON d.id = g.artifact`;

/**
 * The grants on `actor`'s settings, newest first, each with `member`, 1 while the actor holds a
 * role on its artifact: the actor's own, whether or not it still does, and the host-wide ones on
 * artifacts it does.
 */
export function selectGrantsOf(sql: SqlStorage, actor: ActorId): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      `SELECT * FROM (SELECT g.artifact, d.title, g.scope, g.actor IS NULL AS host_wide,
         g.granted_by, g.granted_at, EXISTS (SELECT 1 FROM memberships m
           WHERE m.actor = ?1 AND m.artifact = g.artifact AND m.role IS NOT NULL) AS member
         FROM listing_grants g JOIN artifacts d ON d.id = g.artifact
       WHERE g.actor = ?1 OR g.actor IS NULL)
       WHERE host_wide = 0 OR member = 1
       ORDER BY granted_at DESC, artifact, host_wide`,
      actor,
    )
    .toArray();
}

/** Every host-wide grant, oldest first. */
export function selectHostGrants(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql
    .exec(`SELECT ${grantColumns} WHERE g.actor IS NULL ORDER BY g.granted_at, g.artifact`)
    .toArray();
}

/** The host-wide grant on `artifact`, as `selectHostGrants` reads each. */
export function selectHostGrant(
  sql: SqlStorage,
  artifact: ArtifactId,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(`SELECT ${grantColumns} WHERE g.actor IS NULL AND g.artifact = ?`, artifact)
    .next();
  return row.done ? undefined : row.value;
}
