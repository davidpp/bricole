import type { Digest } from "@bricole/protocol";
import { ceilings } from "@bricole/protocol/limits";
import {
  selectBlobExists,
  selectBlobSize,
  selectChunk,
  selectChunks,
  selectChunkSizes,
  selectPartial,
} from "./blob-read";
import { deleteBlob, insertBlob, insertChunk, insertPartial, setReceived } from "./blob-write";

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
  /**
   * The bytes from `start` up to `end`, one chunk in memory at a time, whether or not the upload
   * is complete. Throws when a chunk is gone, since a reader was promised its length.
   */
  read(digest: Digest, start: number, end: number): Generator<Uint8Array, void>;
  /** An upload still arriving in parts. */
  partial(digest: Digest): Partial | undefined;
  /** Starts an upload of `size` bytes in parts. */
  begin(digest: Digest, size: number): void;
  /** Adds the next bytes of a partial upload and answers how many have arrived. */
  append(digest: Digest, bytes: Uint8Array): number;
  /** Makes a partial upload a stored blob, once the caller has checked its digest. */
  finish(digest: Digest): void;
  /** Drops a partial upload; a stored blob is left alone. */
  discard(digest: Digest): void;
};

export type Partial = { readonly size: number; readonly received: number };

const mebibyte = 1024 * 1024;

/**
 * The most whole MiB one row of Durable Object SQLite holds, leaving the rest of the row's ceiling
 * for its digest and sequence number.
 */
const chunkBytes = Math.floor(ceilings.doRowBytes.value / mebibyte) * mebibyte;

const count = (value: SqlStorageValue | undefined, what: string): number => {
  if (typeof value !== "number") throw new Error(`${what} is not a number`);
  return value;
};

/** The bundle store in the supervisor's own SQLite, over blobs and blob_chunks. */
export function sqliteBundleStore(sql: SqlStorage): BundleStore {
  const partial = (digest: Digest): Partial | undefined => {
    const row = selectPartial(sql, digest);
    return (
      row && {
        size: count(row["size"], `${digest}'s size`),
        received: count(row["received"], `${digest}'s received bytes`),
      }
    );
  };
  const insertChunks = (digest: Digest, from: number, bytes: Uint8Array) => {
    for (let at = 0; at * chunkBytes < bytes.byteLength; at++)
      insertChunk(
        sql,
        digest,
        from + at,
        bytes.slice(at * chunkBytes, (at + 1) * chunkBytes).buffer as ArrayBuffer,
      );
  };
  return {
    partial,
    begin: (digest, size) => insertPartial(sql, digest, size, new Date().toISOString()),
    append(digest, bytes) {
      const held = partial(digest);
      if (held === undefined) throw new Error(`${digest} has no upload in parts`);
      insertChunks(digest, selectChunkSizes(sql, digest).length, bytes);
      const received = held.received + bytes.byteLength;
      setReceived(sql, digest, received);
      return received;
    },
    finish: (digest) => setReceived(sql, digest, null),
    discard(digest) {
      if (partial(digest) !== undefined) deleteBlob(sql, digest);
    },
    *read(digest, start, end) {
      let at = 0;
      for (const row of selectChunkSizes(sql, digest)) {
        const from = at;
        at += count(row["size"], `a chunk of ${digest}'s size`);
        if (at <= start) continue;
        if (from >= end) return;
        const bytes = selectChunk(sql, digest, count(row["seq"], "a chunk's place"))?.["bytes"];
        if (!(bytes instanceof ArrayBuffer)) throw new Error(`a chunk of ${digest} is missing`);
        yield new Uint8Array(bytes).subarray(Math.max(0, start - from), end - from);
      }
      if (at < end) throw new Error(`${digest} holds ${at} bytes, not ${end}`);
    },
    has: (digest) => selectBlobExists(sql, digest),
    size(digest) {
      const size = selectBlobSize(sql, digest)?.["size"];
      if (size !== undefined && typeof size !== "number")
        throw new Error(`${digest}'s size is not a number`);
      return size;
    },
    put(digest, bytes) {
      if (selectBlobExists(sql, digest)) return;
      // The whole file supersedes whatever parts of it had arrived.
      if (partial(digest) !== undefined) deleteBlob(sql, digest);
      insertBlob(sql, digest, bytes.byteLength, new Date().toISOString());
      insertChunks(digest, 0, bytes);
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
