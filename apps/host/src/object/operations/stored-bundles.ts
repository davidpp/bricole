import { day } from "@bricole/protocol/constants";
import {
  ActorId,
  ArtifactId,
  ConnectionId,
  Digest,
  Manifest,
  Revision,
  ToolList,
  codePaths,
  type Binding,
  type ErrorBody,
  type InlineContent,
  type Issue,
  type ManifestFile,
  type Result,
} from "@bricole/protocol";
import type { Limits } from "@bricole/protocol/limits";
import {
  decodedLength,
  artifactLimitExceeded,
  fileLimitExceeded,
  inlineLimitExceeded,
  jsonIssues,
  listIssues,
  sizeIssues,
  statementLimitExceeded,
} from "../../domain/manifest";
import type { Servable } from "../../domain/serve";
import type { RevisionRecord } from "./stored-wire";
import { selectStoredBytes } from "../storage/blob-read";
import { selectFromBase } from "../storage/base-read";
import { clearFromBase } from "../storage/base-write";
import type { ObjectContext } from "../context";
import { sqliteBundleStore, type BundleStore } from "../storage/bundle-store";
import {
  selectArtifact,
  selectRevision,
  selectRevisionFile,
  selectRevisionFiles,
  selectRevisionTools,
} from "../storage/revision-read";
import {
  readBasePreview,
  readRecordedBase,
  servedFields,
  servedManifest,
  type RecordedBase,
  type Served,
} from "./stored-base";

// Shared reading of the bundle store and revisions, for every operation that needs them (each may
// import it): a stored row is parsed by a protocol schema here before an operation
// trusts it, and a row that fails to parse is corrupt storage, so it throws. Slices 3 and 4 read
// the head, its files and their bytes through these exports; their shapes are kept stable.

/**
 * A revision as the object releases it; the edge adds `url`, which only it can form. Its registry
 * is the list as stored, never parsed again under today's rules.
 */
export type ArtifactView = RevisionRecord;

/** A tool registry as stored with its revision: a list of objects, checked when it was produced. */
export type StoredTools = ReturnType<typeof ToolList.parse>;

/** One saved revision, decoded: its manifest whole, its files in manifest order. */
export type StoredRevision = {
  readonly id: ArtifactId;
  readonly revision: Revision;
  readonly title: string;
  readonly author: ActorId;
  readonly via: ConnectionId | undefined;
  readonly manifest: Manifest;
  readonly manifestDigest: Digest;
  /** The earlier revision this one repeats, for a recognizable rollback. */
  readonly rollbackOf: Revision | undefined;
  readonly createdAt: string;
  /** The tool registry stored with it, for a revision whose manifest sets mcp. */
  readonly tools: StoredTools | undefined;
  /** For a based revision, the base it recorded at publish. */
  readonly base: RecordedBase | undefined;
};

const text = (value: SqlStorageValue | undefined, what: string): string => {
  if (typeof value !== "string") throw new Error(`${what} is not text`);
  return value;
};

/** The artifact's ID and head revision, or undefined before create has written them. */
export function readArtifactHead(
  sql: SqlStorage,
): { readonly id: ArtifactId; readonly head: Revision } | undefined {
  const row = selectArtifact(sql);
  return row && { id: ArtifactId.parse(row["id"]), head: Revision.parse(row["head"]) };
}

