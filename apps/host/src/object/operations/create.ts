import {
  Revision,
  type ArtifactId,
  type CreateArtifactRequest,
  type ErrorBody,
  type Manifest,
  type Result,
} from "@bricole/protocol";
import { limitsOf } from "../../domain/limits";
import { canonicalJson, judgeManifest, listIssues, missingDigests } from "../../domain/manifest";
import type { ObjectContext } from "../context";
import type { ActorCaller } from "../rpc";
import { insertCatalogUpdate } from "../storage/catalog-update-write";
import { putGrant } from "../storage/grant-write";
import { insertArtifact, insertRevision } from "../storage/revision-write";
import { insertBasePreview, insertRevisionBase, markFromBase } from "../storage/base-write";
import { baseCollisions } from "../../domain/base";
import { fetchBasePreview, resolveBase, type BasePreview, type Offered } from "./stored-advance";
import { selectArtifact } from "../storage/revision-read";
import {
  artifactRoom,
  bundleStore,
  decodeInline,
  inlineBytes,
  ownsDigest,
  jsonRefusal,
  readStoredRevision,
  scheduleCleanup,
  sha256,
  sizeRefusal,
  storeInline,
  viewOf,
  type ArtifactView,
} from "./stored-bundles";
import { encode, revisionRecord, type Wire } from "./stored-wire";

// Create is a publish that starts with no head: revision 1, the owner grant and its
// listing update in one transaction. Its manifest is empty, static or based, so nothing is
// provisioned, migrated or probed for an artifact that might never be created.
// The directory accepted the create for a host role holding artifacts.create.

type Refusal =
  | ErrorBody<"invalid-request" | "missing-content" | "too-large" | "not-found">
  | { readonly error: "unavailable"; readonly message: string };

export type CreateInput = {
  readonly id: ArtifactId;
  readonly request: CreateArtifactRequest;
  readonly reserved?: boolean;
};
export type CreateResult = Result<Wire<ArtifactView>, Refusal>;

/** Revision 1 without a manifest: no files and no entry, the one bundle with no entry asset. */
const emptyBundle: Manifest = { files: [] };

/**
 * What a create that reached an existing artifact answers. Only a reserved key leads a create to
 * an ID already made: the directory hands each (actor, requestKey) one artifact, and every other
 * create gets a fresh random ID. Undefined while the artifact does not exist yet.
 */
function repeated(
  sql: SqlStorage,
  input: CreateInput,
  caller: ActorCaller,
  createDigest: string,
): Result<"repeated", Refusal> | undefined {
  const existing = selectArtifact(sql);
  if (existing === undefined) return undefined;
  if (!sql.exec("SELECT 1 FROM artifact_deletion").next().done)
    return {
      ok: false,
      error: {
        error: "invalid-request",
        message:
          "This request key belongs to a deleted artifact. Use a new key to create another artifact.",
      },
    };
  const { requestKey } = input.request;
  if (
    requestKey === undefined ||
    existing["created_by"] !== caller.actor ||
    existing["request_key"] !== requestKey
  )
    throw new Error(`create reached ${input.id}, which already exists, without its request key`);
  if (existing["create_digest"] === createDigest) return { ok: true, value: "repeated" };
  return {
    ok: false,
    error: {
      error: "invalid-request",
      message: `This requestKey already created ${input.id} with a different title, manifest or connection. Send a new requestKey for a new artifact, and the same one only to retry the same create.`,
      issues: [{ path: "requestKey", message: `already created ${input.id}` }],
    },
  };
}

async function answer(context: ObjectContext): Promise<CreateResult> {
  const first = readStoredRevision(context.storage.sql, 1);
  if (first === undefined) throw new Error("revision 1 is missing after create");
  return { ok: true, value: encode(revisionRecord, await viewOf(context, first)) };
}

