import { z } from "zod";
import type { Result } from "./result";

// Bricole IDs are the external contract; Cloudflare object IDs never leave the host.
// "Lowercase base32" is the RFC 4648 alphabet, lowercased: 26 characters carry 130 random bits.
const base32Alphabet = "abcdefghijklmnopqrstuvwxyz234567";
const randomPart = "[a-z2-7]{26}";

export const ArtifactId = z
  .string()
  .regex(new RegExp(`^art_${randomPart}$`))
  .brand<"ArtifactId">();
export type ArtifactId = z.infer<typeof ArtifactId>;

export const ActorId = z
  .string()
  .regex(new RegExp(`^act_${randomPart}$`))
  .brand<"ActorId">();
export type ActorId = z.infer<typeof ActorId>;

export const CommentId = z
  .string()
  .regex(new RegExp(`^cmt_${randomPart}$`))
  .brand<"CommentId">();
export type CommentId = z.infer<typeof CommentId>;

// Names one agent token so the operator can list and revoke it. Not a secret: it never authenticates.
export const TokenId = z
  .string()
  .regex(new RegExp(`^tok_${randomPart}$`))
  .brand<"TokenId">();
export type TokenId = z.infer<typeof TokenId>;

// A delegated agent's connection to a person, shown beside that person as `via`.
export const ConnectionId = z
  .string()
  .regex(new RegExp(`^con_${randomPart}$`))
  .brand<"ConnectionId">();
export type ConnectionId = z.infer<typeof ConnectionId>;

/**
 * An app's own name for one of its things, minted by the app and never changed. The
 * host checks only the form; an `act_` ID, a UUID or a slug such as `item-42` all fit.
 */
export const EntityKey = z
  .string()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/,
    "letters, digits, ., _, : or -, starting with a letter or digit",
  );
export type EntityKey = z.infer<typeof EntityKey>;

/** The SHA-256 of a file's bytes, lowercase hex, as a manifest names it. */
export const Digest = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/, "sha256: followed by 64 lowercase hex digits")
  .brand<"Digest">();
export type Digest = z.infer<typeof Digest>;

export const Revision = z.number().int().positive().brand<"Revision">();
export type Revision = z.infer<typeof Revision>;

// A bearer secret: never in a URL, log, document or commit. The host stores only its SHA-256 digest.
export const AgentToken = z
  .string()
  .regex(/^pat_[A-Za-z0-9_-]{43}$/)
  .brand<"AgentToken">();
export type AgentToken = z.infer<typeof AgentToken>;

/**
 * A minted publish credential, a bearer secret like an agent token: it may call only
 * uploadBlob and publish on the one artifact it was minted for, for lifetimes.publishCredentialSeconds.
 */
export const PublishCredential = z
  .string()
  .regex(/^ppc_[A-Za-z0-9_-]{43}$/)
  .brand<"PublishCredential">();
export type PublishCredential = z.infer<typeof PublishCredential>;

export function parseArtifactId(raw: string): Result<ArtifactId, "malformed-artifact-id"> {
  const parsed = ArtifactId.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, error: "malformed-artifact-id" };
}

type IdPrefix = {
  art: ArtifactId;
  act: ActorId;
  cmt: CommentId;
  tok: TokenId;
  con: ConnectionId;
};

const idSchemas: { readonly [P in keyof IdPrefix]: { parse(raw: unknown): IdPrefix[P] } } = {
  art: ArtifactId,
  act: ActorId,
  cmt: CommentId,
  tok: TokenId,
  con: ConnectionId,
};

/**
 * Formats a new ID from 26 random bytes, e.g. `crypto.getRandomValues(new Uint8Array(26))`.
 * Each byte contributes its low 5 bits; 256 is a multiple of 32, so every character stays uniform.
 */
export function formatId<P extends keyof IdPrefix>(prefix: P, random: Uint8Array): IdPrefix[P] {
  if (random.length !== 26) throw new RangeError("formatId needs exactly 26 random bytes");
  let suffix = "";
  for (const byte of random) suffix += base32Alphabet[byte & 31];
  // Parsed rather than cast, so a formatting bug fails here instead of minting a bad ID.
  return idSchemas[prefix].parse(`${prefix}_${suffix}`);
}

// The strong ETag of revision n is "r<n>"; publish sends it back in If-Match.
export function revisionEtag(revision: Revision): string {
  return `"r${revision}"`;
}

export function parseRevisionEtag(header: string): Result<Revision, "malformed-etag"> {
  const match = /^"r([1-9][0-9]*)"$/.exec(header.trim());
  const parsed = Revision.safeParse(match ? Number(match[1]) : Number.NaN);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: "malformed-etag" };
}
