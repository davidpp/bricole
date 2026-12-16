// Uploaded files: images, attachments and the CSV a chart cites. The platform gives app code no
// file storage yet (`files` is refused), so the bytes live in this
// document's own SQLite, cut into chunks well under a row's limit. A file is written once, in one
// call or across several (`more`), and never changes; new bytes are a new file. Reading decides
// how bytes are served: only raster pictures are shown inline on this origin, which holds every
// reader's session; anything else, SVG and HTML included, downloads.
import { suggestOnlyMessage, suggestsOnly } from "./suggestions";
import { and, asc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import { idPattern } from "./doc/schema";
import { pictureTypes } from "./pictures";
import { type Database, fileChunks, files } from "./schema";
import { authorOf, type Caller, forbidden, invalid, type Outcome } from "./store";

/** The largest file this document stores. */
export const maxFileBytes = 10 * 1024 * 1024;
/**
 * The bytes of one chunk row. Measured December 4, 2026 on a local host under `bun run dev`: one
 * row took 8 MiB and read back whole, and 16 MiB failed, which matches the 8 MB row cap Durable
 * Objects document (D1 and some pages say 2 MB). The 64 KiB first guessed came from the 100 KB SQL
 * statement limit, which bound bytes do not count against. 1 MiB stays under either cap.
 */
export const chunkBytes = 1024 * 1024;
export const maxNameLength = 200;
/**
 * How long an unfinished upload waits for its next part before it is reclaimed. Nothing cites a
 * file until it is complete, so dropping one never touches a document or its history.
 */
export const abandonedAfterMs = 24 * 60 * 60 * 1000;
/** An origin's JSON at most: the uploader's claim, shown to readers whole. */
export const maxOriginBytes = 4096;

export type FileMeta = {
  file: string;
  name: string;
  type: string;
  size: number;
  width: number | null;
  height: number | null;
  origin: Record<string, unknown> | null;
  complete: boolean;
  at: string;
};

type FileRow = typeof files.$inferSelect;

/** A new file id: `f` and twelve base-36 characters, random. */
export function newFileId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return "f" + Array.from(bytes, (byte) => (byte % 36).toString(36)).join("");
}

const metaOf = (row: FileRow): FileMeta => ({
  file: row.id,
  name: row.name,
  type: row.type,
  size: row.size,
  width: row.width,
  height: row.height,
  origin: row.origin === null ? null : (JSON.parse(row.origin) as Record<string, unknown>),
  complete: row.complete,
  at: row.at,
});

const be16 = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const be32 = (b: Uint8Array, at: number) => ((be16(b, at) << 16) | be16(b, at + 2)) >>> 0;
const le16 = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const le24 = (b: Uint8Array, at: number) => le16(b, at) | ((b[at + 2] ?? 0) << 16);
const ascii = (b: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...b.subarray(at, at + length));

/**
 * A picture's media type and size in pixels, read from its first bytes, whatever it was uploaded
 * as. Undefined for anything that is not a PNG, JPEG, GIF or WebP.
 */
export function sniffPicture(
  head: Uint8Array,
): { type: (typeof pictureTypes)[number]; width: number; height: number } | undefined {
  if (ascii(head, 1, 3) === "PNG" && ascii(head, 12, 4) === "IHDR")
    return { type: "image/png", width: be32(head, 16), height: be32(head, 20) };
  if (ascii(head, 0, 4) === "GIF8")
    return { type: "image/gif", width: le16(head, 6), height: le16(head, 8) };
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 4) === "WEBP") {
    const kind = ascii(head, 12, 4);
    if (kind === "VP8 ")
      return {
        type: "image/webp",
        width: le16(head, 26) & 0x3fff,
        height: le16(head, 28) & 0x3fff,
      };
    if (kind === "VP8L") {
      const bits =
        (head[21] ?? 0) |
        ((head[22] ?? 0) << 8) |
        ((head[23] ?? 0) << 16) |
        ((head[24] ?? 0) << 24);
      return {
        type: "image/webp",
        width: (bits & 0x3fff) + 1,
        height: ((bits >>> 14) & 0x3fff) + 1,
      };
    }
    if (kind === "VP8X")
      return { type: "image/webp", width: le24(head, 24) + 1, height: le24(head, 27) + 1 };
    return undefined;
  }
  if (head[0] === 0xff && head[1] === 0xd8) {
    // Walk the markers to the first start-of-frame, which holds the size.
    let at = 2;
    while (at + 9 < head.length) {
      if (head[at] !== 0xff) return undefined;
      const marker = head[at + 1] ?? 0;
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
        at += 2;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { type: "image/jpeg", width: be16(head, at + 7), height: be16(head, at + 5) };
      at += 2 + be16(head, at + 2);
    }
  }
  return undefined;
}

