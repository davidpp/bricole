import { canonicalListingScope, foldProperty } from "@bricole/protocol";
import type { ListedDisplay } from "./rpc";
import type { ActorId, ArtifactId, Digest, Revision, Role } from "@bricole/protocol";

// Replaying an update, or applying an older one after a newer, changes nothing; `since` is kept.
export const upsertMembership = `INSERT INTO memberships (actor, artifact, role, since, seq) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (actor, artifact) DO UPDATE SET role = excluded.role, seq = excluded.seq
  WHERE excluded.seq > memberships.seq`;

// A newer head retitles the row and sets its preview, the listing scope it asks for and when it was
// published; an older or repeated one changes nothing. An object from before `updated` binds NULL:
// an existing row keeps its own time, and a new one starts at a lower bound, the same floor
// migration 0016 used (its earliest owner's `since`, else its earliest member's, else the epoch),
// so a resend can still move it up to the real time. `updated_at` never moves backwards. Owners are
// memberships, written first so the floor can read them.
export const upsertArtifact = `INSERT INTO artifacts (id, title, revision, preview, listing, base, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?7, coalesce(?6,
    (SELECT min(since) FROM memberships WHERE artifact = ?1 AND role = 'owner'),
    (SELECT min(since) FROM memberships WHERE artifact = ?1),
    '1970-01-01T00:00:00.000Z'))
  ON CONFLICT (id) DO UPDATE SET
    title = excluded.title, revision = excluded.revision, preview = excluded.preview,
    listing = excluded.listing, base = excluded.base,
    updated_at = max(artifacts.updated_at, coalesce(?6, artifacts.updated_at))
  WHERE excluded.revision > artifacts.revision`;

// The same head re-sent with its publish time, as a backfill does, corrects a row that started at
// the migration's floor; it only ever moves the time forward.
export const correctUpdated = `UPDATE artifacts SET updated_at = ?
  WHERE id = ? AND revision = ? AND updated_at < ?`;

// A head's base never changes, so a resend of the same head fills a row delivered
// before the column without a newer revision.
export const correctBase = `UPDATE artifacts SET base = ? WHERE id = ? AND revision = ? AND base IS NULL`;

export function putMembership(
  sql: SqlStorage,
  artifact: ArtifactId,
  actor: ActorId,
  role: Role | null,
  since: string,
  seq: number,
): void {
  sql.exec(upsertMembership, actor, artifact, role, since, seq);
}

// A based head serves its base revision's preview and listing request, and a
// follower's base revision moves under the same head revision. The same head delivered after a
// later base move replaces both; an earlier or repeated move changes nothing. A newer head writes
// both through the upsert, and this then records its move.
export const correctServed = `UPDATE artifacts SET preview = ?, listing = ?, served = ?
  WHERE id = ? AND revision = ? AND served < ?`;

export function putArtifact(
  sql: SqlStorage,
  id: ArtifactId,
  title: string,
  revision: Revision,
  preview: Digest | null,
  listing: readonly string[] | null,
  updated: string | null,
  base: ArtifactId | null = null,
  served = 0,
): void {
  const asked = listing === null ? null : JSON.stringify(canonicalListingScope(listing));
  sql.exec(upsertArtifact, id, title, revision, preview, asked, updated, base);
  if (updated !== null) sql.exec(correctUpdated, updated, id, revision, updated);
  if (base !== null) sql.exec(correctBase, base, id, revision);
  sql.exec(correctServed, preview, asked, served, id, revision, served);
}

export const advancePropertiesVersion =
  "UPDATE artifacts SET properties_version=? WHERE id=? AND properties_version < ? RETURNING id";
export const clearProperties = "DELETE FROM artifact_properties WHERE artifact=?";

export function putProperties(sql: SqlStorage, display: ListedDisplay): void {
  if (display.propertiesVersion === undefined || display.properties === undefined) return;
  const changed = sql
    .exec(
      advancePropertiesVersion,
      display.propertiesVersion,
      display.id,
      display.propertiesVersion,
    )
    .next();
  if (changed.done) return;
  sql.exec(clearProperties, display.id);
  for (const [key, values] of Object.entries(display.properties))
    for (const value of values)
      sql.exec(
        "INSERT INTO artifact_properties VALUES (?,?,?,?)",
        display.id,
        key,
        value,
        foldProperty(value),
      );
}
