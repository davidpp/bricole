import { maxLabelChars, contextUnits, quoteUnits } from "./constants";
import { z } from "zod";
import { ActorKind } from "./actors";
import { ActorId, CommentId, EntityKey, Revision } from "./ids";
import { RequestKey, Role, Text } from "./primitives";

// A comment points at the revision its author saw, and optionally at a view, a part and some text
// within it. With none of these it is about the whole artifact. The host checks the
// shape and keeps the rest as the author's claim: it renders nothing to compare a quote with.

/** A region the app's UI declares with a key: 1–128 printable characters, no whitespace. */
const ElementKey = z
  .string()
  .regex(/^[^\s\p{Cc}]{1,128}$/u, "1 to 128 printable characters with no space");

/**
 * A view of the artifact: its path and query relative to its own origin, such as
 * `/week/2026-11-23`, at most 1,024 characters. It never names another origin, so
 * `//host`, a backslash a browser reads as a slash, a scheme and a fragment are refused, and so is
 * any control character.
 */
export const ViewPath = z
  .string()
  .max(1024)
  .regex(
    /^\/(?![/\\])[^\\#\p{Cc}]*$/u,
    "a path on this artifact, such as /week/2026-11-23, never //host",
  );

export const Part = z.union([
  z.strictObject({ element: ElementKey }),
  z.strictObject({ entity: EntityKey }),
]);
export type Part = z.infer<typeof Part>;

export const TextQuote = z
  .strictObject({
    exact: Text.min(1).max(quoteUnits),
    prefix: Text.max(contextUnits),
    suffix: Text.max(contextUnits),
    /** UTF-16 offsets into the scope's text, as JavaScript string indexes count. */
    start: z.number().int().nonnegative().optional(),
    end: z.number().int().nonnegative().optional(),
  })
  .refine((text) => (text.start === undefined) === (text.end === undefined), {
    message: "send start and end together, or neither",
  })
  .refine(
    (text) =>
      text.start === undefined ||
      text.end === undefined ||
      text.end - text.start === text.exact.length,
    { message: "end - start must equal the length of exact" },
  );

export const CommentTarget = z
  .strictObject({
    /** The app's path and query relative to its root, such as `/week/2026-11-23`. */
    path: ViewPath.optional(),
    part: Part.optional(),
    text: TextQuote.optional(),
    /** What the part was called, as the author saw it; required with `part`. */
    label: Text.min(1).max(maxLabelChars).optional(),
  })
  .refine((target) => target.part === undefined || target.label !== undefined, {
    message: "a target with a part needs its label",
    path: ["label"],
  });
export type CommentTarget = z.infer<typeof CommentTarget>;

export const Body = Text.max(10_000).regex(/\S/, "a comment needs some text");

/** Exactly one of `target`, for a new thread, and `inReplyTo`, for a reply. */
export const CommentRequest = z
  .object({
    revision: Revision,
    target: CommentTarget.optional(),
    inReplyTo: CommentId.optional(),
    body: Body,
    requestKey: RequestKey,
  })
  .refine((request) => (request.target === undefined) !== (request.inReplyTo === undefined), {
    message: "send exactly one of target, for a new thread, and inReplyTo, for a reply",
  });
export type CommentRequest = z.infer<typeof CommentRequest>;

/** A thread's state, on its first comment. Send `version` back as `expected` to change it. */
export const Resolution = z.object({
  state: z.enum(["open", "resolved"]),
  version: z.number().int().nonnegative(),
  by: z
    .object({ id: ActorId, label: z.string(), via: z.object({ label: z.string() }).optional() })
    .optional(),
  at: z.iso.datetime().optional(),
});
export type Resolution = z.infer<typeof Resolution>;

export const Comment = z.object({
  id: CommentId,
  /** The change number of the post. */
  seq: z.number().int().positive(),
  /** A reply's seq; on a first comment, its seq or its thread's latest resolve or reopen, if later. */
  changed: z.number().int().positive(),
  /** `role` is the author's current role, null once their grant is gone. */
  author: z.object({ id: ActorId, label: z.string(), kind: ActorKind, role: Role.nullable() }),
  via: z.object({ label: z.string() }).optional(),
  revision: Revision,
  target: CommentTarget.optional(),
  inReplyTo: CommentId.optional(),
  body: z.string(),
  createdAt: z.iso.datetime(),
  resolution: Resolution.optional(),
});
export type Comment = z.infer<typeof Comment>;

/** The change feed: every comment whose `changed` is after `after`, in that order. */
export const ListCommentsQuery = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  state: z.enum(["open", "resolved", "all"]).default("all"),
});
export type ListCommentsQuery = z.infer<typeof ListCommentsQuery>;

/** `next` is the last `changed` returned, or `after` itself when nothing is. */
export const CommentList = z.object({
  comments: z.array(Comment),
  next: z.number().int().nonnegative(),
});
export type CommentList = z.infer<typeof CommentList>;

/** Resolve or reopen a thread, only while `expected` is its current version. */
export const ResolutionRequest = z.object({
  resolved: z.boolean(),
  expected: z.number().int().nonnegative(),
  requestKey: RequestKey,
});
export type ResolutionRequest = z.infer<typeof ResolutionRequest>;
