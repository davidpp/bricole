import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import {
  ActorId,
  TokenId,
  CommentRequest,
  ListCommentsQuery,
  ResolutionRequest,
  type CommentId,
  type PlatformEvent,
} from "@bricole/protocol";
import type { ObjectContext } from "./context";
import type { ActorCaller } from "./rpc";
import { migrations } from "./storage/migrate";
import { comment, listComments, resolveComment } from "./operations/comments";
import type { StoredComment } from "./operations/stored-comments";

// The comment rules run on SQLite, the engine a Durable Object runs, against the artifact's
// migrations themselves. The context passes Bun's SQLite through the two storage calls these operations make;
// what the Worker answers over HTTP and MCP is checked on the local Worker.

const at = "2026-11-23T12:00:00.000Z";
const digest = `sha256:${"0a".repeat(32)}`;
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const owner = actor("a");
const contributor = actor("b");
const viewer = actor("c");
const stranger = actor("d");

let db: Database;
let notices: PlatformEvent[];
let context: ObjectContext;

beforeEach(() => {
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  for (const statements of migrations) db.run(statements);
  db.run(
    "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (1, 'Week of Nov 23', ?, '{}', ?, ?)",
    [owner, digest, at],
  );
  db.run(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (1, 'art_x', 1, ?, ?, ?)",
    [owner, digest, at],
  );
  for (const [who, role] of [
    [owner, "owner"],
    [contributor, "contributor"],
    [viewer, "viewer"],
  ] as const)
    db.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)", [
      who,
      role,
      owner,
      at,
    ]);
  notices = [];
  const sql = {
    exec(query: string, ...bindings: (string | number | null)[]) {
      const rows = db.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      let next = 0;
      return {
        toArray: () => rows,
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
        one: () => {
          if (rows.length !== 1) throw new Error(`expected one row, got ${rows.length}`);
          return rows[0];
        },
      };
    },
  };
  context = {
    storage: { sql, transactionSync: <T>(run: () => T): T => db.transaction(run)() },
    notify: async (event: PlatformEvent) => void notices.push(event),
  } as unknown as ObjectContext;
});

const as = (who: ActorId): ActorCaller => ({
  actor: who,
  credential: { kind: "service-token" },
  attested: { kind: "token", id: TokenId.parse(`tok_${"t".repeat(26)}`) },
});

let keys = 0;
const key = () => `key-${String(++keys).padStart(16, "0")}`;

async function post(who: ActorId, request: Record<string, unknown>, requestKey = key()) {
  return comment(context, as(who), {
    request: CommentRequest.parse({ revision: 1, body: "Pack lunch.", requestKey, ...request }),
  });
}

async function posted(who: ActorId, request: Record<string, unknown>): Promise<StoredComment> {
  const result = await post(who, request);
  if (!result.ok) throw new Error(`post refused: ${JSON.stringify(result.error)}`);
  return result.value;
}

async function resolve(who: ActorId, id: CommentId, body: Record<string, unknown>) {
  return resolveComment(context, as(who), {
    comment: id,
    request: ResolutionRequest.parse({ requestKey: key(), ...body }),
  });
}

async function feed(who: ActorId, query: Record<string, unknown> = {}) {
  const result = await listComments(context, as(who), { query: ListCommentsQuery.parse(query) });
  if (!result.ok) throw new Error(`list refused: ${JSON.stringify(result.error)}`);
  return result.value;
}

const counter = () => db.query("SELECT last FROM comment_counter").get() as { last: number } | null;
const receipts = () =>
  (db.query("SELECT COUNT(*) AS n FROM comment_receipts").get() as { n: number }).n;

test("a post stores the target as sent and a retry under its key answers the same comment", async () => {
  const target = {
    path: "/week/2026-11-23",
    part: { entity: "event-swim-2026-11-24" },
    text: { exact: "3:30 pm", prefix: "Swim lesson · ", suffix: "" },
    label: "Swim lesson, Tue Nov 24",
  };
  const first = await post(contributor, { target }, "swim-lesson-0000001");
  const again = await post(contributor, { target }, "swim-lesson-0000001");
  expect(first.ok && again.ok).toBe(true);
  if (!first.ok || !again.ok) return;
  expect(again.value).toEqual(first.value);
  expect(first.value).toMatchObject({
    seq: 1,
    changed: 1,
    author: { id: contributor, role: "contributor" },
    target,
    resolution: { state: "open", version: 0 },
  });
  expect(counter()?.last).toBe(1);
  expect(notices).toEqual([{ type: "comment", changed: 1 }]);
});