/** Revision `revision`, or undefined when the artifact has no such revision. */
export function readStoredRevision(sql: SqlStorage, revision: number): StoredRevision | undefined {
  const artifact = readArtifactHead(sql);
  const row = artifact && selectRevision(sql, revision);
  if (artifact === undefined || row === undefined) return undefined;
  const fields: unknown = JSON.parse(text(row["manifest"], `revision ${revision}'s manifest`));
  if (typeof fields !== "object" || fields === null)
    throw new Error(`revision ${revision}'s manifest is not an object`);
  const manifest = Manifest.parse({ ...fields, files: selectRevisionFiles(sql, revision) });
  const registry = selectRevisionTools(sql, revision);
  return {
    id: artifact.id,
    revision: Revision.parse(row["revision"]),
    title: text(row["title"], `revision ${revision}'s title`),
    author: ActorId.parse(row["author"]),
    via: row["via"] === null ? undefined : ConnectionId.parse(row["via"]),
    manifest,
    manifestDigest: Digest.parse(row["manifest_digest"]),
    rollbackOf: row["rollback_of"] === null ? undefined : Revision.parse(row["rollback_of"]),
    createdAt: text(row["created_at"], `revision ${revision}'s time`),
    tools:
      registry === undefined
        ? undefined
        : ToolList.parse(JSON.parse(text(registry["registry"], "a tool registry"))),
    base: manifest.base === undefined ? undefined : readRecordedBase(sql, revision),
  };
}

/** The head revision, or undefined before create. */
export function readHeadRevision(sql: SqlStorage): StoredRevision | undefined {
  const artifact = readArtifactHead(sql);
  return artifact && readStoredRevision(sql, artifact.head);
}

const ManifestFields = Manifest.omit({ files: true });

/**
 * The head's manifest without its files, as it serves: the revisions.manifest column alone, or for
 * a based head its effective fields over the base revision it serves. Undefined
 * before a head, or while a based head serves no base revision yet. Read on every gated call, so
 * it decodes no file rows.
 */
export function readHeadManifest(sql: SqlStorage): Omit<Manifest, "files"> | undefined {
  const artifact = readArtifactHead(sql);
  const stored = artifact && readRevisionManifest(sql, artifact.head);
  return stored && servedFields(sql, artifact.head, artifact.head, stored);
}

/**
 * The whole manifest `revision` serves: its own, or a based revision's effective manifest, with
 * the instance's paths its base takes. Undefined when it does not exist or its base revision is
 * not held.
 */
export function readServedManifest(sql: SqlStorage, revision: Revision): Served | undefined {
  const stored = readStoredRevision(sql, revision);
  const head = readArtifactHead(sql)?.head;
  return stored && head && servedManifest(sql, revision, head, stored.manifest);
}

export function readRevisionManifest(
  sql: SqlStorage,
  revision: Revision,
): Omit<Manifest, "files"> | undefined {
  const row = selectRevision(sql, revision);
  return row && ManifestFields.parse(JSON.parse(text(row["manifest"], "the revision's manifest")));
}

/** What the head declares: the gate's `requires` and the event stream follow it. */
export function headBindings(sql: SqlStorage): readonly Binding[] {
  return readHeadManifest(sql)?.bindings ?? [];
}

/**
 * What serving needs of revision `revision`, the head or a pinned one, or undefined when it does
 * not exist or has no file to serve.
 */
export function readRevisionServable(sql: SqlStorage, revision: Revision): Servable | undefined {
  const manifest = readServedManifest(sql, revision)?.manifest;
  if (manifest === undefined) return undefined;
  if (manifest.files.length === 0 && manifest.server === undefined) return undefined;
  const code = codePaths(manifest);
  return {
    assets: new Set(manifest.files.map((file) => file.path).filter((path) => !code.has(path))),
    entry: manifest.entry,
    fallback: manifest.fallback,
    server: manifest.server !== undefined,
  };
}

/** What serving needs of the head, or undefined before the head has any file to serve. */
export function readServable(sql: SqlStorage): Servable | undefined {
  const head = readArtifactHead(sql);
  return head && readRevisionServable(sql, head.head);
}

function decodeFile(row: Record<string, SqlStorageValue>): ManifestFile {
  const size = row["size"];
  if (typeof size !== "number") throw new Error("a file's size is not a number");
  return {
    path: text(row["path"], "a file's path"),
    digest: Digest.parse(row["digest"]),
    size,
    type: text(row["type"], "a file's type"),
  };
}