/** A media type as an uploader names it: a plain type/subtype, lowercase. */
const typePattern = /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,63}$/;

function readOrigin(value: unknown): Outcome<string | null> {
  if (value === undefined || value === null) return { ok: true, value: null };
  const origin = value as Record<string, unknown>;
  if (
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof origin["tool"] !== "string" ||
    origin["tool"].length > 100 ||
    (origin["connector"] !== undefined &&
      (typeof origin["connector"] !== "string" || origin["connector"].length > 100)) ||
    (origin["args"] !== undefined &&
      (typeof origin["args"] !== "object" ||
        origin["args"] === null ||
        Array.isArray(origin["args"]))) ||
    Object.keys(origin).some((key) => !["tool", "connector", "args"].includes(key))
  )
    return invalid("origin is {tool, connector?, args?}: the tool call that produced the bytes.");
  const text = JSON.stringify(origin);
  if (new TextEncoder().encode(text).length > maxOriginBytes)
    return invalid(`origin's JSON is at most ${maxOriginBytes} bytes.`);
  return { ok: true, value: text };
}

export type Upload = {
  /** Continue this unfinished file rather than start one. */
  file?: string;
  /**
   * Where a continuation's bytes go: the file's size when the part was sent. A part that is
   * already stored there, sent again, changes nothing; any other offset is refused.
   */
  offset?: number;
  name?: string;
  type?: string;
  origin?: unknown;
  bytes: Uint8Array;
  /** More bytes follow in another call; the file is not complete until a call without it. */
  more?: boolean;
};

const tooLarge = (): Outcome<never> => ({
  ok: false,
  error: "too-large",
  message: `A file is at most ${maxFileBytes / 1024 / 1024} MiB.`,
});

