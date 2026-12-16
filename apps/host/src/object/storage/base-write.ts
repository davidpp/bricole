import type { ManifestFile } from "@bricole/protocol";

// The writes of release channels and bases. Callers run them inside the change's transaction.

/** Points `channel` at `revision`, and marks the revision released the first time. */
export function upsertRelease(
  sql: SqlStorage,
  channel: string,
  revision: number,
  at: string,
  attribution: string,
): void {
  sql.exec(
    `INSERT INTO releases (channel, revision, moved_at, attribution) VALUES (?, ?, ?, ?)
     ON CONFLICT (channel) DO UPDATE SET revision = excluded.revision,
       moved_at = excluded.moved_at, attribution = excluded.attribution`,
    channel,
    revision,
    at,
    attribution,
  );
  sql.exec(
    "INSERT OR IGNORE INTO released_revisions (revision, first_released_at) VALUES (?, ?)",
    revision,
    at,
  );
}

/** Removes `channel`; true when it existed. */
export function deleteRelease(sql: SqlStorage, channel: string): boolean {
  return sql.exec("DELETE FROM releases WHERE channel = ?", channel).rowsWritten > 0;
}

/** The base `revision` recorded when it was published. */
export function insertRevisionBase(
  sql: SqlStorage,
  revision: number,
  base: { readonly artifact: string; readonly channel?: string; readonly revision: number },
): void {
  sql.exec(
    "INSERT INTO revision_bases (revision, artifact, channel, base_revision) VALUES (?, ?, ?, ?)",
    revision,
    base.artifact,
    base.channel ?? null,
    base.revision,
  );
}

/** A copy of a base revision's manifest (every field but files), registry and file list. */
export function insertBaseRevision(
  sql: SqlStorage,
  artifact: string,
  revision: number,
  manifest: string,
  registry: string | undefined,
  files: readonly ManifestFile[],
  at: string,
): void {
  const inserted = sql.exec(
    `INSERT OR IGNORE INTO base_revisions (artifact, base_revision, manifest, registry, copied_at)
     VALUES (?, ?, ?, ?, ?)`,
    artifact,
    revision,
    manifest,
    registry ?? null,
    at,
  ).rowsWritten;
  if (inserted === 0) return;
  files.forEach((file, position) =>
    sql.exec(
      `INSERT INTO base_revision_files (artifact, base_revision, position, path, digest, size, type)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      artifact,
      revision,
      position,
      file.path,
      file.digest,
      file.size,
      file.type,
    ),
  );
}

/** Marks `digest` as stored only because a base listed it. */
export function markFromBase(sql: SqlStorage, digest: string): void {
  sql.exec("INSERT OR IGNORE INTO base_blobs (digest) VALUES (?)", digest);
}

/** The publisher uploaded these bytes themselves, so they are the artifact's own. */
export function clearFromBase(sql: SqlStorage, digest: string): void {
  sql.exec("DELETE FROM base_blobs WHERE digest = ?", digest);
}

/** The base revision the head serves now, with the move that made it so. */
export function recordBaseMove(
  sql: SqlStorage,
  move: {
    readonly revision: number;
    readonly artifact: string;
    readonly baseRevision: number;
    readonly cause: "publish" | "release" | "create";
    readonly at: string;
  },
): void {
  sql.exec("UPDATE artifact SET base_serving = ?, base_pending = NULL", move.baseRevision);
  sql.exec(
    "INSERT INTO base_moves (revision, artifact, base_revision, cause, at) VALUES (?, ?, ?, ?, ?)",
    move.revision,
    move.artifact,
    move.baseRevision,
    move.cause,
    move.at,
  );
}

/** A head with no base serves none. */
export function clearBaseServing(sql: SqlStorage): void {
  sql.exec("UPDATE artifact SET base_serving = NULL, base_pending = NULL");
}

/** A move that has not completed, as JSON, or null to clear it. */
export function setBasePending(sql: SqlStorage, pending: string | null): void {
  sql.exec("UPDATE artifact SET base_pending = ?", pending);
}

/** The base's preview file a based create recorded for `revision`, its bytes already stored. */
export function insertBasePreview(sql: SqlStorage, revision: number, file: ManifestFile): void {
  sql.exec(
    "INSERT INTO base_previews (revision, path, digest, size, type) VALUES (?, ?, ?, ?, ?)",
    revision,
    file.path,
    file.digest,
    file.size,
    file.type,
  );
}