/**
 * Any file `revision` lists at `path`, assets, modules and migrations alike: slice 3 loads code by
 * it. Undefined when that revision lists no such path.
 */
export function readRevisionFile(
  sql: SqlStorage,
  revision: Revision,
  path: string,
): ManifestFile | undefined {
  const row = selectRevisionFile(sql, revision, path);
  return row && decodeFile(row);
}

/**
 * The asset `revision` serves at `path`: a listed file that is not server code or a migration,
 * which are never served. Slice 4 serves the head and pinned history by it.
 */
export function readRevisionAsset(
  sql: SqlStorage,
  revision: Revision,
  path: string,
): ManifestFile | undefined {
  if (readRevisionManifest(sql, revision)?.base === undefined) {
    const file = readRevisionFile(sql, revision, path);
    if (file === undefined) return undefined;
    const stored = readStoredRevision(sql, revision);
    return stored !== undefined && !codePaths(stored.manifest).has(path) ? file : undefined;
  }
  // A based revision serves its effective manifest, where the base's file wins a shared path.
  const manifest = readServedManifest(sql, revision)?.manifest;
  if (manifest === undefined || codePaths(manifest).has(path)) return undefined;
  return manifest.files.find((file) => file.path === path);
}

/**
 * The file the head names as its preview, or undefined when it names none. Publish
 * checked that it is a raster asset of at most 1 MiB.
 */
export function readHeadPreview(sql: SqlStorage): ManifestFile | undefined {
  const head = readArtifactHead(sql)?.head;
  if (head === undefined) return undefined;
  const manifest = readHeadManifest(sql);
  if (manifest !== undefined)
    return manifest.preview === undefined
      ? undefined
      : readRevisionAsset(sql, head, manifest.preview);
  // A based head that serves no base revision yet: its own preview, which is one of
  // its own files, or else the base's that its create copied. No advance runs for a cover.
  const own = readRevisionManifest(sql, head)?.preview;
  return own === undefined ? readBasePreview(sql, head) : readRevisionFile(sql, head, own);
}

/**
 * The skill file the head's manifest names, its base's for a based head, or
 * undefined when it names none or its base revision is not held yet.
 */
export function readHeadSkill(sql: SqlStorage): ManifestFile | undefined {
  const head = readArtifactHead(sql)?.head;
  if (head === undefined) return undefined;
  const skill = readHeadManifest(sql)?.skill;
  return skill === undefined ? undefined : readRevisionAsset(sql, head, skill);
}

/**
 * Whether the artifact holds `digest` as its own: stored, and not only because a base listed it.
 * A publish or create counts nothing else as stored, so listing a base's code digest as an asset
 * cannot read it out; uploading the bytes proves the publisher holds them.
 */
export function ownsDigest(sql: SqlStorage, digest: Digest): boolean {
  return sqliteBundleStore(sql).has(digest) && !selectFromBase(sql, digest);
}

/** This artifact's bundle store. Every read and write of bytes goes through it. */
export function bundleStore(sql: SqlStorage): BundleStore {
  return sqliteBundleStore(sql);
}

/** A stored blob's bytes, reassembled from its chunks; undefined when the digest is not stored. */
export function readBlobBytes(sql: SqlStorage, digest: Digest): Uint8Array | undefined {
  return sqliteBundleStore(sql).get(digest);
}

/** Up to this many bytes are answered from memory; more are streamed a chunk at a time. */
const wholeBytes = 8 * 1024 * 1024;

/** A stored blob's bytes from `start` up to `end`, as a response body of exactly that length. */
export function blobBody(sql: SqlStorage, digest: Digest, start: number, end: number): BodyInit {
  const chunks = sqliteBundleStore(sql).read(digest, start, end);
  const length = end - start;
  if (length <= wholeBytes) {
    const out = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
    return out;
  }
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const next = chunks.next();
        if (next.done === true) controller.close();
        else controller.enqueue(next.value);
      },
    },
    { highWaterMark: 0 },
  );
  // A plain stream has no length, so the answer would lose its Content-Length.
  return body.pipeThrough(new FixedLengthStream(length));
}