test("the same key with a different request is refused, and stores nothing", async () => {
  const used = "lunch-note-00000001";
  expect((await post(contributor, { target: {} }, used)).ok).toBe(true);
  const reused = await post(contributor, { target: {}, body: "Something else." }, used);
  expect(reused).toMatchObject({ ok: false, error: { error: "invalid-request" } });
  // Another actor's keys are their own.
  expect((await post(owner, { target: {} }, used)).ok).toBe(true);
  expect(counter()?.last).toBe(2);
});

test("a post names a revision this artifact has and a thread's first comment", async () => {
  expect(await post(contributor, { revision: 2, target: {} })).toMatchObject({
    ok: false,
    error: { error: "invalid-request" },
  });
  const thread = await posted(contributor, { target: {} });
  const reply = await posted(owner, { inReplyTo: thread.id });
  expect(reply).toMatchObject({ inReplyTo: thread.id, seq: 2, changed: 2 });
  expect(reply.target).toBeUndefined();
  expect(reply.resolution).toBeUndefined();
  expect(await post(contributor, { inReplyTo: reply.id })).toMatchObject({
    ok: false,
    error: { error: "invalid-request" },
  });
  expect(await post(contributor, { inReplyTo: `cmt_${"z".repeat(26)}` })).toMatchObject({
    ok: false,
    error: { error: "invalid-request" },
  });
});

test("a Viewer is refused the feed and the post, and no grant reads as not-found", async () => {
  await posted(contributor, { target: {} });
  expect(await listComments(context, as(viewer), { query: ListCommentsQuery.parse({}) })).toEqual({
    ok: false,
    error: { error: "forbidden", role: "viewer" },
  });
  expect(await post(viewer, { target: {} })).toEqual({
    ok: false,
    error: { error: "forbidden", role: "viewer" },
  });
  expect(await listComments(context, as(stranger), { query: ListCommentsQuery.parse({}) })).toEqual(
    { ok: false, error: { error: "not-found" } },
  );
});

test("resolve takes the version it saw; a stale one answers the current state and keeps no receipt", async () => {
  const thread = await posted(contributor, { target: {} });
  const resolved = await resolve(owner, thread.id, { resolved: true, expected: 0 });
  expect(resolved).toMatchObject({
    ok: true,
    value: { id: thread.id, changed: 2, resolution: { state: "resolved", version: 2, by: owner } },
  });
  const before = receipts();
  const staleKey = key();
  const stale = await resolveComment(context, as(contributor), {
    comment: thread.id,
    request: { resolved: false, expected: 0, requestKey: staleKey },
  });
  expect(stale).toMatchObject({
    ok: false,
    error: { error: "stale-resolution", resolution: { state: "resolved", version: 2, by: owner } },
  });
  expect(receipts()).toBe(before);
  // The refusal kept nothing, so the same key with the version now read is decided afresh.
  const reopened = await resolveComment(context, as(contributor), {
    comment: thread.id,
    request: { resolved: false, expected: 2, requestKey: staleKey },
  });
  expect(reopened).toMatchObject({
    ok: true,
    value: { resolution: { state: "open", version: 3 } },
  });
  expect(notices.map((notice) => notice.type === "comment" && notice.changed)).toEqual([1, 2, 3]);
});

test("a retried resolve whose answer was lost does not resolve again after someone reopened", async () => {
  const thread = await posted(contributor, { target: {} });
  const lostKey = key();
  const request = { resolved: true, expected: 0, requestKey: lostKey };
  await resolveComment(context, as(owner), { comment: thread.id, request });
  await resolve(contributor, thread.id, { resolved: false, expected: 2 });
  const retry = await resolveComment(context, as(owner), { comment: thread.id, request });
  expect(retry).toMatchObject({ ok: true, value: { resolution: { state: "open", version: 3 } } });
  expect(counter()?.last).toBe(3);
});

