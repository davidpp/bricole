import { ArtifactProperties } from "../properties";
import { z } from "zod";
import {
  ArtifactRevision,
  BaseState,
  CreateArtifactRequest,
  MintedPublishCredential,
  PublishAnswer,
  PublishRequest,
  BlobProgress,
  StoredBlob,
} from "../artifact";
import { ArtifactId, Digest, Revision } from "../ids";
import { define } from "./definition";

// The bundle operations: create, publish by digest, and the reads a rollback needs.

const artifact = z.object({ artifact: ArtifactId });
const refusals = [
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "invalid-request",
  "unavailable",
] as const;

export const createArtifact = define({
  name: "createArtifact",
  tool: "create_artifact",
  gate: { kind: "host", action: "artifacts.create" },
  scope: "bricole:write",
  http: { method: "POST", path: "/api/artifacts" },
  input: { body: CreateArtifactRequest },
  responses: [
    {
      when: "created, or the same create retried with its requestKey",
      status: 201,
      body: { kind: "json", schema: ArtifactRevision },
      headers: ["ETag", "Location"],
    },
  ],
  errors: [
    "unauthenticated",
    "insufficient_scope",
    "not-found",
    "forbidden",
    "csrf",
    "invalid-request",
    "missing-content",
    "too-large",
    "unavailable",
  ],
  description:
    'Create an artifact. Its art_ ID is new and stable for its life, and so is its address /a/{id}. Without a manifest, revision 1 is the empty bundle: upload files to it and publish revision 2. A manifest sent here is empty, static, or based: with base naming another artifact\'s released app, the new artifact runs that app on its own files and data, and needs the base action there, or the answer is not-found at manifest.base.artifact. It has no server, bindings, migrations or mcp of its own. Send small files\' bytes in content, keyed by digest, as {"utf8": "…"} or {"base64": "…"}, at most the host\'s publish.inlineBytes in all; upload larger ones by digest after. The host\'s publish limits, which GET /api answers under limits, apply as at publish. Send a requestKey so that a retry returns the same artifact instead of a second one. Needs a host role that holds artifacts.create, creator or admin, which an admin sets; any other is forbidden. A delegated connection of a creator or admin also needs bricole:write.',
});