/** Stores an upload, or the next part of one. Answers the file as it now stands. */
export function storeFile(
  db: Database,
  caller: Caller,
  upload: Upload,
  now: Date,
): Outcome<FileMeta> {
  if (!caller.can("data.write")) return forbidden();
  // Refused before anything is written: a transaction that returns a refusal still commits.
  if (upload.bytes.length === 0 && (upload.more === true || upload.file === undefined))
    return invalid(
      upload.more === true ? "A part carries bytes." : "A file holds at least one byte.",
    );
  if (upload.bytes.length > maxFileBytes) return tooLarge();
  if (
    upload.file !== undefined &&
    (typeof upload.offset !== "number" || !Number.isSafeInteger(upload.offset) || upload.offset < 0)
  )
    return invalid(
      "A part names its offset: the file's size before it, as the last part answered.",
    );
  if (upload.file === undefined && upload.offset !== undefined && upload.offset !== 0)
    return invalid("A file's first part is at offset 0.");
  return db.transaction((tx) => {
    reclaimAbandoned(tx, now);
    let row: FileRow;
    if (upload.file !== undefined) {
      const found = tx.select().from(files).where(eq(files.id, upload.file)).get();
      if (found === undefined) return invalid(`No file ${upload.file} is being uploaded.`);
      if (found.by !== authorOf(caller))
        return invalid(`File ${upload.file} is being uploaded by someone else.`);
      const offset = upload.offset as number;
      // A part sent again, after its answer was lost, is already there: answer as things stand.
      if (offset < found.size || found.complete) {
        const end = offset + upload.bytes.length;
        const again =
          end <= found.size &&
          sameBytes(readBytes(tx, found.id, end, offset), upload.bytes) &&
          // A retried last part completes the file; a retried middle part leaves it open.
          (end < found.size || found.complete === (upload.more !== true));
        if (again) return { ok: true, value: metaOf(found) };
        if (found.complete)
          return invalid(`File ${upload.file} is complete; new bytes are a new file.`);
      }
      if (offset !== found.size)
        return {
          ok: false,
          error: "conflict",
          message: `File ${upload.file} holds ${found.size} bytes, so its next part is at offset ${found.size}, not ${offset}.`,
        };
      row = found;
    } else {
      const name = upload.name?.trim() ?? "";
      if (
        name === "" ||
        name.length > maxNameLength ||
        Array.from(name).some((char) => char.charCodeAt(0) < 0x20 || char === "/" || char === "\\")
      )
        return invalid(`A file's name is 1 to ${maxNameLength} characters, with no slash.`);
      const type = (upload.type ?? "application/octet-stream").toLowerCase();
      if (!typePattern.test(type)) return invalid("type is a media type such as image/png.");
      const origin = readOrigin(upload.origin);
      if (!origin.ok) return origin;
      row = {
        id: newFileId(),
        name,
        type,
        size: 0,
        width: null,
        height: null,
        origin: origin.value,
        chunks: 0,
        complete: false,
        by: authorOf(caller),
        at: now.toISOString(),
      };
    }
    // Only a continuation gets here over the cap, so this refusal leaves its file as it was.
    const size = row.size + upload.bytes.length;
    if (size > maxFileBytes) return tooLarge();
    if (upload.file === undefined) tx.insert(files).values(row).run();
    let chunks = row.chunks;
    for (let at = 0; at < upload.bytes.length; at += chunkBytes)
      tx.insert(fileChunks)
        .values({ file: row.id, seq: chunks++, data: upload.bytes.subarray(at, at + chunkBytes) })
        .run();
    const complete = upload.more !== true;
    let { type, width, height } = row;
    if (complete) {
      const picture = sniffPicture(readBytes(tx, row.id, 256 * 1024));
      // A picture is served as what its bytes are, never as what it was called.
      if (picture !== undefined) ({ type, width, height } = picture);
      else if ((pictureTypes as readonly string[]).includes(type))
        type = "application/octet-stream";
    }
    // Each accepted part restarts the clock, so an upload still under way is never reclaimed.
    const at = now.toISOString();
    tx.update(files)
      .set({ size, chunks, complete, type, width, height, at })
      .where(eq(files.id, row.id))
      .run();
    return { ok: true, value: metaOf({ ...row, size, chunks, complete, type, width, height, at }) };
  });
}

type Reader = Pick<Database, "select">;

/**
 * Drops every upload with no part accepted for longer than `abandonedAfterMs`, with its chunks. Only an
 * incomplete file goes, and no block may cite one, so a document and its history never lose a file.
 */
