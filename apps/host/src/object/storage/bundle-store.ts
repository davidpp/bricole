import type { Digest } from "@bricole/protocol";
import { ceilings } from "@bricole/protocol/limits";
import { selectBlobExists, selectBlobSize, selectChunks } from "./blob-read";
import { insertBlob, insertChunk } from "./blob-write";

// Where the host keeps bundle bytes: content-addressed, once per artifact however many revisions
// list them, in chunks because one row cannot hold every file. Reads join whatever chunks a blob
// has, so blobs stored at another chunk size read back the same.
// Every read and write of bytes goes through this interface, so an R2 backend can replace this
// implementation without changing its callers.

export type BundleStore = {
  has(digest: Digest): boolean;
  /** How many bytes are stored under `digest`, or undefined when none are. */
  size(digest: Digest): number | undefined;
  /** Stores bytes whose digest the caller has computed, unless that digest is already stored. */
  put(digest: Digest, bytes: Uint8Array): void;
  get(digest: Digest): Uint8Array | undefined;
};

const mebibyte = 1024 * 1024;

/**
 * The most whole MiB one row of Durable Object SQLite holds, leaving the rest of the row's ceiling
 * for its digest and sequence number.
 */
const chunkBytes = Math.floor(ceilings.doRowBytes.value / mebibyte) * mebibyte;

/** The bundle store in the supervisor's own SQLite, over blobs and blob_chunks. */
export function sqliteBundleStore(sql: SqlStorage): BundleStore {
  return {
    has: (digest) => selectBlobExists(sql, digest),
    size(digest) {
      const size = selectBlobSize(sql, digest)?.["size"];
      if (size !== undefined && typeof size !== "number")
        throw new Error(`${digest}'s size is not a number`);
      return size;
    },
    put(digest, bytes) {
      if (selectBlobExists(sql, digest)) return;
      insertBlob(sql, digest, bytes.byteLength, new Date().toISOString());
      for (let seq = 0; seq * chunkBytes < bytes.byteLength; seq++)
        insertChunk(sql, digest, seq, bytes.slice(seq * chunkBytes, (seq + 1) * chunkBytes).buffer);
    },
    get(digest) {
      if (!selectBlobExists(sql, digest)) return undefined;
      const chunks = selectChunks(sql, digest).map(({ bytes }) => {
        if (!(bytes instanceof ArrayBuffer)) throw new Error(`a chunk of ${digest} is not bytes`);
        return new Uint8Array(bytes);
      });
      const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
      let at = 0;
      for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.byteLength;
      }
      return out;
    },
  };
}