export const read = define({
  name: "read",
  tool: "read_artifact",
  gate: { kind: "artifact", action: "artifact.read" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/artifacts/{artifact}" },
  input: { path: artifact },
  responses: [
    {
      when: "the head",
      status: 200,
      body: {
        kind: "json",
        schema: ArtifactRevision.extend({
          properties: ArtifactProperties,
          baseState: BaseState.optional(),
        }),
      },
      headers: ["ETag"],
    },
  ],
  errors: [...refusals],
  description:
    'Read the head revision: its fields and manifest, never its bytes. A head with a base also answers baseState: the base revision it serves now, and any move that has not completed. The ETag, such as "r4", names it; send it back as If-Match over HTTP, or its number as expectedRevision over MCP, to publish.',
});

export const readRevision = define({
  name: "readRevision",
  tool: "read_revision",
  gate: { kind: "artifact", action: "artifact.read" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/artifacts/{artifact}/revisions/{revision}" },
  input: { path: artifact.extend({ revision: z.coerce.number().int().positive().pipe(Revision) }) },
  responses: [
    {
      when: "that revision",
      status: 200,
      body: { kind: "json", schema: ArtifactRevision },
      headers: ["ETag"],
    },
  ],
  errors: [...refusals],
  description:
    "Read one saved revision by number, in the same shape as read_artifact. Revisions never change. To roll back to one, publish its manifest unchanged: every byte it lists is already stored.",
});

export const uploadBlob = define({
  name: "uploadBlob",
  tool: "upload_file",
  legacyTool: "upload_blob",
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/blobs/{digest}" },
  input: { path: artifact.extend({ digest: Digest }), body: "bytes" },
  responses: [
    { when: "stored now", status: 201, body: { kind: "json", schema: StoredBlob } },
    { when: "already stored", status: 200, body: { kind: "json", schema: StoredBlob } },
  ],
  errors: [...refusals, "csrf", "too-large"],
  description:
    "Upload one file's bytes under its digest. The digest is sha256: and the SHA-256 of the bytes in lowercase hex. The host hashes what arrives and refuses a mismatch. Over HTTP the body is the raw bytes; over MCP, bytes is their base64. 201 means stored now and 200 already stored; either way a publish may then list the digest. A file is at most the host's publish.fileBytes, which GET /api answers under limits.",
});

export const uploadBlobPart = define({
  name: "uploadBlobPart",
  tool: null,
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/blobs/{digest}/parts" },
  input: {
    path: artifact.extend({ digest: Digest }),
    query: z.object({
      offset: z.coerce.number().int().nonnegative(),
      size: z.coerce.number().int().positive(),
    }),
    body: "bytes",
  },
  responses: [
    { when: "stored now", status: 201, body: { kind: "json", schema: BlobProgress } },
    {
      when: "more to send, or already stored",
      status: 200,
      body: { kind: "json", schema: BlobProgress },
    },
  ],
  errors: [...refusals, "csrf", "too-large"],
  description:
    "Upload one file larger than publish.fileBytes in parts, in order. The digest is the whole file's, size its whole length, and offset where these raw bytes start in it. Each part is at most publish.fileBytes and, but for the last, at least 1 MiB. The answer's received is where the next part starts: a part sent at any other offset is not stored, so a retry or an interrupted upload continues from received. The last part answers 201 once the host has hashed the whole file; a mismatch is refused and drops every part. An unfinished upload is deleted a day after it started. A file is at most publish.largeFileBytes, which GET /api answers under limits; 0 means this host takes no file in parts.",
});

export const readBlob = define({
  name: "readBlob",
  tool: "read_file",
  legacyTool: "read_blob",
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "GET", path: "/api/artifacts/{artifact}/blobs/{digest}" },
  input: { path: artifact.extend({ digest: Digest }) },
  responses: [{ when: "the bytes", status: 200, body: { kind: "bytes" } }],
  errors: [...refusals],
  description:
    "Read the bytes of any file a revision of this artifact lists, by digest, with its media type. Over HTTP they always download: Content-Disposition: attachment, nosniff and a sandbox Content-Security-Policy, so an HTML or SVG file never runs on this origin. Over MCP they are one embedded resource, and structuredContent is {digest, size, type}. Needs the publish action, because server code and migrations are not public to viewers.",
});

export const readPreview = define({
  name: "readPreview",
  tool: "read_preview",
  gate: { kind: "artifact", action: "artifact.read" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/artifacts/{artifact}/preview" },
  input: { path: artifact, query: z.object({ v: z.string().optional() }) },
  responses: [
    {
      when: "the image",
      status: 200,
      body: { kind: "bytes" },
      headers: ["Cache-Control"],
    },
  ],
  errors: [...refusals],
  description:
    "Read the head's preview image, the PNG, JPEG or WebP file named as preview, to anyone the artifact is shared with. An instance on a base shows its own preview when its manifest names one, unless the base revision it serves ships a file at that path, since the base's file wins; otherwise it shows the base's cover, from creation on. Not found when there is none. Over HTTP, v is the image's digest, as the listing's preview URL carries it: while it matches the head's, the image may be cached for a year; otherwise it revalidates. Over MCP the image is one embedded resource.",
});

export const publish = define({
  name: "publish",
  tool: "publish_revision",
  legacyTool: "publish",
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "PUT", path: "/api/artifacts/{artifact}" },
  input: { path: artifact, body: PublishRequest, precondition: "revision" },
  responses: [
    {
      when: "published, or the same publish replayed",
      status: 200,
      body: { kind: "json", schema: PublishAnswer },
      headers: ["ETag"],
    },
  ],
  errors: [
    ...refusals,
    "csrf",
    "precondition-required",
    "stale-revision",
    "missing-content",
    "migration-conflict",
    "migration-failed",
    "tools-invalid",
    "too-large",
  ],
  description:
    'Publish revision n+1 from a whole manifest, naming the head you read: If-Match: "r<n>" over HTTP, expectedRevision n over MCP. Without one the answer is 428 precondition-required; if someone published since, 409 stale-revision with currentRevision. Bytes the host lacks answer 422 missing-content with the digests: upload them, then send the same request again. Migrations apply in the listed order, and applied files never change: put a change in a new file after them. A manifest equal to an earlier revision\'s is a rollback, answered with rollbackOf, and no size limit judges its manifest. Otherwise the host\'s publish limits apply, which GET /api answers under limits: publish.filesPerRevision and publish.revisionBytes to the manifest, publish.fileBytes to each file whose bytes it does not hold yet and to each file in content, publish.inlineBytes to content, and publish.artifactBytes to the bytes the publish adds; past one, 413 too-large names it. A manifest with base, {"artifact": "art_…", "revision": n} to pin a released revision or {"artifact": "art_…", "channel": "<name>"} to follow a release channel, runs that artifact\'s app on this one\'s files and data: it needs the base action there, ships no entry, fallback, server, bindings, migrations, mcp, tools, listing or skill, and may not ship a path the base defines. The answer\'s base names the base revision resolved now. A retry after a lost answer replays 200.',
});

export const mintPublishCredential = define({
  name: "mintPublishCredential",
  tool: "mint_publish_credential",
  gate: { kind: "artifact", action: "artifact.publish" },
  scope: "bricole:write",
  http: { method: "POST", path: "/api/artifacts/{artifact}/publish-credentials" },
  input: { path: artifact },
  responses: [
    {
      when: "minted",
      status: 201,
      body: { kind: "json", schema: MintedPublishCredential },
    },
  ],
  errors: [...refusals, "csrf"],
  description:
    "Mint a credential that publishes this artifact from disk: pipe this whole answer, as one JSON line, to bricole publish [<folder>] --artifact <id> --credential-stdin (or without --artifact, from the folder linked to this artifact). It is shown once and lives until expiresAt: lifetimes.publishCredentialSeconds, which GET /api answers under limits, or sooner if the session that minted it ends sooner. It may call only upload_file and publish_revision on this artifact, over /api; anything else answers 401. Each use checks again that you may still publish here and that the connection, token or session that minted it still stands; once it has expired or that has ended, it answers 401, so mint again with a credential that still works. revision is the head now, which the CLI publishes against, so mint again after any publish. Never put the credential in a command's arguments, an environment variable, a URL, a log or a project file. An agent that cannot pipe may write the answer to a temporary file made with mktemp (mode 0600, outside the project), run bricole publish … --credential-stdin < that file, and delete the file when the command ends, whether or not the publish succeeded.",
});