/** `sha256:` and the lowercase hex SHA-256 of `bytes`, as a manifest names a file. */
export async function sha256(bytes: Uint8Array | string): Promise<Digest> {
  const input = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  return Digest.parse(`sha256:${[...hash].map((b) => b.toString(16).padStart(2, "0")).join("")}`);
}

/**
 * A stored revision as reads answer it, its author named by the directory. Called only after the
 * operation's grant check, so a name is released only with an answer the caller was allowed.
 */
export async function viewOf(
  context: ObjectContext,
  stored: StoredRevision,
): Promise<ArtifactView> {
  const [author] = await context.directory.named([stored.author]);
  // Actors are never deleted, and only an authenticated actor writes a revision.
  if (author === undefined) throw new Error(`author ${stored.author} is not in the directory`);
  return {
    id: stored.id,
    revision: stored.revision,
    title: stored.title,
    createdAt: stored.createdAt,
    author,
    // Labelled by its ID: nothing here names the connection.
    ...(stored.via === undefined ? {} : { via: { id: stored.via, label: stored.via } }),
    manifest: stored.manifest,
    manifestDigest: stored.manifestDigest,
    ...(stored.tools === undefined ? {} : { tools: stored.tools }),
    ...(stored.base === undefined ? {} : { base: stored.base }),
  };
}

/** Bytes a request carried inline, each hashed and found to match its digest. */
export type Inline = ReadonlyMap<Digest, Uint8Array>;

export function inlineBytes(inline: Inline): number {
  let total = 0;
  for (const bytes of inline.values()) total += bytes.byteLength;
  return total;
}

type InlineRefusal = ErrorBody<"invalid-request" | "too-large">;

/**
 * Decodes and hashes each entry of a request's inline content, refusing one whose
 * bytes do not match the digest it is keyed by. The `inlineBytes` budget is counted before each
 * entry is decoded, so content past it is refused without decoding the rest. It stores nothing:
 * the operation calls it after its gate and stores the bytes with `storeInline`.
 */
export async function decodeInline(
  content: InlineContent | undefined,
  publish: Limits["publish"],
): Promise<Result<Inline, InlineRefusal>> {
  const inline = new Map<Digest, Uint8Array>();
  const issues: Issue[] = [];
  let total = 0;
  for (const [key, entry] of Object.entries(content ?? {})) {
    total += decodedLength(entry);
    const exceeded = inlineLimitExceeded(publish, total);
    if (exceeded !== undefined)
      return { ok: false, error: { error: "too-large", message: exceeded } };
    const digest = Digest.parse(key);
    let bytes: Uint8Array;
    if ("utf8" in entry) bytes = new TextEncoder().encode(entry.utf8);
    else {
      try {
        bytes = Uint8Array.from(atob(entry.base64), (char) => char.charCodeAt(0));
      } catch {
        issues.push({ path: `content.${digest}`, message: "base64 that does not decode" });
        continue;
      }
    }
    if ((await sha256(bytes)) !== digest)
      issues.push({ path: `content.${digest}`, message: "these bytes have another digest" });
    else inline.set(digest, bytes);
  }
  if (issues.length > 0)
    return {
      ok: false,
      error: {
        error: "invalid-request",
        message: `Each inline file is keyed by the digest of its own bytes. ${listIssues(issues)}`,
        issues,
      },
    };
  return { ok: true, value: inline };
}

/** The 413 when storing `adding` new bytes would pass the artifact's `artifactBytes` of distinct bytes. */
export function artifactRoom(
  sql: SqlStorage,
  adding: number,
  publish: Limits["publish"],
): ErrorBody<"too-large"> | undefined {
  const total = selectStoredBytes(sql)["total"];
  if (typeof total !== "number") throw new Error("stored bytes are not a number");
  const exceeded = artifactLimitExceeded(publish, total, adding);
  return exceeded === undefined ? undefined : { error: "too-large", message: exceeded };
}

