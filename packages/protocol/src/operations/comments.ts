import { z } from "zod";
import {
  Comment,
  CommentList,
  CommentRequest,
  ListCommentsQuery,
  ResolutionRequest,
} from "../comment";
import { ArtifactId, CommentId } from "../ids";
import { define } from "./definition";

// The comment operations: comments on any artifact, their change feed and resolution.

const artifact = z.object({ artifact: ArtifactId });
const refusals = [
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "invalid-request",
  "unavailable",
] as const;

export const comment = define({
  name: "comment",
  tool: "add_comment",
  legacyTool: "comment",
  gate: { kind: "artifact", action: "comments.write" },
  scope: "bricole:write",
  http: { method: "POST", path: "/api/artifacts/{artifact}/comments" },
  input: { path: artifact, body: CommentRequest },
  responses: [
    {
      when: "posted, or the same post retried with its requestKey",
      status: 201,
      body: { kind: "json", schema: Comment },
    },
  ],
  errors: [...refusals, "csrf"],
  description:
    "Comment on the revision you saw. A new thread sends target: {} for the whole artifact, or any of path (the app view, such as /week/2026-11-23), part ({element} for a region key or {entity} for an entity key the app declares), text ({exact, prefix, suffix}: the words, with up to 32 characters before and after, and optional UTF-16 start and end) and label (what the part was called; required with part). A reply sends inReplyTo instead of target. body is 1 to 10,000 characters. requestKey makes a retry answer the comment already stored; the same key with a different request is invalid-request. A comment never changes the artifact.",
});

export const listComments = define({
  name: "listComments",
  tool: "list_comments",
  gate: { kind: "artifact", action: "comments.read" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/artifacts/{artifact}/comments" },
  input: { path: artifact, query: ListCommentsQuery },
  responses: [
    { when: "the changes after `after`", status: 200, body: { kind: "json", schema: CommentList } },
  ],
  errors: [...refusals],
  description:
    "List comment changes after a change number: posts, resolves and reopens, replies included, in changed order. Keep the next of the last unfiltered page you fully processed and list after it; an id seen again at a newer changed is an update, not a new comment. state filters by thread on its current state, so a filtered page's next is not a durable cursor: catch up on the unfiltered feed and filter yourself.",
});

export const resolveComment = define({
  name: "resolveComment",
  tool: "resolve_comment",
  gate: { kind: "artifact", action: "comments.resolve" },
  scope: "bricole:write",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/comments/{comment}/resolution" },
  input: { path: artifact.extend({ comment: CommentId }), body: ResolutionRequest },
  responses: [
    {
      when: "the thread's first comment, as it now stands",
      status: 200,
      body: { kind: "json", schema: Comment },
    },
  ],
  errors: [...refusals, "csrf", "stale-resolution"],
  description:
    "Resolve or reopen a thread, by its first comment. resolved true resolves it and false reopens it. expected is the thread's resolution version, 0 before any; a stale one answers 409 stale-resolution with the current state, so read it before deciding again. requestKey makes a retry answer the current state without changing it twice.",
});
