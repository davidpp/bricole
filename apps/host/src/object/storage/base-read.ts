// Rows come back as SQLite holds them; operations/stored-base.ts decodes them.

/** `{channel, revision, moved_at, attribution}` of each release channel, by name. */
export function selectReleases(sql: SqlStorage): Record<string, SqlStorageValue>[] {
  return sql
    .exec("SELECT channel, revision, moved_at, attribution FROM releases ORDER BY channel")
    .toArray();
}

/** `{revision}` the channel points at, or undefined when the artifact has no such channel. */
export function selectRelease(
  sql: SqlStorage,
  channel: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec("SELECT revision FROM releases WHERE channel = ?", channel).next();
  return row.done ? undefined : row.value;
}

/** Whether any channel has ever pointed at `revision`. */
export function selectReleased(sql: SqlStorage, revision: number): boolean {
  return (
    sql.exec("SELECT 1 FROM released_revisions WHERE revision = ?", revision).toArray().length > 0
  );
}

/** `{artifact, channel, base_revision}` that `revision` recorded, or undefined for an unbased one. */
export function selectRevisionBase(
  sql: SqlStorage,
  revision: number,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      "SELECT artifact, channel, base_revision FROM revision_bases WHERE revision = ?",
      revision,
    )
    .next();
  return row.done ? undefined : row.value;
}

/** `{path, digest, size, type}` of the base preview `revision` recorded at create, or undefined. */
export function selectBasePreview(
  sql: SqlStorage,
  revision: number,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT path, digest, size, type FROM base_previews WHERE revision = ?", revision)
    .next();
  return row.done ? undefined : row.value;
}

/** `{manifest, registry}` of a base revision this artifact holds, or undefined. */
export function selectBaseRevision(
  sql: SqlStorage,
  artifact: string,
  revision: number,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      "SELECT manifest, registry FROM base_revisions WHERE artifact = ? AND base_revision = ?",
      artifact,
      revision,
    )
    .next();
  return row.done ? undefined : row.value;
}

/** `{path, digest, size, type}` of each file of a held base revision, in manifest order. */
export function selectBaseRevisionFiles(
  sql: SqlStorage,
  artifact: string,
  revision: number,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      `SELECT path, digest, size, type FROM base_revision_files
       WHERE artifact = ? AND base_revision = ? ORDER BY position`,
      artifact,
      revision,
    )
    .toArray();
}

/** `{base_serving, base_pending}` of the artifact. */
export function selectBaseServing(sql: SqlStorage): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec("SELECT base_serving, base_pending FROM artifact").next();
  return row.done ? undefined : row.value;
}

/**
 * `{seq, at}` of the newest move: which move the head serves by, and when it began serving its
 * base revision.
 */
export function selectLastMove(sql: SqlStorage): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec("SELECT seq, at FROM base_moves ORDER BY seq DESC LIMIT 1").next();
  return row.done ? undefined : row.value;
}

/** Whether `digest` is stored only because a base listed it. */
export function selectFromBase(sql: SqlStorage, digest: string): boolean {
  return sql.exec("SELECT 1 FROM base_blobs WHERE digest = ?", digest).toArray().length > 0;
}

/** Whether the artifact has been deleted, so it answers as no base at all. */
export function selectDeleted(sql: SqlStorage): boolean {
  return sql.exec("SELECT 1 FROM artifact_deletion").toArray().length > 0;
}
