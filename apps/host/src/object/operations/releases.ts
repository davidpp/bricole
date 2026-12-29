import { derived, formatBytes } from "@bricole/protocol/limits";
import {
  type ActorId,
  type Digest,
  type ErrorBody,
  type Release,
  type ReleaseChannel,
  type Result,
  Revision,
} from "@bricole/protocol";
import { isReleasable } from "../../domain/base";
import { decideArtifact } from "../../domain/gate";
import { canonicalJson } from "../../domain/manifest";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { selectDeleted, selectRelease, selectReleased, selectReleases } from "../storage/base-read";
import { deleteRelease, upsertRelease } from "../storage/base-write";
import { selectRevisionTools } from "../storage/revision-read";
import { roleOf } from "./stored";
import {
  headBindings,
  readArtifactHead,
  readBlobBytes,
  readStoredRevision,
} from "./stored-bundles";
import { attributionOf, decodeAttribution, encodeAttribution, recordFact } from "./stored-events";

// A base's side of shared apps: its release channels, and what it gives an instance that names
// it, the resolved revision with its manifest, registry and bytes. Only released revisions
// are given, and only to a caller holding artifact.base, or to the platform acting for an instance
// on what an earlier caller was allowed.

type ReleaseRefusal = Denied | ErrorBody<"invalid-request" | "not-found">;
type Removed = { readonly channel: ReleaseChannel; readonly revision: null };
type Moved = Omit<Release, "movedBy"> & { readonly movedBy: ActorId };

function invalid(message: string): { ok: false; error: ErrorBody<"invalid-request"> } {
  return { ok: false, error: { error: "invalid-request", message } };
}

/**
 * Points `channel` at a releasable revision of this artifact, or removes it with null, recording
 * the fact in the same transaction. A move states its target outright, so it is idempotent.
 */
export async function setRelease(
  context: ObjectContext,
  caller: ActorCaller,
  channel: ReleaseChannel,
  revision: Revision | null,
): Promise<Result<Release | Removed, ReleaseRefusal>> {
  const { storage } = context;
  const { sql } = storage;
  const written = storage.transactionSync((): Result<Moved | Removed, ReleaseRefusal> => {
    const allowed = decideArtifact(
      "artifact.publish",
      roleOf(sql, caller),
      caller.credential,
      headBindings(sql),
    );
    if (!allowed.ok) return allowed;
    const by = attributionOf(caller);
    if (revision === null) {
      if (deleteRelease(sql, channel))
        recordFact(sql, by, { type: "release.removed", refs: { channel } });
      return { ok: true, value: { channel, revision: null } };
    }
    const stored = readStoredRevision(sql, revision);
    if (stored === undefined)
      return {
        ok: false,
        error: { error: "not-found", message: `This artifact has no revision ${revision}.` },
      };
    if (!isReleasable(stored.manifest))
      return invalid(
        stored.manifest.base === undefined
          ? `Revision ${revision} is the empty bundle, which has no app to release.`
          : `Revision ${revision} runs on a base of its own, and a base cannot have a base.`,
      );
    // An instance copies each file of its base in one RPC message.
    const large = stored.manifest.files.find((file) => file.size > derived.rpcPayloadBytes.value);
    if (large !== undefined)
      return invalid(
        `${large.path} is ${formatBytes(large.size)}. A released revision's files are at most ${formatBytes(derived.rpcPayloadBytes.value)} each.`,
      );
    const movedAt = new Date().toISOString();
    upsertRelease(sql, channel, revision, movedAt, encodeAttribution(by));
    recordFact(sql, by, { type: "release.moved", refs: { channel, revision } });
    return { ok: true, value: { channel, revision, movedAt, movedBy: caller.actor } };
  });
  if (!written.ok) return written;
  const moved = written.value;
  if (moved.revision === null) return { ok: true, value: moved };
  const [movedBy] = await context.directory.named([moved.movedBy]);
  if (movedBy === undefined) throw new Error(`actor ${moved.movedBy} is not in the directory`);
  return { ok: true, value: { ...moved, movedBy } };
}

