import { fileResponse } from "./stored-file";
import {
  codePaths,
  type BlobInfo,
  type ErrorBody,
  type Result,
  type Revision,
} from "@bricole/protocol";
import { decideArtifact, keepsRow } from "../../domain/gate";
import { assetPath, revisionTiming } from "../../domain/serve";
import type { ObjectContext } from "../context";
import type { ActorCaller, Caller, Denied } from "../rpc";
import { readHead, roleOf } from "./stored";
import {
  blobBody,
  headBindings,
  readBlobBytes,
  readHeadPreview,
  readRevisionAsset,
  readStoredRevision,
} from "./stored-bundles";
import { recordedManifest } from "./stored-base";
import { noGrant } from "./stored-origin";

// The host answers an artifact's files itself, from the bundle store, after the grant check, so a
// file request never reaches app code. Every answer revalidates:
// `private, no-cache` with the digest as its ETag, so a 304 is cheap and still passes the check.

const mayRead = (sql: SqlStorage, caller: Caller) =>
  keepsRow("artifact.read", roleOf(sql, caller), caller.credential);

export type ServeAssetInput = { readonly path: string; readonly request: Request };
export type ServeAssetResult = Response;

/** A head asset, or the fallback, with ETag: "<digest>" and private, no-cache, after the grant check. */
export async function serveAsset(
  context: ObjectContext,
  caller: Caller,
  { path, request }: ServeAssetInput,
): Promise<ServeAssetResult> {
  const { sql } = context.storage;
  if (!mayRead(sql, caller)) return noGrant();
  const head = readHead(sql);
  const file = head && readRevisionAsset(sql, head.revision, path);
  if (head === undefined || file === undefined) return new Response(null, { status: 404 });
  return fileResponse(file, request, (start, end) => blobBody(sql, file.digest, start, end), {
    "Server-Timing": revisionTiming(head.revision),
  });
}

export type ReadPreviewResult = Result<
  { readonly bytes: Uint8Array; readonly info: BlobInfo },
  Denied | ErrorBody<"not-found">
>;

/**
 * The head's preview image to anyone who may read the artifact, from the same bundle
 * store its assets are served from.
 */
export function readPreview(context: ObjectContext, caller: ActorCaller): ReadPreviewResult {
  const { sql } = context.storage;
  const allowed = decideArtifact(
    "artifact.read",
    roleOf(sql, caller),
    caller.credential,
    headBindings(sql),
  );
  if (!allowed.ok) return allowed;
  const file = readHeadPreview(sql);
  const bytes = file && readBlobBytes(sql, file.digest);
  if (file === undefined || bytes === undefined)
    return {
      ok: false,
      error: {
        error: "not-found",
        message:
          "This artifact's head names no preview image. Publish a manifest whose preview names a PNG, JPEG or WebP file in it.",
      },
    };
  return {
    ok: true,
    value: { bytes, info: { digest: file.digest, size: file.size, type: file.type } },
  };
}

/**
 * The inert policy for an old revision n, so an earlier revision's files cannot act as the live
 * app: no script, no form, no frame, and nothing fetched
 * outside that revision's own files, framed only by the host's shell. `allow-same-origin` keeps the
 * document on the app's origin, so its stylesheets and images carry the artifact cookie.
 */
export function pinnedPolicy(appOrigin: string, hostOrigin: string, revision: Revision): string {
  const own = `${appOrigin}/__bricole/revisions/${revision}/`;
  return [
    "sandbox allow-same-origin",
    `default-src ${own}`,
    "script-src 'none'",
    "connect-src 'none'",
    `style-src ${own} 'unsafe-inline'`,
    `img-src ${own} data:`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${hostOrigin}`,
  ].join("; ");
}

export type ServePinnedInput = {
  readonly revision: Revision;
  /** The path under `/__bricole/revisions/<n>/`, as the URL carries it, starting with `/`. */
  readonly path: string;
  readonly request: Request;
  /** The host's own origin, the only one that may frame the pinned view. */
  readonly hostOrigin: string;
};
export type ServePinnedResult = Response;

/**
 * An asset of revision n, under `/__bricole/revisions/<n>/`, with the inert policy:
 * never server code and never the fallback. A path revision n has no file for answers 404, under
 * the same policy, with a page that says so.
 */
export async function servePinned(
  context: ObjectContext,
  caller: ActorCaller,
  { revision, path, request, hostOrigin }: ServePinnedInput,
): Promise<ServePinnedResult> {
  const { sql } = context.storage;
  if (!mayRead(sql, caller)) return noGrant();
  const policy = {
    "Content-Security-Policy": pinnedPolicy(new URL(request.url).origin, hostOrigin, revision),
    "Cache-Control": "private, no-cache",
  };
  // Revision n as it was published: a based one over the base revision it recorded, even while it
  // is the head and its channel has moved since.
  const stored = readStoredRevision(sql, revision);
  const manifest = stored && recordedManifest(sql, revision, stored.manifest)?.manifest;
  const assetAt = manifest && assetPath(path, manifest.entry);
  const reads = request.method === "GET" || request.method === "HEAD";
  // Assets only, never server code or a migration.
  const code = manifest && codePaths(manifest);
  const file =
    reads && assetAt !== undefined && !code?.has(assetAt)
      ? manifest?.files.find((listed) => listed.path === assetAt)
      : undefined;
  if (file === undefined)
    return request.method === "GET"
      ? new Response(notInRevision(revision), {
          status: 404,
          headers: { ...policy, "Content-Type": "text/html; charset=utf-8" },
        })
      : new Response(null, { status: 404, headers: policy });
  return fileResponse(
    file,
    request,
    (start, end) => blobBody(sql, file.digest, start, end),
    policy,
  );
}

/**
 * What the frame shows for a path revision n has no file for, such as a route an app draws with
 * script: an empty 404 would read as a broken page. Inert like the rest of the pinned view.
 */
export function notInRevision(revision: Revision): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Not in revision ${revision}</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:2rem;max-width:36rem}h1{font-size:1.25rem}</style><h1>This page isn’t in revision ${revision}</h1><p>Revision ${revision} has no file at this address. The app may build this page with script, which a read-only revision doesn’t run.</p><p>Open the live artifact to use its current version.</p></html>`;
}
