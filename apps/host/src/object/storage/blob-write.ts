import type { Digest } from "@bricole/protocol";

/** Records a blob of `size` bytes. Its chunks follow in the same transaction. */
export function insertBlob(sql: SqlStorage, digest: Digest, size: number, createdAt: string): void {
  sql.exec(
    "INSERT INTO blobs (digest, size, created_at) VALUES (?, ?, ?)",
    digest,
    size,
    createdAt,
  );
}

export function insertChunk(
  sql: SqlStorage,
  digest: Digest,
  seq: number,
  bytes: ArrayBuffer,
): void {
  sql.exec("INSERT INTO blob_chunks (digest, seq, bytes) VALUES (?, ?, ?)", digest, seq, bytes);
}

/**
 * Deletes a blob and its chunks. revision_files' and base_revision_files' keys refuse this for a blob a revision lists, so
 * only an unlisted upload can go.
 */
export function deleteBlob(sql: SqlStorage, digest: Digest): void {
  // A base's copy interrupted before its file list was held leaves only its mark behind.
  sql.exec("DELETE FROM base_blobs WHERE digest = ?", digest);
  sql.exec("DELETE FROM blob_chunks WHERE digest = ?", digest);
  sql.exec("DELETE FROM blobs WHERE digest = ?", digest);
}
