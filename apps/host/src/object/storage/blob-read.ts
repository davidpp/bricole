import type { Digest } from "@bricole/protocol";

// Rows come back as SQLite holds them; bundle-store.ts reads them.

/** Whether every byte of `digest` is stored; an upload still arriving in parts is not. */
export function selectBlobExists(sql: SqlStorage, digest: Digest): boolean {
  return (
    sql.exec("SELECT 1 FROM blobs WHERE digest = ? AND received IS NULL", digest).toArray().length >
    0
  );
}

/** `{size}` of a stored blob. */
export function selectBlobSize(
  sql: SqlStorage,
  digest: Digest,
): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec("SELECT size FROM blobs WHERE digest = ? AND received IS NULL", digest)
    .next();
  return row.done ? undefined : row.value;
}

/** `{bytes}` of each chunk of `digest`, in order. */
export function selectChunks(sql: SqlStorage, digest: Digest): Record<string, SqlStorageValue>[] {
  return sql.exec("SELECT bytes FROM blob_chunks WHERE digest = ? ORDER BY seq", digest).toArray();
}

/** `{size, received}` of an upload still arriving in parts. */
export function selectPartial(
  sql: SqlStorage,
  digest: Digest,
): Record<string, SqlStorageValue> | undefined {
  return sql
    .exec("SELECT size, received FROM blobs WHERE digest = ? AND received IS NOT NULL", digest)
    .toArray()[0];
}

/** `{seq, size}` of each chunk of `digest`, in order, without its bytes. */
export function selectChunkSizes(
  sql: SqlStorage,
  digest: Digest,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      "SELECT seq, length(bytes) AS size FROM blob_chunks WHERE digest = ? ORDER BY seq",
      digest,
    )
    .toArray();
}

/** `{bytes}` of one chunk, or undefined when it is gone. */
export function selectChunk(
  sql: SqlStorage,
  digest: Digest,
  seq: number,
): Record<string, SqlStorageValue> | undefined {
  return sql
    .exec("SELECT bytes FROM blob_chunks WHERE digest = ? AND seq = ?", digest, seq)
    .toArray()[0];
}

/** `{total}`: the distinct bytes the artifact stores, every blob counted once. */
export function selectStoredBytes(sql: SqlStorage): Record<string, SqlStorageValue> {
  return sql.exec("SELECT coalesce(sum(size), 0) AS total FROM blobs").one();
}

/** `{digest}` of each blob no revision, held base revision or recorded base preview lists, uploaded before `cutoff` (ISO 8601 UTC). */
export function selectUnlistedBefore(
  sql: SqlStorage,
  cutoff: string,
): Record<string, SqlStorageValue>[] {
  return sql
    .exec(
      `SELECT digest FROM blobs b WHERE created_at < ?
       AND NOT EXISTS (SELECT 1 FROM revision_files f WHERE f.digest = b.digest)
       AND NOT EXISTS (SELECT 1 FROM base_revision_files f WHERE f.digest = b.digest)
       AND NOT EXISTS (SELECT 1 FROM base_previews p WHERE p.digest = b.digest)`,
      cutoff,
    )
    .toArray();
}

/** `{created_at}` of the oldest blob nothing lists, or undefined when every blob is listed. */
export function selectOldestUnlisted(sql: SqlStorage): Record<string, SqlStorageValue> | undefined {
  const row = sql
    .exec(
      `SELECT min(created_at) AS created_at FROM blobs b
       WHERE NOT EXISTS (SELECT 1 FROM revision_files f WHERE f.digest = b.digest)
       AND NOT EXISTS (SELECT 1 FROM base_revision_files f WHERE f.digest = b.digest)
       AND NOT EXISTS (SELECT 1 FROM base_previews p WHERE p.digest = b.digest)`,
    )
    .one();
  return row["created_at"] === null ? undefined : row;
}