function reclaimAbandoned(tx: Pick<Database, "select" | "delete">, now: Date): void {
  const before = new Date(now.getTime() - abandonedAfterMs).toISOString();
  const stale = tx
    .select({ id: files.id })
    .from(files)
    .where(and(eq(files.complete, false), lt(files.at, before)))
    .all()
    .map((row) => row.id);
  if (stale.length === 0) return;
  tx.delete(fileChunks).where(inArray(fileChunks.file, stale)).run();
  tx.delete(files)
    .where(and(inArray(files.id, stale), eq(files.complete, false)))
    .run();
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

/**
 * The file's bytes from `from` up to `limit`, or to its end. Chunks may be of any size (each part
 * is cut on its own), so this walks their lengths in order and reads only the ones it needs.
 */
function readBytes(db: Reader, id: string, limit = Infinity, from = 0): Uint8Array {
  const lengths = db
    .select({ seq: fileChunks.seq, length: sql<number>`length(${fileChunks.data})` })
    .from(fileChunks)
    .where(eq(fileChunks.file, id))
    .orderBy(asc(fileChunks.seq))
    .all();
  let firstSeq = -1;
  let lastSeq = -1;
  let first = 0;
  let start = 0;
  for (const { seq, length } of lengths) {
    if (start >= limit) break;
    if (start + length > from) {
      if (firstSeq < 0) [firstSeq, first] = [seq, start];
      lastSeq = seq;
    }
    start += length;
  }
  const total = Math.max(0, Math.min(limit, start) - from);
  const out = new Uint8Array(total);
  if (total === 0) return out;
  const rows = db
    .select({ data: fileChunks.data })
    .from(fileChunks)
    .where(
      and(eq(fileChunks.file, id), gte(fileChunks.seq, firstSeq), lte(fileChunks.seq, lastSeq)),
    )
    .orderBy(asc(fileChunks.seq))
    .all();
  let at = 0;
  let skip = from - first;
  for (const { data } of rows) {
    const piece = data.subarray(skip, skip + total - at);
    skip = 0;
    out.set(piece, at);
    at += piece.length;
    if (at >= total) break;
  }
  return out;
}

/**
 * An upload's body for `caller`: refused before a byte is read without `data.write`, and read no
 * further than a file's 10 MiB.
 */
export async function receiveUpload(
  caller: Caller,
  request: Request,
): Promise<Outcome<Uint8Array>> {
  if (!caller.can("data.write")) return forbidden();
  // A picture or file can't be suggested, so someone who may only suggest has no use for one.
  if (suggestsOnly(caller)) return { ok: false, error: "forbidden", message: suggestOnlyMessage };
  const bytes = await readLimited(request.body, maxFileBytes);
  return bytes === undefined ? tooLarge() : { ok: true, value: bytes };
}

/**
 * A request body as bytes, read no further than `limit`: a body over it is cancelled at the first
 * chunk past the limit, not buffered. Undefined when it is over.
 */
export async function readLimited(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array | undefined> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const isFileId = (value: unknown): value is string =>
  typeof value === "string" && idPattern.test(value);

/** A complete file's description, for anyone who may read the document. */
export function fileMeta(db: Database, caller: Caller, id: unknown): Outcome<FileMeta> {
  if (!caller.can("data.read")) return forbidden();
  if (!isFileId(id)) return invalid("A file is named by its id.");
  const row = db.select().from(files).where(eq(files.id, id)).get();
  if (row === undefined || !row.complete)
    return { ok: false, error: "invalid-request", message: `No file ${id}.` };
  return { ok: true, value: metaOf(row) };
}

/** A complete file with its bytes. */
export function readFile(
  db: Database,
  caller: Caller,
  id: unknown,
): Outcome<{ meta: FileMeta; bytes: Uint8Array }> {
  const meta = fileMeta(db, caller, id);
  if (!meta.ok) return meta;
  return { ok: true, value: { meta: meta.value, bytes: readBytes(db, meta.value.file) } };
}

/** A complete file as UTF-8 text, as a chart reads its CSV; undefined when there is none. */
export function fileText(db: Database, id: string): string | undefined {
  const row = db.select().from(files).where(eq(files.id, id)).get();
  if (row === undefined || !row.complete) return undefined;
  return new TextDecoder().decode(readBytes(db, id));
}

/** How a file's bytes are answered: inline for a picture, a download for anything else. */
export function fileResponse(meta: FileMeta, bytes: Uint8Array): Response {
  const inline = (pictureTypes as readonly string[]).includes(meta.type);
  const plain = meta.name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "Content-Type": inline ? meta.type : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      // A file never changes, so its id names its bytes for good.
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
