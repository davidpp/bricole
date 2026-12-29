import { BlobInfo, type Digest, type ErrorBody, type Result } from "@bricole/protocol";
import { derived, formatBytes } from "@bricole/protocol/limits";
import { decideArtifact } from "../../domain/gate";
import { limitsOf } from "../../domain/limits";
import { fileLimitExceeded } from "../../domain/manifest";
import type { DueWork, ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { selectOldestUnlisted, selectUnlistedBefore } from "../storage/blob-read";
import { deleteBlob } from "../storage/blob-write";
import { clearFromBase } from "../storage/base-write";
import { selectListedBlob } from "../storage/revision-read";
import {
  artifactRoom,
  bundleStore,
  headBindings,
  scheduleCleanup,
  sha256,
  unlistedBlobLifetime,
} from "./stored-bundles";
import { roleOf } from "./stored";

// Upload by digest and its read. Both need artifact.publish: bundles hold server
// code and migrations, which viewers never see. A blob no revision lists is cleaned up a day after
// its upload, so an abandoned publish leaves nothing behind.

export type UploadBlobInput = { readonly digest: Digest; readonly bytes: Uint8Array };
export type UploadBlobResult = Result<
  { readonly stored: "now" | "already"; readonly size: number },
  Denied | ErrorBody<"invalid-request" | "too-large">
>;

/** Stores bytes under their digest, hashing what arrived. */
export async function uploadBlob(
  context: ObjectContext,
  caller: ActorCaller,
  input: UploadBlobInput,
): Promise<UploadBlobResult> {
  const { storage } = context;
  const { sql } = storage;
  const decide = () =>
    decideArtifact("artifact.publish", roleOf(sql, caller), caller.credential, headBindings(sql));
  // The grant comes first, so a caller who cannot publish learns nothing of what is stored.
  const allowed = decide();
  if (!allowed.ok) return allowed;
  const { publish: limits } = limitsOf(context.env);
  const exceeded = fileLimitExceeded(limits, input.bytes.byteLength);
  if (exceeded !== undefined)
    return { ok: false, error: { error: "too-large", message: exceeded } };
  const actual = await sha256(input.bytes);
  if (actual !== input.digest)
    return {
      ok: false,
      error: {
        error: "invalid-request",
        message: `These bytes hash to ${actual}, not ${input.digest}. Upload a file under the SHA-256 of its own bytes.`,
        issues: [{ path: "digest", message: `the bytes hash to ${actual}` }],
      },
    };
  if (context.env.MANAGED_HOST_ID !== undefined) {
    const refused = await context.directory.admitWrite({
      kind: "upload",
      bytes: input.bytes.byteLength,
    });
    if (refused) return { ok: false, error: refused };
  }
  const result = storage.transactionSync((): UploadBlobResult => {
    // Hashing awaited, so the grant is decided again where the write commits.
    const still = decide();
    if (!still.ok) return still;
    const store = bundleStore(sql);
    if (store.has(input.digest)) {
      // Uploading bytes a base's copy holds proves the publisher has them.
      clearFromBase(sql, input.digest);
      return { ok: true, value: { stored: "already", size: input.bytes.byteLength } };
    }
    const refused = artifactRoom(sql, input.bytes.byteLength, limits);
    if (refused !== undefined) return { ok: false, error: refused };
    store.put(input.digest, input.bytes);
    return { ok: true, value: { stored: "now", size: input.bytes.byteLength } };
  });
  if (result.ok && result.value.stored === "now") await scheduleCleanup(storage);
  return result;
}

export type ReadBlobInput = { readonly digest: Digest };
export type ReadBlobResult = Result<
  { readonly bytes: Uint8Array; readonly info: BlobInfo },
  Denied | ErrorBody<"not-found" | "invalid-request">
>;

/** The bytes of a file some revision lists, with the media type that revision gave it. */
export async function readBlob(
  context: ObjectContext,
  caller: ActorCaller,
  input: ReadBlobInput,
): Promise<ReadBlobResult> {
  const { sql } = context.storage;
  const allowed = decideArtifact(
    "artifact.publish",
    roleOf(sql, caller),
    caller.credential,
    headBindings(sql),
  );
  if (!allowed.ok) return allowed;
  const listed = selectListedBlob(sql, input.digest);
  const info = listed && BlobInfo.parse(listed);
  // The answer crosses to the edge in one RPC message.
  if (info !== undefined && info.size > derived.rpcPayloadBytes.value) {
    const message = `This file is ${formatBytes(info.size)}, too large to read here. Open it at its path on the artifact's own address.`;
    return {
      ok: false,
      error: { error: "invalid-request", message, issues: [{ path: "digest", message }] },
    };
  }
  const bytes = info && bundleStore(sql).get(input.digest);
  if (info === undefined || bytes === undefined)
    return {
      ok: false,
      error: {
        error: "not-found",
        message: `No revision of this artifact lists ${input.digest}. Read a revision's manifest for the digests it lists.`,
      },
    };
  return { ok: true, value: { bytes, info } };
}

/** Due work: deletes a blob no revision lists, 24 hours after its upload. */
export const cleanUnlistedBlobs: DueWork = async ({ storage }) => {
  const { sql } = storage;
  const cutoff = new Date(Date.now() - unlistedBlobLifetime).toISOString();
  storage.transactionSync(() => {
    for (const row of selectUnlistedBefore(sql, cutoff))
      deleteBlob(sql, BlobInfo.shape.digest.parse(row["digest"]));
  });
  const oldest = selectOldestUnlisted(sql)?.["created_at"];
  return typeof oldest === "string" ? Date.parse(oldest) + unlistedBlobLifetime : undefined;
};