test("asking for the state a thread is in succeeds without a change, and keeps a receipt", async () => {
  const thread = await posted(contributor, { target: {} });
  const noopKey = key();
  const noop = await resolveComment(context, as(owner), {
    comment: thread.id,
    request: { resolved: false, expected: 0, requestKey: noopKey },
  });
  expect(noop).toMatchObject({ ok: true, value: { changed: 1, resolution: { version: 0 } } });
  expect(counter()?.last).toBe(1);
  expect(notices).toHaveLength(1);
  const reused = await resolveComment(context, as(owner), {
    comment: thread.id,
    request: { resolved: true, expected: 0, requestKey: noopKey },
  });
  expect(reused).toMatchObject({ ok: false, error: { error: "invalid-request" } });
});

test("a post's key cannot name a resolution, and a reply takes no resolution", async () => {
  const postKey = "the-post-key-0000001";
  const first = await post(contributor, { target: {} }, postKey);
  if (!first.ok) throw new Error("post refused");
  const thread = first.value;
  const reply = await posted(contributor, { inReplyTo: thread.id });
  expect(
    await resolveComment(context, as(contributor), {
      comment: thread.id,
      request: { resolved: true, expected: 0, requestKey: postKey },
    }),
  ).toMatchObject({ ok: false, error: { error: "invalid-request" } });
  expect(await resolve(contributor, reply.id, { resolved: true, expected: 0 })).toMatchObject({
    ok: false,
    error: { error: "invalid-request" },
  });
  expect(
    await resolve(contributor, `cmt_${"z".repeat(26)}` as CommentId, {
      resolved: true,
      expected: 0,
    }),
  ).toEqual({ ok: false, error: { error: "no-such-comment" } });
});

test("the feed at limit=1 across a resolution skips no reply, and a resolved thread comes back", async () => {
  const a = await posted(contributor, { target: {} }); // 1
  const r1 = await posted(owner, { inReplyTo: a.id }); // 2
  const b = await posted(owner, { target: { label: "Friday", part: { element: "friday" } } }); // 3
  await resolve(owner, a.id, { resolved: true, expected: 0 }); // 4: a moves to 4
  const r2 = await posted(contributor, { inReplyTo: a.id }); // 5
  const seen: [string, number][] = [];
  let after = 0;
  for (;;) {
    const page = await feed(contributor, { after, limit: 1 });
    if (page.comments.length === 0) {
      expect(page.next).toBe(after);
      break;
    }
    for (const each of page.comments) seen.push([each.id, each.changed]);
    after = page.next;
  }
  expect(seen).toEqual([
    [r1.id, 2],
    [b.id, 3],
    [a.id, 4],
    [r2.id, 5],
  ]);
  // A reopen brings the thread back after the cursor, at its new number.
  await resolve(contributor, a.id, { resolved: false, expected: 4 }); // 6
  expect(
    (await feed(contributor, { after })).comments.map((each) => [each.id, each.changed]),
  ).toEqual([[a.id, 6]]);
});

test("state filters each comment by its thread's current state", async () => {
  const a = await posted(contributor, { target: {} });
  const reply = await posted(owner, { inReplyTo: a.id });
  const b = await posted(owner, { target: {} });
  await resolve(owner, a.id, { resolved: true, expected: 0 });
  const ids = async (state: string) =>
    (await feed(contributor, { state })).comments.map((each) => each.id);
  expect(await ids("resolved")).toEqual([reply.id, a.id]);
  expect(await ids("open")).toEqual([b.id]);
  expect(await ids("all")).toEqual([reply.id, b.id, a.id]);
});

test("a removed author's comments stay listed with no role", async () => {
  await posted(contributor, { target: {} });
  db.run("DELETE FROM grants WHERE actor = ?", [contributor]);
  const [only] = (await feed(owner)).comments;
  expect(only?.author).toEqual({ id: contributor, role: null });
});
