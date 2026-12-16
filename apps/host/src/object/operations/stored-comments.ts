import {
  ActorId,
  CommentId,
  CommentTarget,
  ConnectionId,
  Revision,
  Role,
  Comment,
} from "@bricole/protocol";

// The comment store's boundary: every stored row is parsed by a protocol schema here
// before an operation trusts it, and every request a receipt keeps is written in one canonical
// form. Stored targets are persisted data: their selector kinds are append-only, so CommentTarget
// must keep decoding every kind once stored. A row that fails to parse is corrupt storage and
// throws.

/** A resolution as the object knows it: actor and connection IDs, which the edge names. */
export type StoredResolution = {
  readonly state: "open" | "resolved";
  /** The seq of the thread's latest resolve or reopen, 0 before any; sent back as `expected`. */
  readonly version: number;
  readonly by?: ActorId;
  readonly byVia?: ConnectionId;
  readonly at?: string;
};

/** A comment as the object knows it. The edge adds each actor's label and kind from the directory. */
export type StoredComment = Omit<Comment, "author" | "via" | "resolution"> & {
  readonly author: { readonly id: ActorId; readonly role: Role | null };
  readonly via?: ConnectionId;
  readonly resolution?: StoredResolution;
};

const Seq = Comment.shape.seq;
const Text = Comment.shape.body;
const Time = Comment.shape.createdAt;

/** A row of storage/comment-read.ts's comments with their derived fields. */
export function toStoredComment(row: Record<string, SqlStorageValue>): StoredComment {
  const inReplyTo = row["in_reply_to"];
  const via = row["via"];
  const comment: StoredComment = {
    id: CommentId.parse(row["id"]),
    seq: Seq.parse(row["seq"]),
    changed: Seq.parse(row["changed"]),
    author: { id: ActorId.parse(row["author"]), role: Role.nullable().parse(row["author_role"]) },
    ...(via === null ? {} : { via: ConnectionId.parse(via) }),
    revision: Revision.parse(row["revision"]),
    body: Text.parse(row["body"]),
    createdAt: Time.parse(row["created_at"]),
  };
  if (inReplyTo !== null) return { ...comment, inReplyTo: CommentId.parse(inReplyTo) };
  return {
    ...comment,
    target: CommentTarget.parse(JSON.parse(Text.parse(row["target"]))),
    resolution: toResolution(row),
  };
}

function toResolution(row: Record<string, SqlStorageValue>): StoredResolution {
  const seq = row["resolution_seq"];
  if (seq === null) return { state: "open", version: 0 };
  const via = row["resolved_via"];
  const resolved = row["resolved"];
  if (resolved !== 0 && resolved !== 1) throw new Error(`resolution ${String(seq)} is not 0 or 1`);
  return {
    state: resolved === 1 ? "resolved" : "open",
    version: Seq.parse(seq),
    by: ActorId.parse(row["resolved_by"]),
    ...(via === null ? {} : { byVia: ConnectionId.parse(via) }),
    at: Time.parse(row["resolved_at"]),
  };
}

/** What a receipt keeps of each operation: its whole request but the key, as one canonical form. */
export type ReceiptRequest =
  | {
      readonly operation: "comment";
      readonly revision: number;
      readonly target?: CommentTarget;
      readonly inReplyTo?: CommentId;
      readonly body: string;
    }
  | {
      readonly operation: "resolveComment";
      readonly comment: CommentId;
      readonly resolved: boolean;
      readonly expected: number;
    };

/**
 * JSON with every object's keys sorted and absent fields left out, so one request always writes
 * the same string and a repeat compares equal as text.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sorted(value));
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  const entries = Object.entries(value)
    .filter(([, field]) => field !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([key, field]) => [key, sorted(field)]));
}
