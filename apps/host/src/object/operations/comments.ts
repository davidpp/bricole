import {
  formatId,
  type CommentId,
  type CommentRequest,
  type ListCommentsQuery,
  type ResolutionRequest,
  type Result,
} from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { hasRevision, selectComment, selectFeed, selectReceipt } from "../storage/comment-read";
import {
  insertComment,
  insertReceipt,
  insertResolution,
  takeChange,
} from "../storage/comment-write";
import { roleOf } from "./stored";
import { attributionOf, recordFact } from "./stored-events";
import {
  canonicalJson,
  toStoredComment,
  type ReceiptRequest,
  type StoredComment,
  type StoredResolution,
} from "./stored-comments";

// Comments, their change feed and resolution. Each operation decides the caller's
// grant inside its own transaction before reading anything else, and a post or resolution writes
// its receipt in that transaction. A comment never changes the artifact: nothing here writes a
// revision.

/** The request names something this artifact does not have, or reuses a key; `message` says which. */
export type CommentRefused = { readonly error: "invalid-request"; readonly message: string };

export type CommentInput = { readonly request: CommentRequest };
export type CommentResult = Result<StoredComment, Denied | CommentRefused>;

/** Posts a comment or a reply in one transaction with its receipt. */
export async function comment(
  context: ObjectContext,
  caller: ActorCaller,
  input: CommentInput,
): Promise<CommentResult> {
  const { sql } = context.storage;
  const { request } = input;
  const receipt: ReceiptRequest = {
    operation: "comment",
    revision: request.revision,
    ...(request.target === undefined ? {} : { target: request.target }),
    ...(request.inReplyTo === undefined ? {} : { inReplyTo: request.inReplyTo }),
    body: request.body,
  };
  const outcome = context.storage.transactionSync(
    (): Result<{ comment: StoredComment; posted: boolean }, Denied | CommentRefused> => {
      const decision = decideArtifact("comments.write", roleOf(sql, caller), caller.credential, []);
      if (!decision.ok) return { ok: false, error: decision.error };
      const repeat = repeated(sql, caller, request.requestKey, receipt);
      if (repeat !== undefined)
        return repeat.ok ? { ok: true, value: { comment: repeat.value, posted: false } } : repeat;
      if (!hasRevision(sql, request.revision))
        return refused(
          `revision: revision ${request.revision} does not exist on this artifact. Send the revision you read.`,
        );
      if (request.inReplyTo !== undefined) {
        const thread = selectComment(sql, request.inReplyTo);
        if (thread === undefined)
          return refused(`inReplyTo: ${request.inReplyTo} is not a comment on this artifact.`);
        if (thread["in_reply_to"] !== null)
          return refused(
            `inReplyTo: ${request.inReplyTo} is itself a reply. Reply to its thread's first comment, ${String(thread["in_reply_to"])}.`,
          );
      }
      const id = formatId("cmt", crypto.getRandomValues(new Uint8Array(26)));
      insertComment(sql, {
        seq: takeChange(sql),
        id,
        author: caller.actor,
        via: caller.via ?? null,
        revision: request.revision,
        target: request.target === undefined ? null : canonicalJson(request.target),
        inReplyTo: request.inReplyTo ?? null,
        body: request.body,
        createdAt: new Date().toISOString(),
      });
      insertReceipt(sql, caller.actor, request.requestKey, canonicalJson(receipt), id);
      recordFact(sql, attributionOf(caller), {
        type: "comment.posted",
        refs: {
          comment: id,
          revision: request.revision,
          ...(request.inReplyTo === undefined ? {} : { inReplyTo: request.inReplyTo }),
        },
      });
      return { ok: true, value: { comment: read(sql, id), posted: true } };
    },
  );
  if (!outcome.ok) return outcome;
  const { comment: stored, posted } = outcome.value;
  if (posted) await wake(context, stored.seq);
  return { ok: true, value: stored };
}

export type ListCommentsInput = { readonly query: ListCommentsQuery };
export type ListCommentsResult = Result<
  { readonly comments: readonly StoredComment[]; readonly next: number },
  Denied
>;

/**
 * The change feed after a change number: posts, resolves and reopens, replies included and flat,
 * in `changed` order. `changed` is unique per artifact, so paging on `after` skips nothing.
 */
export async function listComments(
  context: ObjectContext,
  caller: ActorCaller,
  input: ListCommentsInput,
): Promise<ListCommentsResult> {
  const { sql } = context.storage;
  const { after, limit, state } = input.query;
  return context.storage.transactionSync((): ListCommentsResult => {
    const decision = decideArtifact("comments.read", roleOf(sql, caller), caller.credential, []);
    if (!decision.ok) return { ok: false, error: decision.error };
    const resolved = state === "all" ? undefined : state === "resolved";
    const comments = selectFeed(sql, after, limit, resolved).map(toStoredComment);
    return { ok: true, value: { comments, next: comments.at(-1)?.changed ?? after } };
  });
}