/**
 * Stores inline bytes the store lacks, inside the caller's transaction, and answers how many it
 * stored, so the caller can schedule their cleanup. Every entry is within `fileBytes`, since inline
 * bytes arrive whether or not they are held; those the store lacks fit the artifact's limit.
 */
export function storeInline(
  sql: SqlStorage,
  inline: Inline,
  publish: Limits["publish"],
): Result<number, ErrorBody<"too-large">> {
  // Every inline entry arrives, held or not, as an upload does, so each is judged before any is
  // skipped as stored or clears a base's mark.
  for (const bytes of inline.values()) {
    const exceeded = fileLimitExceeded(publish, bytes.byteLength);
    if (exceeded !== undefined)
      return { ok: false, error: { error: "too-large", message: exceeded } };
  }
  const store = sqliteBundleStore(sql);
  const adding = [...inline].filter(([digest]) => !store.has(digest));
  const refused = artifactRoom(
    sql,
    adding.reduce((sum, [, bytes]) => sum + bytes.byteLength, 0),
    publish,
  );
  if (refused !== undefined) return { ok: false, error: refused };
  for (const [digest, bytes] of adding) store.put(digest, bytes);
  // Bytes sent inline prove the sender holds them, so a base's copy becomes the artifact's own.
  for (const digest of inline.keys()) clearFromBase(sql, digest);
  return { ok: true, value: adding.length };
}

/** The 400 when a listed file's stored bytes are not the size its manifest entry gives. */
export function sizeRefusal(
  sql: SqlStorage,
  manifest: Manifest,
  inline: Inline = new Map(),
): ErrorBody<"invalid-request"> | undefined {
  const store = sqliteBundleStore(sql);
  const issues = sizeIssues(
    manifest,
    (digest) => inline.get(digest)?.byteLength ?? store.size(digest),
  );
  return issues.length === 0
    ? undefined
    : {
        error: "invalid-request",
        message: `Each file's size is the byte length of its bytes. ${listIssues(issues)}`,
        issues,
      };
}

/**
 * Wakes the alarm no later than a day from now, leaving an earlier one as it is, so a blob stored
 * now and never listed is cleaned up.
 */
export async function scheduleCleanup(storage: DurableObjectStorage): Promise<void> {
  const at = Date.now() + unlistedBlobLifetime;
  const current = await storage.getAlarm();
  if (current === null || current > at) await storage.setAlarm(at);
}

/** How long an unlisted blob is kept after its upload. */
export const unlistedBlobLifetime = day;

/**
 * The 400 when a request's manifest holds JSON with no exact form, a number that is not finite or
 * a lone surrogate, which would give two requests one digest. Checked before any digest is taken.
 */
export function jsonRefusal(manifest: Manifest): ErrorBody<"invalid-request"> | undefined {
  const issues = jsonIssues(manifest, "manifest");
  return issues.length === 0
    ? undefined
    : {
        error: "invalid-request",
        message: `The manifest holds JSON that cannot be written exactly. ${listIssues(issues)}`,
        issues,
      };
}

/**
 * The 413 when a stored migration file holds a statement longer than the runner can execute,
 * found before anything is provisioned or applied. Unstored files are judged once they arrive.
 */
export function statementRefusal(
  sql: SqlStorage,
  manifest: Manifest,
): ErrorBody<"too-large"> | undefined {
  const store = sqliteBundleStore(sql);
  const digests = new Map(manifest.files.map((file) => [file.path, file.digest] as const));
  for (const { path } of manifest.migrations ?? []) {
    const digest = digests.get(path);
    const bytes = digest && store.get(digest);
    if (bytes === undefined) continue;
    const exceeded = statementLimitExceeded(path, new TextDecoder().decode(bytes));
    if (exceeded !== undefined) return { error: "too-large", message: exceeded };
  }
  return undefined;
}
