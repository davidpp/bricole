import {
  ArtifactId,
  BaseState,
  Digest,
  Manifest,
  ReleaseChannel,
  Revision,
  ToolList,
  type ManifestFile,
} from "@bricole/protocol";
import { effectiveManifest } from "../../domain/base";
import {
  selectBasePreview,
  selectBaseRevision,
  selectBaseRevisionFiles,
  selectBaseServing,
  selectLastMove,
  selectRevisionBase,
} from "../storage/base-read";

// An instance's base as its own storage holds it: the base each revision
// recorded, the copies of base revisions it holds, and the base revision its head serves now.
// Nothing here reaches the base's object: serving reads only what the instance already copied.

/** The base a based revision recorded at publish: the pin or channel, and the revision resolved. */
export type RecordedBase = {
  readonly artifact: ArtifactId;
  readonly channel?: ReleaseChannel;
  readonly revision: Revision;
};

/** A base revision this instance holds a copy of: its whole manifest and its registry's JSON. */
export type HeldBase = { readonly manifest: Manifest; readonly registry: string | undefined };

/**
 * What a revision serves: its manifest, effective for a based one, the instance's paths its base
 * takes, and for a based one the held base revision it runs.
 */
export type Served = {
  readonly manifest: Manifest;
  readonly shadowed: readonly string[];
  readonly base?: {
    readonly artifact: ArtifactId;
    readonly revision: Revision;
    readonly held: HeldBase;
  };
};

/** The pending part of `baseState`. */
export type BasePending = NonNullable<BaseState["pending"]>;

const ManifestFields = Manifest.omit({ files: true });

export function readRecordedBase(sql: SqlStorage, revision: number): RecordedBase | undefined {
  const row = selectRevisionBase(sql, revision);
  if (row === undefined) return undefined;
  return {
    artifact: ArtifactId.parse(row["artifact"]),
    ...(row["channel"] === null ? {} : { channel: ReleaseChannel.parse(row["channel"]) }),
    revision: Revision.parse(row["base_revision"]),
  };
}

function decodeFile(row: Record<string, SqlStorageValue>): ManifestFile {
  const { path, size, type } = row;
  if (typeof path !== "string" || typeof size !== "number" || typeof type !== "string")
    throw new Error("a held base file is malformed");
  return { path, digest: Digest.parse(row["digest"]), size, type };
}

/** The base's manifest fields without files, or undefined when this revision is not held. */
function readHeldFields(sql: SqlStorage, artifact: ArtifactId, revision: Revision) {
  const row = selectBaseRevision(sql, artifact, revision);
  if (row === undefined) return undefined;
  return {
    fields: ManifestFields.parse(JSON.parse(String(row["manifest"]))),
    registry: typeof row["registry"] === "string" ? row["registry"] : undefined,
  };
}

export function readHeldBase(
  sql: SqlStorage,
  artifact: ArtifactId,
  revision: Revision,
): HeldBase | undefined {
  const held = readHeldFields(sql, artifact, revision);
  if (held === undefined) return undefined;
  const files = selectBaseRevisionFiles(sql, artifact, revision).map(decodeFile);
  return { manifest: Manifest.parse({ ...held.fields, files }), registry: held.registry };
}

/** The base's preview file a based create recorded for `revision`, or undefined. */
export function readBasePreview(sql: SqlStorage, revision: Revision): ManifestFile | undefined {
  const row = selectBasePreview(sql, revision);
  return row && decodeFile(row);
}

/** The registry stored with a held base revision, parsed as a revision's own is. */
export function heldTools(held: HeldBase): ReturnType<typeof ToolList.parse> | undefined {
  return held.registry === undefined ? undefined : ToolList.parse(JSON.parse(held.registry));
}

/** The base revision the head serves now, and any move that has not completed. */
export function readBaseServing(sql: SqlStorage): {
  readonly serving: Revision | undefined;
  readonly pending: BasePending | undefined;
} {
  const row = selectBaseServing(sql);
  const serving = row?.["base_serving"];
  const pending = row?.["base_pending"];
  return {
    serving: typeof serving === "number" ? Revision.parse(serving) : undefined,
    pending:
      typeof pending === "string"
        ? BaseState.shape.pending.unwrap().parse(JSON.parse(pending))
        : undefined,
  };
}

