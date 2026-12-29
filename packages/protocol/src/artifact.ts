import { maxTitleChars } from "./constants";
import { z } from "zod";
import { NamedActor } from "./actors";
import { ArtifactId, ConnectionId, Digest, PublishCredential, Revision } from "./ids";
import { AppliedMigration, FileRef, Manifest, ReleaseChannel } from "./manifest";
import { RequestKey, Text } from "./primitives";
import { ToolList } from "./tools";

// Create, publish and read: an artifact is a stable address with a history of immutable revisions,
// each a bundle of files and its manifest. Reads answer fields and the manifest,
// never bytes; bytes travel by digest.

export const Title = Text.max(maxTitleChars).regex(/\S/, "a title needs some text");

/**
 * Bytes sent inside the request, keyed by digest, so a small bundle publishes in one request. The
 * host hashes each entry and refuses one whose digest does not match. For any file, of any kind.
 */
export const InlineContent = z.record(
  Digest,
  z.union([
    z.strictObject({ utf8: Text }),
    z.strictObject({ base64: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, "standard base64") }),
  ]),
);
export type InlineContent = z.infer<typeof InlineContent>;

/** Without a manifest, revision 1 is the empty bundle. A create provisions nothing. */
export const CreateArtifactRequest = z.object({
  title: Title,
  manifest: Manifest.optional(),
  content: InlineContent.optional(),
  /** Retrying with the same key returns the same artifact instead of a second one. */
  requestKey: RequestKey.optional(),
});
export type CreateArtifactRequest = z.infer<typeof CreateArtifactRequest>;

/** Sent with If-Match naming the head the caller read. Without a title, the current one carries over. */
export const PublishRequest = z.object({
  title: Title.optional(),
  manifest: Manifest,
  content: InlineContent.optional(),
});
export type PublishRequest = z.infer<typeof PublishRequest>;

/** One revision as every read answers it. `url` is the artifact's stable address, `/a/{id}`. */
export const ArtifactRevision = z.object({
  id: ArtifactId,
  url: z.url(),
  revision: Revision,
  title: z.string(),
  createdAt: z.iso.datetime(),
  /** Who published it, from the authenticated caller, never from the body. */
  author: NamedActor,
  /** The connection, when a connected agent published for that person. */
  via: z.object({ id: ConnectionId, label: z.string() }).optional(),
  manifest: Manifest,
  /** The SHA-256 of the manifest's canonical JSON (RFC 8785); retries and rollbacks are recognised by it. */
  manifestDigest: Digest,
  /**
   * The tool registry stored with the revision, present only when the manifest sets mcp.
   * It was validated when it was produced; a read answers it as stored, unknown
   * fields included, so a revision published under earlier rules still reads back whole.
   */
  tools: ToolList.optional(),
  /**
   * On a based revision only: its manifest's base, with the base revision resolved when it was
   * published. Immutable like the rest of the row; a follower's later moves are in `baseState`
   * and `base_moves`, never here.
   */
  base: z
    .object({ artifact: ArtifactId, channel: ReleaseChannel.optional(), revision: Revision })
    .optional(),
});
export type ArtifactRevision = z.infer<typeof ArtifactRevision>;

/**
 * What a based head serves now, on a read of the head only. `serving` is absent
 * until the first advance completes. `channel` is "missing" while the followed channel, or its
 * base, does not answer. `pending` is a move that has not completed: blocked by a failure that
 * would repeat, or retrying. `shadowed` lists the instance's paths a later base revision defines,
 * which the base's files win.
 */
export const BaseState = z.object({
  serving: Revision.optional(),
  since: z.iso.datetime().optional(),
  channel: z.literal("missing").optional(),
  pending: z
    .object({
      revision: Revision,
      at: z.iso.datetime(),
      failed: z.object({ name: z.string(), message: z.string() }).optional(),
      reason: z.enum(["migration-failed", "differs", "retrying"]),
    })
    .optional(),
  shadowed: z.array(z.string()).optional(),
});
export type BaseState = z.infer<typeof BaseState>;

/** Where one release channel points, and who last moved it. */
export const Release = z.object({
  channel: ReleaseChannel,
  revision: Revision,
  movedAt: z.iso.datetime(),
  movedBy: NamedActor,
});
export type Release = z.infer<typeof Release>;

/** A publish answers the new revision, what its migrations did, and which earlier revision it repeats. */
export const PublishAnswer = ArtifactRevision.extend({
  migrations: z.object({
    applied: z.array(AppliedMigration),
    /** On a rollback: the applied files this revision's list lacks, so the schema is ahead of its code. */
    ahead: z.array(FileRef),
  }),
  rollbackOf: Revision.optional(),
});
export type PublishAnswer = z.infer<typeof PublishAnswer>;

/** A file's bytes as stored: what `readBlob` names beside the bytes themselves. */
export const BlobInfo = z.object({
  digest: Digest,
  size: z.number().int().nonnegative(),
  type: z.string(),
});
export type BlobInfo = z.infer<typeof BlobInfo>;

/** Upload answers what is now stored under the digest. */
export const StoredBlob = z.object({ digest: Digest, size: z.number().int().nonnegative() });
export type StoredBlob = z.infer<typeof StoredBlob>;

/** An upload in parts: `received` is where the next part starts, and equals `size` once stored. */
export const BlobProgress = StoredBlob.extend({ received: z.number().int().nonnegative() });
export type BlobProgress = z.infer<typeof BlobProgress>;

/**
 * A minted publish credential, shown once. `revision` is the head when it was minted:
 * the credential cannot read, so the publisher publishes against this one. The whole answer is what
 * `bricole publish --credential-stdin` reads on stdin, as one JSON line.
 */
export const MintedPublishCredential = z.object({
  credential: PublishCredential,
  expiresAt: z.iso.datetime(),
  artifact: ArtifactId,
  revision: Revision,
});
export type MintedPublishCredential = z.infer<typeof MintedPublishCredential>;
