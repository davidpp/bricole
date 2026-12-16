import type {
  Actor,
  ActorId,
  ArtifactId,
  ArtifactProperties,
  ConnectionId,
  Digest,
  ListedArtifact,
  ListingSort,
  Relation,
  Revision,
  Role,
} from "@bricole/protocol";
import type { Position } from "../../domain/catalog";

/** An actor as the directory knows it. `label` is what the reader shows as "Signed in as". */
export type ActorRecord = Actor;

/**
 * Credentials reach the directory only as SHA-256 digests the edge computed, so a bearer token or
 * session cookie never enters Durable Object storage or its RPC arguments.
 */
export type CredentialDigest = string;

/**
 * The credential that authenticated a request, as a write checks again, in its own transaction,
 * that it still stands: a disable, a revoke or a sign-out landing between the edge's check and the
 * write then stops the write too. A publish credential is never the source of anything written.
 */
export type CredentialSource =
  | { readonly kind: "session"; readonly digest: CredentialDigest }
  | { readonly kind: "token"; readonly digest: CredentialDigest }
  | { readonly kind: "connection"; readonly id: ConnectionId }
  | { readonly kind: "publish-credential" };

/**
 * Who an admin write acts as: an actor, whose credential and host role the write
 * checks again in its own transaction and whose ID it stamps where a row records who acted, or the
 * operator, whom the edge authenticated with OPERATOR_TOKEN and who names no actor.
 */
export type Acting =
  | { readonly kind: "operator" }
  | { readonly kind: "actor"; readonly actor: ActorId; readonly source: CredentialSource };

/** The acting actor's host role no longer holds the action: nothing was written. */
export type NotPermitted = { readonly error: "not-permitted" };

/** The write would leave no enabled admin, and only the operator may do that: nothing was written. */
export type LastAdmin = { readonly error: "last-admin" };

/** The credential that asked has ended since the edge authenticated it: nothing was written. */
export type CredentialEnded = { readonly error: "credential-ended" };

/** The host has had an admin, so the setup code claims nothing: nothing was written. */
export type SetupClosed = { readonly error: "setup-closed" };

/** What every member's listing shows of one artifact: its head as its object last delivered it. */
export type ListedDisplay = {
  readonly id: ArtifactId;
  readonly title: string;
  readonly revision: Revision;
  /**
   * The digest of the image the head names as its preview, or null. An artifact object
   * from before the field, still running through a deploy, leaves it out: the directory reads that
   * as null.
   */
  readonly preview?: Digest | null;
  readonly properties?: ArtifactProperties;
  readonly propertiesVersion?: number;
  /**
   * The property filters the head's manifest asks to list its viewers' artifacts within, [] for
   * all of them, or null when it asks for none. An object from before the field leaves
   * it out, read as null.
   */
  readonly listing?: readonly string[] | null;
  /**
   * When the head was published, as an ISO time. An object from before the field leaves it out:
   * the directory keeps the row's time, or takes the delivery's for a new row.
   */
  readonly updated?: string;
  /**
   * The base artifact the head names, or null when it runs its own app. An object
   * from before the field leaves it out, read as null.
   */
  readonly base?: ArtifactId | null;
  /**
   * The instance's base move the row reflects, by its seq: a follower's served base
   * revision, and with it its preview and listing request, moves under the same head revision. 0
   * or absent for an artifact with no base, or an object from before the field.
   */
  readonly served?: number;
};

/**
 * One actor's membership on an artifact as of the artifact's update `seq`, as the artifact's
 * outbox recorded it. `since` is when the actor joined, which a later role change keeps.
 */
export type MembershipUpdate = {
  readonly actor: ActorId;
  /** null removes the membership, leaving a tombstone at `seq`. */
  readonly role: Role | null;
  readonly since: string;
  readonly seq: number;
};

/**
 * One page of an actor's listing: up to `count` rows of `relation` in `sort` order, `updated` when
 * left out, after `after` when given. An `after` of another sort is the caller's to refuse.
 */
export type ListingRead = {
  readonly relation: Relation;
  readonly sort?: ListingSort;
  readonly property?: string[] | undefined;
  /** Only rows whose head names this base artifact. */
  readonly base?: ArtifactId | undefined;
  readonly after: Position | undefined;
  readonly count: number;
};

/**
 * The rows of one read, already titled and with their owners named. `holdsAny` says whether the
 * actor has any row in that relation at all, so a page read past the end can tell "no more" from
 * "nothing yet".
 */
export type ListingRows = { readonly rows: readonly ListedArtifact[]; readonly holdsAny: boolean };

/**
 * A credential an event stream remembers, by the digest the edge computed: a `pat_` token, or an
 * artifact cookie, which its parent session also ends.
 */
export type CredentialProof = {
  readonly kind: "token" | "artifact-cookie";
  readonly digest: CredentialDigest;
};

/** A credential that is alive now, and the actor it names. */
export type LiveProof = CredentialProof & { readonly actor: ActorId };