/** `expected` was not the thread's version: someone changed it since the caller read it. */
export type StaleResolution = {
  readonly error: "stale-resolution";
  readonly resolution: StoredResolution;
};

/** `comment` names no comment on this artifact. */
export type NoSuchComment = { readonly error: "no-such-comment" };

export type ResolveCommentInput = {
  readonly comment: CommentId;
  readonly request: ResolutionRequest;
};
type ResolveRefusal = Denied | CommentRefused | StaleResolution | NoSuchComment;
export type ResolveCommentResult = Result<StoredComment, ResolveRefusal>;

/**
 * Resolves or reopens a thread while `expected` holds, in this order: the grant, the
 * thread, a repeat under the key, the precondition, then the write. A refusal writes no receipt, so
 * a retry under the same key is decided afresh; a success writes one even when nothing changed.
 */
export async function resolveComment(
  context: ObjectContext,
  caller: ActorCaller,
  input: ResolveCommentInput,
): Promise<ResolveCommentResult> {
  const { sql } = context.storage;
  const { request } = input;
  const receipt: ReceiptRequest = {
    operation: "resolveComment",
    comment: input.comment,
    resolved: request.resolved,
    expected: request.expected,
  };
  const outcome = context.storage.transactionSync(
    (): Result<{ comment: StoredComment; changed: number | undefined }, ResolveRefusal> => {
      const decision = decideArtifact(
        "comments.resolve",
        roleOf(sql, caller),
        caller.credential,
        [],
      );
      if (!decision.ok) return { ok: false, error: decision.error };
      const row = selectComment(sql, input.comment);
      if (row === undefined) return { ok: false, error: { error: "no-such-comment" } };
      if (row["in_reply_to"] !== null)
        return refused(
          `comment: ${input.comment} is a reply. Resolve its thread by the first comment, ${String(row["in_reply_to"])}.`,
        );
      const repeat = repeated(sql, caller, request.requestKey, receipt);
      if (repeat !== undefined)
        return repeat.ok
          ? { ok: true, value: { comment: repeat.value, changed: undefined } }
          : repeat;
      const current = toStoredComment(row).resolution ?? { state: "open", version: 0 };
      if (request.expected !== current.version)
        return { ok: false, error: { error: "stale-resolution", resolution: current } };
      // Asking for the state the thread is already in succeeds without a change number.
      let changed: number | undefined;
      if ((current.state === "resolved") !== request.resolved) {
        changed = takeChange(sql);
        insertResolution(sql, {
          seq: changed,
          comment: input.comment,
          resolved: request.resolved,
          actor: caller.actor,
          via: caller.via ?? null,
          at: new Date().toISOString(),
        });
        recordFact(sql, attributionOf(caller), {
          type: request.resolved ? "comment.resolved" : "comment.reopened",
          refs: { comment: input.comment },
        });
      }
      insertReceipt(sql, caller.actor, request.requestKey, canonicalJson(receipt), input.comment);
      return { ok: true, value: { comment: read(sql, input.comment), changed } };
    },
  );
  if (!outcome.ok) return outcome;
  const { comment: thread, changed } = outcome.value;
  if (changed !== undefined) await wake(context, changed);
  return { ok: true, value: thread };
}

/**
 * What the actor's receipt under `requestKey` decides: undefined when the key is new, the comment
 * as it now stands when the receipt holds this same request, and a refusal for any other request,
 * of either operation.
 */
function repeated(
  sql: SqlStorage,
  caller: ActorCaller,
  requestKey: string,
  request: ReceiptRequest,
): Result<StoredComment, CommentRefused> | undefined {
  const receipt = selectReceipt(sql, caller.actor, requestKey);
  if (receipt === undefined) return undefined;
  if (receipt["request"] !== canonicalJson(request))
    return refused(
      "requestKey: you already used this key for a different request. Send a new requestKey for a new request, or the same request to retry it.",
    );
  return { ok: true, value: read(sql, String(receipt["comment"])) };
}

function read(sql: SqlStorage, id: string): StoredComment {
  const row = selectComment(sql, id);
  if (row === undefined) throw new Error(`comment ${id} is named but not stored`);
  return toStoredComment(row);
}

function refused(message: string): { ok: false; error: CommentRefused } {
  return { ok: false, error: { error: "invalid-request", message } };
}

/**
 * Tells the stream holder a comment changed, once the change has committed. A notice is a wake-up,
 * not a cursor: a subscriber's catch-up finds whatever a lost notice would have said,
 * so a failed delivery never turns a stored change into a refusal.
 */
async function wake(context: ObjectContext, changed: number): Promise<void> {
  try {
    await context.notify({ type: "comment", changed });
  } catch (error) {
    console.error(`comment notice ${changed} was not delivered`, error);
  }
}
