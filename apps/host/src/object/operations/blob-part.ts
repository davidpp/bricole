import type { Digest, ErrorBody, Result } from "@bricole/protocol";
import { formatBytes } from "@bricole/protocol/limits";
import { decideArtifact } from "../../domain/gate";
import { limitsOf } from "../../domain/limits";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { roleOf } from "./stored";
import {
  artifactRoom,
  bundleStore,
  headBindings,
  ownsDigest,
  scheduleCleanup,
} from "./stored-bundles";

// A file too large for one RPC message arrives in parts, in order. It is no stored blob until the
// whole of it has been hashed, so nothing can list or read it before then.

export type UploadBlobPartInput = {
  readonly digest: Digest;
  readonly size: number;
  readonly offset: number;
  readonly bytes: Uint8Array;
};
type PartRefusal = Denied | ErrorBody<"invalid-request" | "too-large">;
export type UploadBlobPartResult = Result<
  { readonly stored: "now" | "already" | "partly"; readonly received: number },
  PartRefusal
>;

/** Smaller parts would only multiply rows and requests. The last may be any length. */
const minPartBytes = 1024 * 1024;

const invalid = (path: string, message: string): { ok: false; error: PartRefusal } => ({
  ok: false,
  error: { error: "invalid-request", message, issues: [{ path, message }] },
});

/** The stored parts' digest, hashed a chunk at a time so the file is never whole in memory. */
async function hashStored(sql: SqlStorage, digest: Digest, size: number): Promise<string> {
  const hash = new crypto.DigestStream("SHA-256");
  const writer = hash.getWriter();
  for (const chunk of bundleStore(sql).read(digest, 0, size)) await writer.write(chunk);
  await writer.close();
  const hex = [...new Uint8Array(await hash.digest)].map((b) => b.toString(16).padStart(2, "0"));
  return `sha256:${hex.join("")}`;
}

/** Stores the next part, and the file itself once its last part arrives and its digest matches. */
export async function uploadBlobPart(
  context: ObjectContext,
  caller: ActorCaller,
  input: UploadBlobPartInput,
): Promise<UploadBlobPartResult> {
  const { storage } = context;
  const { sql } = storage;
  const { digest, size, offset, bytes } = input;
  const decide = () =>
    decideArtifact("artifact.publish", roleOf(sql, caller), caller.credential, headBindings(sql));
  // The grant comes first, so a caller who cannot publish learns nothing of what is stored.
  const allowed = decide();
  if (!allowed.ok) return allowed;
  const { publish: limits } = limitsOf(context.env);
  if (size > limits.largeFileBytes)
    return {
      ok: false,
      error: {
        error: "too-large",
        message:
          limits.largeFileBytes === 0
            ? `This host takes no file in parts. A file is at most ${formatBytes(limits.fileBytes)}.`
            : `A file is at most ${formatBytes(limits.largeFileBytes)}; this one is ${formatBytes(size)}.`,
      },
    };
  const end = offset + bytes.byteLength;
  if (end > size) return invalid("offset", "This part runs past the file's size.");
  if (end < size && bytes.byteLength < Math.min(minPartBytes, limits.fileBytes))
    return invalid("bytes", "Every part but the last is at least 1 MiB.");
  if (bytes.byteLength === 0) return invalid("bytes", "This part is empty.");

  /** What settles the request without storing these bytes, or undefined when they come next. */
  const settled = (): UploadBlobPartResult | undefined => {
    const store = bundleStore(sql);
    if (store.has(digest))
      return ownsDigest(sql, digest)
        ? { ok: true, value: { stored: "already", received: size } }
        : // A digest alone does not prove the publisher holds bytes that only a base brought here.
          invalid("digest", "Upload this file whole, in one request.");
    const held = store.partial(digest);
    if (held !== undefined && held.size !== size)
      return invalid("size", `An upload of this digest started with size ${held.size}.`);
    const received = held?.received ?? 0;
    return received === offset || received === size
      ? undefined
      : { ok: true, value: { stored: "partly", received } };
  };
  const early = settled();
  if (early !== undefined) return early;

  // Every byte may have arrived with its hash cut short; then only the check below is left.
  if (bundleStore(sql).partial(digest)?.received !== size) {
    if (context.env.MANAGED_HOST_ID !== undefined) {
      const refused = await context.directory.admitWrite({
        kind: "upload",
        bytes: bytes.byteLength,
      });
      if (refused) return { ok: false, error: refused };
    }
    const added = storage.transactionSync((): UploadBlobPartResult => {
      // Admission awaited, so the grant and the place are decided again where the write commits.
      const still = decide();
      if (!still.ok) return still;
      const moved = settled();
      if (moved !== undefined) return moved;
      const store = bundleStore(sql);
      const held = store.partial(digest);
      if (held?.received === size) return { ok: true, value: { stored: "partly", received: size } };
      if (held === undefined) {
        const refused = artifactRoom(sql, size, limits);
        if (refused !== undefined) return { ok: false, error: refused };
        store.begin(digest, size);
      }
      return { ok: true, value: { stored: "partly", received: store.append(digest, bytes) } };
    });
    if (!added.ok) return added;
    await scheduleCleanup(storage);
    if (added.value.stored === "already" || added.value.received < size) return added;
  }

  const actual = await hashStored(sql, digest, size);
  return storage.transactionSync((): UploadBlobPartResult => {
    const still = decide();
    if (!still.ok) return still;
    const store = bundleStore(sql);
    // Another request may have finished or dropped the same upload while this one hashed.
    if (store.has(digest)) return { ok: true, value: { stored: "already", received: size } };
    if (store.partial(digest)?.received !== size)
      return {
        ok: true,
        value: { stored: "partly", received: store.partial(digest)?.received ?? 0 },
      };
    if (actual !== digest) {
      store.discard(digest);
      return invalid(
        "digest",
        `These parts hash to ${actual}, not ${digest}. They were dropped: upload the file again under the SHA-256 of its own bytes.`,
      );
    }
    store.finish(digest);
    return { ok: true, value: { stored: "now", received: size } };
  });
}