/** Create: revision 1, the owner grant and its listing update in one transaction. */
export async function create(
  context: ObjectContext,
  caller: ActorCaller,
  input: CreateInput,
): Promise<CreateResult> {
  const { request } = input;
  const { storage } = context;
  const { sql } = storage;
  const manifest = request.manifest ?? emptyBundle;
  const inexact = jsonRefusal(manifest);
  if (inexact !== undefined) return { ok: false, error: inexact };
  const manifestDigest = await sha256(canonicalJson(manifest));
  // What a retry with the same key must repeat: the title, the bundle and the connection.
  const createDigest = await sha256(
    canonicalJson({ title: request.title, manifestDigest, via: caller.via }),
  );
  // A retry answers what the first attempt made, before its manifest or bytes are judged again.
  const retry = repeated(sql, input, caller, createDigest);
  if (retry !== undefined) return retry.ok ? answer(context) : retry;

  const { publish: limits } = limitsOf(context.env);
  // A new artifact holds nothing yet, so every listed file arrives and is judged.
  const verdict = judgeManifest(manifest, "create", {
    publish: limits,
    rollback: false,
    held: () => false,
  });
  if (!verdict.ok)
    return {
      ok: false,
      error:
        verdict.error === "too-large"
          ? { error: "too-large", message: verdict.message }
          : {
              error: "invalid-request",
              message: `The manifest is not valid for a create. ${listIssues(verdict.issues)}`,
              issues: [...verdict.issues],
            },
    };
  // A based create resolves its base as the caller, who must hold artifact.base there, and records
  // the base revision. It copies the base's preview image, so a listing shows the instance's cover
  // before anyone opens it, and provisions and migrates nothing: the first serve copies the rest
  // and advances.
  let offered: Offered | undefined;
  let preview: BasePreview | undefined;
  if (manifest.base !== undefined) {
    const resolved = await resolveBase(context, input.id, caller, manifest.base);
    // Another attempt of this same create may have committed while the base was resolved.
    const raced = repeated(sql, input, caller, createDigest);
    if (raced !== undefined) return raced.ok ? answer(context) : raced;
    if (!resolved.ok) return resolved;
    offered = resolved.value;
    const taken = baseCollisions(manifest, offered.manifest);
    if (taken.length > 0)
      return {
        ok: false,
        error: {
          error: "invalid-request",
          message: `The base defines these paths, and its files win. ${listIssues(taken)}`,
          issues: taken,
        },
      };
    preview = await fetchBasePreview(context, manifest, offered);
  }
  const inline = await decodeInline(request.content, limits);
  if (!inline.ok) return inline;
  // The first admission paid for its own content. A reserved but unfinished create can
  // retry with different bytes. A completed retry returned above without another charge.
  if (input.reserved && context.env.MANAGED_HOST_ID !== undefined && inline.value.size > 0) {
    const refused = await context.directory.admitWrite({
      kind: "upload",
      bytes: inlineBytes(inline.value),
    });
    if (refused) return { ok: false, error: refused };
  }
  // The base grant is asked again as the last await before the transaction, as publish does,
  // and the base revision must still be the one checked.
  if (offered !== undefined && manifest.base !== undefined) {
    const again = await resolveBase(context, input.id, caller, manifest.base);
    if (!again.ok || again.value.revision !== offered.revision) {
      // Another attempt of this same create may have committed while the base was asked.
      const raced = repeated(sql, input, caller, createDigest);
      if (raced !== undefined) return raced.ok ? answer(context) : raced;
    }
    if (!again.ok) return again;
    if (again.value.revision !== offered.revision)
      return {
        ok: false,
        error: {
          error: "unavailable",
          message: `The base's ${"channel" in manifest.base ? `channel ${manifest.base.channel}` : "release"} moved during this create. Send the same create again.`,
        },
      };
  }

  const written = storage.transactionSync((): Result<"created" | "repeated", Refusal> => {
    // Another attempt with the same key may have finished while the bytes were hashed.
    const raced = repeated(sql, input, caller, createDigest);
    if (raced !== undefined) return raced;
    // A create that lacks bytes creates nothing, its inline content included.
    const missing = missingDigests(
      manifest,
      (digest) => inline.value.has(digest) || ownsDigest(sql, digest),
    );
    if (missing.length > 0)
      return {
        ok: false,
        error: {
          error: "missing-content",
          message: `The host lacks ${missing.length} of this manifest's files. Create the artifact empty, upload them by digest, then publish; or send them in content.`,
          missing,
        },
      };
    const wrongSize = sizeRefusal(sql, manifest, inline.value);
    if (wrongSize !== undefined) return { ok: false, error: wrongSize };
    const stored = storeInline(sql, inline.value, limits);
    if (!stored.ok) return stored;
    // The base's preview counts toward this artifact's bytes. A cover never refuses a create:
    // without room for it, the first serve's copy brings it, and a base move is not judged.
    if (preview !== undefined && !bundleStore(sql).has(preview.file.digest)) {
      if (artifactRoom(sql, preview.bytes.byteLength, limits) === undefined) {
        bundleStore(sql).put(preview.file.digest, preview.bytes);
        markFromBase(sql, preview.file.digest);
      } else preview = undefined;
    }
    const now = new Date().toISOString();
    insertRevision(sql, {
      revision: Revision.parse(1),
      title: request.title,
      author: caller.actor,
      via: caller.via,
      // Every field but files, which are rows of their own.
      manifest: canonicalJson({ ...manifest, files: undefined }),
      manifestDigest,
      rollbackOf: undefined,
      createdAt: now,
      files: manifest.files,
      registry: undefined,
    });
    if (offered !== undefined && manifest.base !== undefined)
      insertRevisionBase(sql, 1, {
        artifact: offered.artifact,
        ...("channel" in manifest.base ? { channel: manifest.base.channel } : {}),
        revision: offered.revision,
      });
    if (preview !== undefined) insertBasePreview(sql, 1, preview.file);
    insertArtifact(sql, {
      id: input.id,
      createdBy: caller.actor,
      requestKey: request.requestKey,
      createDigest,
      createdAt: now,
    });
    putGrant(sql, { actor: caller.actor, role: "owner" }, caller.actor, now);
    insertCatalogUpdate(sql, caller.actor, "owner", now, caller.actor, now);
    return { ok: true, value: "created" };
  });
  if (!written.ok) return written;
  if (written.value === "created") {
    // The listing index learns of the artifact from the alarm, never inside the create.
    await context.wake();
    // Inline content the manifest does not list is cleaned up like an unlisted upload.
    if (inline.value.size > 0) await scheduleCleanup(storage);
  }
  return answer(context);
}