/**
 * Which base revision `revision` serves live: the head the one it moved to, an older revision the
 * one it recorded at publish. Undefined for a head that has not completed its first move.
 */
function servedBaseRevision(
  sql: SqlStorage,
  revision: Revision,
  head: Revision,
  recorded: RecordedBase,
): Revision | undefined {
  return revision === head ? readBaseServing(sql).serving : recorded.revision;
}

/** `stored` over base revision `baseRevision` of its recorded base, or undefined while not held. */
function overlay(
  sql: SqlStorage,
  stored: Manifest,
  recorded: RecordedBase,
  baseRevision: Revision | undefined,
): Served | undefined {
  const held = baseRevision && readHeldBase(sql, recorded.artifact, baseRevision);
  return (
    held && {
      ...effectiveManifest(stored, held.manifest),
      base: { artifact: recorded.artifact, revision: baseRevision, held },
    }
  );
}

function recordedBaseOf(sql: SqlStorage, revision: Revision): RecordedBase {
  const recorded = readRecordedBase(sql, revision);
  if (recorded === undefined) throw new Error(`based revision ${revision} recorded no base`);
  return recorded;
}

/**
 * The manifest `revision` serves live: its own as stored, or for a based revision its effective
 * manifest over the base revision it serves. Undefined while that base revision is not held.
 */
export function servedManifest(
  sql: SqlStorage,
  revision: Revision,
  head: Revision,
  stored: Manifest,
): Served | undefined {
  if (stored.base === undefined) return { manifest: stored, shadowed: [] };
  const recorded = recordedBaseOf(sql, revision);
  return overlay(sql, stored, recorded, servedBaseRevision(sql, revision, head, recorded));
}

/**
 * The manifest `revision` served as published, for pinned history: for a based revision, over
 * the base revision it recorded, even while it is the head and its channel has moved since.
 */
export function recordedManifest(
  sql: SqlStorage,
  revision: Revision,
  stored: Manifest,
): Served | undefined {
  if (stored.base === undefined) return { manifest: stored, shadowed: [] };
  const recorded = recordedBaseOf(sql, revision);
  return overlay(sql, stored, recorded, recorded.revision);
}

/**
 * The fields `revision` serves, without decoding a file row: what every gate reads of the head.
 * Undefined while a based revision's base revision is not held.
 */
export function servedFields(
  sql: SqlStorage,
  revision: Revision,
  head: Revision,
  stored: Omit<Manifest, "files">,
): Omit<Manifest, "files"> | undefined {
  if (stored.base === undefined) return stored;
  const recorded = recordedBaseOf(sql, revision);
  const baseRevision = servedBaseRevision(sql, revision, head, recorded);
  const held = baseRevision && readHeldFields(sql, recorded.artifact, baseRevision);
  if (held === undefined) return undefined;
  const { preview, source: _source, ...app } = held.fields;
  const shown = stored.preview ?? preview;
  return {
    ...app,
    ...(shown === undefined ? {} : { preview: shown }),
    ...(stored.source === undefined ? {} : { source: stored.source }),
    base: stored.base,
  };
}

/**
 * The seq of the newest base move, 0 before any: what a based head serves moves with it, without a
 * publish, so the listing delivery compares it with the move the directory last received.
 */
export function lastBaseMove(sql: SqlStorage): number {
  const seq = selectLastMove(sql)?.["seq"];
  return typeof seq === "number" ? seq : 0;
}

/** The head's `baseState`, for a based head only. */
export function readBaseState(
  sql: SqlStorage,
  shadowed: readonly string[],
  channelMissing: boolean,
): BaseState {
  const { serving, pending } = readBaseServing(sql);
  const since = selectLastMove(sql)?.["at"];
  return {
    ...(serving === undefined ? {} : { serving }),
    ...(serving !== undefined && typeof since === "string" ? { since } : {}),
    ...(channelMissing ? { channel: "missing" as const } : {}),
    ...(pending === undefined ? {} : { pending }),
    ...(shadowed.length === 0 ? {} : { shadowed: [...shadowed] }),
  };
}
