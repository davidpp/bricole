import type { ActorId, Revision, Role } from "@bricole/protocol";

/**
 * Records the membership the listing index should now hold for `actor`, null for a removal, and who
 * changed it, under the next sequence number, which it returns. Rows are never deleted, so the next
 * number is always higher than any the index has seen.
 */
export function insertCatalogUpdate(
  sql: SqlStorage,
  actor: ActorId,
  role: Role | null,
  since: string,
  changedBy: ActorId,
  recordedAt: string,
): number {
  const row = sql
    .exec<{ seq: number }>(
      `INSERT INTO catalog_updates (seq, actor, role, since, changed_by, recorded_at)
       VALUES ((SELECT coalesce(max(seq), 0) + 1 FROM catalog_updates), ?, ?, ?, ?, ?)
       RETURNING seq`,
      actor,
      role,
      since,
      changedBy,
      recordedAt,
    )
    .one();
  return row.seq;
}

/**
 * Records that the directory holds every update up to `seq` and the display row as of `revision`,
 * `propertiesVersion` and base move `served`. Never moves back, so a delivery that finishes after a
 * newer one leaves the newer record.
 */
export function recordListingDelivery(
  sql: SqlStorage,
  seq: number,
  revision: Revision,
  propertiesVersion = 0,
  served = 0,
): void {
  sql.exec(
    `INSERT INTO listing_delivery (id, seq, revision, properties_version, served) VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET seq = max(seq, excluded.seq),
       revision = max(revision, excluded.revision), properties_version=max(properties_version,excluded.properties_version),
       served = max(served, excluded.served)`,
    seq,
    revision,
    propertiesVersion,
    served,
  );
}
