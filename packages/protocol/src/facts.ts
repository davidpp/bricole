import { z } from "zod";
import { ActorId, CommentId, ConnectionId, Revision, TokenId } from "./ids";
import { ReleaseChannel } from "./manifest";
import { PropertyKey } from "./properties";
import { Role, WorkspaceRole } from "./primitives";
import { ToolName } from "./tools";

// The artifact's event log: one append-only record of what happened on it, written in
// the transaction of the change it records. A fact is attribution, never content: `refs` names
// what changed by ID, as an event names what changed (events.ts), and never carries a comment's
// body, a row or a tool's arguments.

/**
 * How the actor proved who it was, by the credential's non-secret ID where it has one: `tok_` for
 * an agent token and `con_` for an OAuth connection. A browser session has no ID that is not a
 * secret's digest, so it records its kind alone. A minted publish credential records the
 * credential that minted it.
 */
export const FactSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("session") }),
  z.strictObject({ kind: z.literal("token"), id: TokenId }),
  z.strictObject({ kind: z.literal("connection"), id: ConnectionId }),
]);
export type FactSource = z.infer<typeof FactSource>;

/**
 * `unknown` is a fact whose credential nothing recorded: a grant removal reserved before the event
 * log and completed after it. `standing` is a fact no caller was present for, which the platform
 * wrote acting on the instruction revision `revision` recorded, with that revision's author and
 * `via` as the fact's actor.
 */
export const FactCredential = z.discriminatedUnion("kind", [
  ...FactSource.options,
  z.strictObject({ kind: z.literal("publish-credential"), source: FactSource }),
  z.strictObject({ kind: z.literal("unknown") }),
  z.strictObject({ kind: z.literal("standing"), revision: Revision }),
]);
export type FactCredential = z.infer<typeof FactCredential>;

/**
 * A credential as listEvents answers it: whole to a reader holding artifact.publish, its kind
 * alone to any other, so a viewer never learns another actor's `tok_` or `con_` ID.
 */
export const ListedCredential = z.union([
  FactCredential,
  z.strictObject({
    kind: z.enum(["session", "token", "connection", "publish-credential", "unknown", "standing"]),
  }),
]);
export type ListedCredential = z.infer<typeof ListedCredential>;

/**
 * What a tool call came to: the app's answer, an answer with isError, an answer the platform could
 * not use, or a runtime that did not run it or failed while it ran. A call refused before app code
 * records nothing; a `tool.called` with no `tool.finished` came to an unknown outcome.
 */
export const ToolOutcome = z.enum(["ok", "tool-error", "app-error", "unavailable"]);
export type ToolOutcome = z.infer<typeof ToolOutcome>;

const fact = <T extends string, R extends z.ZodRawShape, C extends z.ZodType>(
  type: T,
  refs: R,
  credential: C,
) =>
  z.object({
    seq: z.number().int().positive(),
    at: z.iso.datetime(),
    type: z.literal(type),
    actor: ActorId,
    via: ConnectionId.optional(),
    credential,
    refs: z.strictObject(refs),
  });

const factTypes = <C extends z.ZodType>(credential: C) =>
  z.discriminatedUnion("type", [
    fact("revision.published", { revision: Revision }, credential),
    fact("revision.rolled-back", { revision: Revision, rollbackOf: Revision }, credential),
    fact("grant.set", { target: ActorId, role: Role }, credential),
    fact("grant.removed", { target: ActorId }, credential),
    fact(
      "comment.posted",
      { comment: CommentId, revision: Revision, inReplyTo: CommentId.optional() },
      credential,
    ),
    fact("comment.resolved", { comment: CommentId }, credential),
    fact("comment.reopened", { comment: CommentId }, credential),
    fact("website.released", { revision: Revision }, credential),
    fact("website.offline", {}, credential),
    fact(
      "property.set",
      {
        key: PropertyKey,
        added: z.array(PropertyKey).optional(),
        removed: z.array(PropertyKey).optional(),
      },
      credential,
    ),
    fact("artifact.deleted", {}, credential),
    fact("tool.called", { tool: ToolName, revision: Revision }, credential),
    fact(
      "tool.finished",
      { call: z.number().int().positive(), tool: ToolName, outcome: ToolOutcome },
      credential,
    ),
    // The share link's changes. Their refs carry no secret, password or hash.
    fact("link.enabled", {}, credential),
    fact("link.reset", {}, credential),
    fact("link.disabled", {}, credential),
    fact("link.password.set", {}, credential),
    fact("link.password.cleared", {}, credential),
    // A base's release channels, and the base revision an instance serves. In
    // `base.moved` and `base.blocked`, `revision` is the instance's own revision and `from` and
    // `to` are base revisions; `from` is absent on the first serve.
    fact("release.moved", { channel: ReleaseChannel, revision: Revision }, credential),
    fact("release.removed", { channel: ReleaseChannel }, credential),
    // What everyone signed in to the workspace may do without a grant.
    fact("workspace-access.set", { role: WorkspaceRole }, credential),
    fact("workspace-access.removed", {}, credential),
    fact(
      "base.moved",
      {
        revision: Revision,
        from: Revision.optional(),
        to: Revision,
        cause: z.enum(["publish", "release", "create"]),
      },
      credential,
    ),
    fact(
      "base.blocked",
      { revision: Revision, to: Revision, reason: z.enum(["migration-failed", "differs"]) },
      credential,
    ),
  ]);

/**
 * Every fact type. Persisted data: a type, once written, stays decodable by every later host, so
 * this list only grows.
 */
export const Fact = factTypes(FactCredential);
export type Fact = z.infer<typeof Fact>;
export type FactType = Fact["type"];

/** A fact as listEvents answers it: `via` and the credential's IDs only to artifact.publish. */
export const ListedFact = factTypes(ListedCredential);
export type ListedFact = z.infer<typeof ListedFact>;

/** A fact as its operation hands it to the log; the log numbers and stamps it. */
export type FactRecord = {
  [T in FactType]: { readonly type: T; readonly refs: Extract<Fact, { type: T }>["refs"] };
}[FactType];

export const ListEventsQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListEventsQuery = z.infer<typeof ListEventsQuery>;

/**
 * `next` is the last seq the page scanned, whether or not the caller could see that fact, or
 * `after` itself when there was nothing after it: listing after `next` never repeats a fact and
 * never skips one.
 */
export const EventList = z.object({
  events: z.array(ListedFact),
  next: z.number().int().nonnegative(),
});
export type EventList = z.infer<typeof EventList>;
