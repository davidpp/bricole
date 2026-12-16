import type { Digest } from "@bricole/protocol";

// Rows come back as SQLite holds them. operations/stored.ts and stored-bundles.ts decode them
// before anything trusts them, so these statements stay plain SQL.

/** The head's artifact ID, revision number, title and publish time: `{id, head, title, created_at}`. */
export function selectHead(sql: SqlStorage): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      "SELECT a.id, a.head, r.title, r.created_at FROM artifact a JOIN revisions r ON r.revision = a.head",
    )
    .next();
  return row.done ? undefined : row.value;
}

/** `{id, head, created_by, request_key, create_digest}` of the artifact, once create has run. */
export function selectArtifact(sql: SqlStorage): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT id, head, created_by, request_key, create_digest FROM artifact")
    .next();
  return row.done ? undefined : row.value;
}

/** `{revision, title, author, via, manifest, manifest_digest, rollback_of, created_at}`. */
export function selectRevision(
  sql: SqlStorage,
  revision: number,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      `SELECT revision, title, author, via, manifest, manifest_digest, rollback_of, created_at
       FROM revisions WHERE revision = ?`,
      revision,
    )
    .next();
  return row.done ? undefined : row.value;
}

/** `{path, digest, size, type}` of each file of `revision`, in manifest order. */
export function selectRevisionFiles(
  sql: SqlStorage,
  revision: number,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      "SELECT path, digest, size, type FROM revision_files WHERE revision = ? ORDER BY position",
      revision,
    )
    .toArray();
}

/** `{path, digest, size, type}` of one file of `revision`. */
export function selectRevisionFile(
  sql: SqlStorage,
  revision: number,
  path: string,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      "SELECT path, digest, size, type FROM revision_files WHERE revision = ? AND path = ?",
      revision,
      path,
    )
    .next();
  return row.done ? undefined : row.value;
}

/** `{registry}` of `revision`, which a revision that sets mcp has. */
export function selectRevisionTools(
  sql: SqlStorage,
  revision: number,
): Record<string, SqlStorageValue> | undefined {
  const row = sql.exec("SELECT registry FROM revision_tools WHERE revision = ?", revision).next();
  return row.done ? undefined : row.value;
}

/** `{revision}` of the first revision whose manifest has this digest: what a rollback repeats. */
export function selectFirstWithManifest(
  sql: SqlStorage,
  manifestDigest: Digest,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      "SELECT min(revision) AS revision FROM revisions WHERE manifest_digest = ?",
      manifestDigest,
    )
    .one();
  return row["revision"] === null ? undefined : row;
}

/** `{digest, size, type}` of a file the newest revision listing `digest` names, or undefined if none does. */
export function selectListedBlob(
  sql: SqlStorage,
  digest: Digest,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      `SELECT digest, size, type FROM revision_files WHERE digest = ?
       ORDER BY revision DESC, position LIMIT 1`,
      digest,
    )
    .next();
  return row.done ? undefined : row.value;
}
