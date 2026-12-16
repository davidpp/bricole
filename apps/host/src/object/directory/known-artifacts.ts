import { ArtifactId, type Result } from "@bricole/protocol";
import { actingAs } from "./acting";
import type { Acting, CredentialEnded, NotPermitted } from "./rpc";

// Every artifact the directory has known, for host maintenance: the listing index's
// rows and the deleted IDs, which a delete can record before any listing reached the index.
// Titles are named to the admin whatever its memberships: the exception for host
// maintenance reads across all artifacts.

export type KnownArtifact = {
  readonly id: ArtifactId;
  /** Null for an artifact deleted before the listing index held it. */
  readonly title: string | null;
  readonly deleted: boolean;
};

// Each side is cut to the page on its own primary key before the merge, so a page reads at most
// twice its count, wherever it starts.
const selectKnown = `SELECT id, title, deleted FROM (
    SELECT * FROM (
      SELECT d.id, d.title,
        EXISTS (SELECT 1 FROM deleted_artifacts x WHERE x.id = d.id) AS deleted
      FROM artifacts d WHERE d.id > ?1 ORDER BY d.id LIMIT ?2)
    UNION ALL
    SELECT * FROM (
      SELECT x.id, NULL AS title, 1 AS deleted FROM deleted_artifacts x
      WHERE x.id > ?1 AND NOT EXISTS (SELECT 1 FROM artifacts d WHERE d.id = x.id)
      ORDER BY x.id LIMIT ?2))
  ORDER BY id LIMIT ?2`;

/** Up to `count` artifacts after `after` in ID order, as `by` acting with host.maintain. */
export function listKnownArtifacts(
  storage: DurableObjectStorage,
  by: Acting,
  after: ArtifactId | undefined,
  count: number,
): Result<KnownArtifact[], CredentialEnded | NotPermitted> {
  const { sql } = storage;
  const acting = actingAs(sql, by, "host.maintain", new Date().toISOString());
  if (!acting.ok) return acting;
  return {
    ok: true,
    value: sql
      .exec(selectKnown, after ?? "", count)
      .toArray()
      .map((row) => ({
        id: ArtifactId.parse(row["id"]),
        title: typeof row["title"] === "string" ? row["title"] : null,
        deleted: row["deleted"] === 1,
      })),
  };
}