/** This artifact's release channels, to a caller holding artifact.base. */
export async function listReleases(
  context: ObjectContext,
  caller: ActorCaller,
): Promise<Result<{ readonly releases: Release[] }, Denied>> {
  const { sql } = context.storage;
  const allowed = decideArtifact(
    "artifact.base",
    roleOf(sql, caller),
    caller.credential,
    headBindings(sql),
  );
  if (!allowed.ok) return allowed;
  const rows = selectReleases(sql).map((row) => ({
    channel: String(row["channel"]),
    revision: Revision.parse(row["revision"]),
    movedAt: String(row["moved_at"]),
    movedBy: decodeAttribution(String(row["attribution"])).actor,
  }));
  const named = new Map(
    (await context.directory.named([...new Set(rows.map((row) => row.movedBy))])).map(
      (actor) => [actor.id, actor] as const,
    ),
  );
  return {
    ok: true,
    value: {
      releases: rows.map((row) => {
        const movedBy = named.get(row.movedBy);
        if (movedBy === undefined) throw new Error(`actor ${row.movedBy} is not in the directory`);
        return { ...row, movedBy };
      }),
    },
  };
}

/**
 * A released revision as an instance copies it: its whole manifest as canonical JSON (a manifest's
 * `source` cannot cross RPC typed) and its registry's JSON.
 */
export type BaseOffer = {
  readonly revision: Revision;
  readonly manifest: string;
  readonly registry: string | undefined;
};

/**
 * Resolves an instance's `base` to a released revision of this artifact. With a caller,
 * the caller must hold artifact.base here, or learns nothing: not-found, as for an artifact that
 * does not exist. Without one it is the platform advancing an instance on an instruction a caller
 * was allowed to give, and answers only released revisions.
 */
export function offerBase(
  sql: SqlStorage,
  caller: ActorCaller | undefined,
  ref: { readonly revision?: Revision; readonly channel?: ReleaseChannel },
): Result<BaseOffer, Denied | ErrorBody<"invalid-request">> {
  if (selectDeleted(sql) || readArtifactHead(sql) === undefined)
    return { ok: false, error: { error: "not-found" } };
  if (caller !== undefined) {
    const allowed = decideArtifact(
      "artifact.base",
      roleOf(sql, caller),
      caller.credential,
      headBindings(sql),
    );
    if (!allowed.ok) return { ok: false, error: { error: "not-found" } };
  }
  let revision: Revision;
  if (ref.channel !== undefined) {
    const target = selectRelease(sql, ref.channel)?.["revision"];
    if (target === undefined)
      return invalid(`The base has no release channel ${ref.channel}. List its releases.`);
    revision = Revision.parse(target);
  } else if (ref.revision !== undefined) revision = ref.revision;
  else return invalid("A base names a revision or a channel.");
  const stored = readStoredRevision(sql, revision);
  if (stored === undefined || !isReleasable(stored.manifest) || !selectReleased(sql, revision))
    return invalid(
      `Revision ${revision} of the base was never released, so nothing can run on it. Pin a revision one of its release channels has pointed at, or follow a channel.`,
    );
  const registry = selectRevisionTools(sql, revision)?.["registry"];
  return {
    ok: true,
    value: {
      revision,
      manifest: canonicalJson(stored.manifest),
      registry: typeof registry === "string" ? registry : undefined,
    },
  };
}

/** Where `channel` points now, for a follower's resolution; undefined when it does not exist. */
export function releaseTarget(sql: SqlStorage, channel: ReleaseChannel): Revision | undefined {
  if (selectDeleted(sql)) return undefined;
  const target = selectRelease(sql, channel)?.["revision"];
  return target === undefined ? undefined : Revision.parse(target);
}

/** At most this many bytes cross in one answer, past the first file. */
const bytesPerAnswer = 16 * 1024 * 1024;

/**
 * The bytes of `digests` that released revision `revision` lists, in order, until the answer holds
 * 16 MiB; the instance asks again for the rest. A digest the revision does not list is skipped, so
 * nothing but a released app's own files leaves this artifact.
 */
export function baseBytes(
  sql: SqlStorage,
  revision: Revision,
  digests: readonly Digest[],
): { readonly digest: Digest; readonly bytes: Uint8Array }[] {
  const stored = readStoredRevision(sql, revision);
  if (stored === undefined || selectDeleted(sql) || !selectReleased(sql, revision)) return [];
  const listed = new Set(stored.manifest.files.map((file) => file.digest));
  const answer: { digest: Digest; bytes: Uint8Array }[] = [];
  let total = 0;
  for (const digest of digests) {
    if (!listed.has(digest)) continue;
    const bytes = readBlobBytes(sql, digest);
    if (bytes === undefined) continue;
    if (answer.length > 0 && total + bytes.byteLength > bytesPerAnswer) break;
    answer.push({ digest, bytes });
    total += bytes.byteLength;
  }
  return answer;
}
