import type { ActorId, ArtifactId } from "@bricole/protocol";

// The writes of listing grants. A holder is one viewer, or the whole host when `actor`
// is null; each holder has at most one grant on an artifact, which a new one replaces.

/** Stores `scope`, already canonical, as `actor`'s grant on `artifact`, or the host's when null. */
export function putListingGrant(
  sql: SqlStorage,
  artifact: ArtifactId,
  actor: ActorId | null,
  scope: readonly string[],
  grantedBy: ActorId | null,
  at: string,
): void {
  deleteListingGrant(sql, artifact, actor);
  sql.exec(
    "INSERT INTO listing_grants (artifact, actor, scope, granted_by, granted_at) VALUES (?, ?, ?, ?, ?)",
    artifact,
    actor,
    JSON.stringify(scope),
    grantedBy,
    at,
  );
}

/** Deletes the holder's grant on `artifact`, answering whether there was one. */
export function deleteListingGrant(
  sql: SqlStorage,
  artifact: ArtifactId,
  actor: ActorId | null,
): boolean {
  return !sql
    .exec(
      "DELETE FROM listing_grants WHERE artifact = ? AND coalesce(actor, '') = coalesce(?, '') RETURNING 1",
      artifact,
      actor,
    )
    .next().done;
}

/** A deleted artifact's page lists for nobody. */
export const clearListingGrants = "DELETE FROM listing_grants WHERE artifact = ?";
