import {
  cancelInvitation,
  claimInvitation,
  invitationPending,
  offerInvitation,
  pendingInvitations,
  recipientInvitation,
} from "./operations/invitations";
import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import {
  ActorId,
  CommentRequest,
  ConnectionId,
  ListEventsQuery,
  PropertyDefinition,
  ResolutionRequest,
  Revision,
  TokenId,
  type FactCredential,
} from "@bricole/protocol";
import { hasPendingDelivery } from "./deliver";
import { setProperty } from "./operations/properties";
import { recordListingDelivery } from "./storage/catalog-update-write";
import type { ObjectContext } from "./context";
import { listEvents } from "./operations/event-log";
import { comment, resolveComment } from "./operations/comments";
import { deleteArtifact } from "./operations/deletion";
import { grant, removeGrant, retryRemovals } from "./operations/grants";
import { encodeAttribution, recordFact, recordToolCall } from "./operations/stored-events";
import type { ActorCaller } from "./rpc";
import { migrations } from "./storage/migrate";

const week = 7 * 24 * 60 * 60 * 1000;

// The event log's rules run on SQLite, the engine a Durable Object runs, against the artifact's own
// migrations. The context passes Bun's SQLite through the storage calls these operations make and
// answers the directory as acknowledging. Publish, the website and tool calls, whose modules load
// the runtime, and what the Worker answers over HTTP and MCP, are checked on the local Worker.

const at = "2026-11-23T12:00:00.000Z";
const digest = `sha256:${"0a".repeat(32)}`;
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const owner = actor("a");
const contributor = actor("b");
const viewer = actor("c");
const newcomer = actor("e");
const tokenId = TokenId.parse(`tok_${"t".repeat(26)}`);
const token: FactCredential = { kind: "token", id: tokenId };

let db: Database;
let context: ObjectContext;

/** Bun's SQLite behind the slice of SqlStorage the operations call. */
function sqlOf(database: Database) {
  return {
    exec(query: string, ...bindings: (string | number | null)[]) {
      const rows = database.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      const { n } = database.query("SELECT changes() AS n").get() as { n: number };
      let next = 0;
      return {
        rowsWritten: /^\s*(INSERT|UPDATE|DELETE)/i.test(query) ? n : 0,
        toArray: () => rows,
        [Symbol.iterator]: () => rows[Symbol.iterator](),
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
}

/** The artifact as an existing object holds it, with or without the migrations after `upTo`. */
function seeded(upTo = migrations.length): Database {
  const database = new Database(":memory:");
  database.run("PRAGMA foreign_keys = ON");
  for (const statements of migrations.slice(0, upTo)) database.run(statements);
  database.run(
    "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (1, 'Week of Nov 23', ?, '{\"entry\":\"index.html\"}', ?, ?)",
    [owner, digest, at],
  );
  database.run(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (1, ?, 1, ?, ?, ?)",
    [`art_${"x".repeat(26)}`, owner, digest, at],
  );
  let seq = 0;
  for (const [who, role] of [
    [owner, "owner"],
    [contributor, "contributor"],
    [viewer, "viewer"],
  ] as const) {
    database.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)", [
      who,
      role,
      owner,
      at,
    ]);
    database.run(
      "INSERT INTO catalog_updates (seq, actor, role, since, changed_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?)",
      [++seq, who, role, at, owner, at],
    );
  }
  return database;
}

beforeEach(() => {
  db = seeded();
  context = {
    state: { getWebSockets: () => [] },
    storage: { sql: sqlOf(db), transactionSync: <T>(run: () => T): T => db.transaction(run)() },
    directory: {
      actor: async (id: ActorId) => ({ id, label: "Fictional", canCreate: false }),
      removeMembership: async () => undefined,
      hideDeletedArtifact: async () => undefined,
    },
    notify: async () => undefined,
    wake: async () => undefined,
  } as unknown as ObjectContext;
});

const as = (who: ActorId): ActorCaller => ({
  actor: who,
  credential: { kind: "service-token" },
  attested: token,
});

const facts = () =>
  db.query("SELECT seq, type, actor, credential, refs FROM events ORDER BY seq").all() as {
    seq: number;
    type: string;
    actor: string;
    credential: string;
    refs: string;
  }[];

let keys = 0;
const key = () => `key-${String(++keys).padStart(16, "0")}`;

async function post(requestKey = key()) {
  const result = await comment(context, as(contributor), {
    request: CommentRequest.parse({ revision: 1, target: {}, body: "Pack lunch.", requestKey }),
  });
  if (!result.ok) throw new Error(`post refused: ${JSON.stringify(result.error)}`);
  return result.value;
}

async function events(who: ActorId, query: Record<string, unknown> = {}) {
  const result = await listEvents(context, as(who), { query: ListEventsQuery.parse(query) });
  if (!result.ok) throw new Error(`list refused: ${JSON.stringify(result.error)}`);
  return result.value;
}

test("a post, a resolve and a reopen each write one fact; a retry and a no-op write none", async () => {
  const requestKey = key();
  const posted = await post(requestKey);
  await post(requestKey);
  expect(facts().map((fact) => fact.type)).toEqual(["comment.posted"]);
  const resolve = (resolved: boolean, expected: number) =>
    resolveComment(context, as(contributor), {
      comment: posted.id,
      request: ResolutionRequest.parse({ resolved, expected, requestKey: key() }),
    });
  const resolved = await resolve(true, 0);
  if (!resolved.ok) throw new Error("resolve refused");
  // Stale: refused, nothing written.
  expect((await resolve(false, 0)).ok).toBe(false);
  const version = resolved.value.resolution?.version ?? 0;
  // Already resolved: succeeds without a change.
  expect((await resolve(true, version)).ok).toBe(true);
  expect((await resolve(false, version)).ok).toBe(true);
  const written = facts();
  expect(written.map((fact) => fact.type)).toEqual([
    "comment.posted",
    "comment.resolved",
    "comment.reopened",
  ]);
  expect(written.map((fact) => fact.seq)).toEqual([1, 2, 3]);
  expect(JSON.parse(written[0]?.refs ?? "")).toEqual({ comment: posted.id, revision: 1 });
  expect(written[0]?.actor).toBe(contributor);
  expect(JSON.parse(written[0]?.credential ?? "")).toEqual({ kind: "token", id: tokenId });
});

test("facts carry IDs, never the comment's body", async () => {
  await post();
  const row = JSON.stringify(facts());
  expect(row).not.toContain("Pack lunch.");
});

test("a grant writes one fact, the same role again none; a removal writes one when the grant goes", async () => {
  expect((await grant(context, as(owner), { target: newcomer, role: "viewer" })).ok).toBe(true);
  expect((await grant(context, as(owner), { target: newcomer, role: "viewer" })).ok).toBe(true);
  // Refused by the gate: a contributor cannot share.
  expect((await grant(context, as(contributor), { target: newcomer, role: "editor" })).ok).toBe(
    false,
  );
  expect((await removeGrant(context, as(owner), { target: newcomer })).ok).toBe(true);
  expect(facts().map((fact) => [fact.type, JSON.parse(fact.refs)])).toEqual([
    ["grant.set", { target: newcomer, role: "viewer" }],
    ["grant.removed", { target: newcomer }],
  ]);
});

/** A removal of `who` reserved as a request does, left for the alarm as after a crash. */
function reserved(who: ActorId, by: string | null) {
  db.run(
    "INSERT INTO catalog_updates (seq, actor, role, since, changed_by, recorded_at) VALUES (9, ?, NULL, ?, ?, ?)",
    [who, at, owner, at],
  );
  db.run("UPDATE grants SET removal_seq = 9, removal_by = ? WHERE actor = ?", [by, who]);
}

test("a removal the alarm completes writes one fact, attributed to whoever reserved it", async () => {
  reserved(viewer, encodeAttribution({ actor: owner, credential: token }));
  await retryRemovals(context);
  expect(db.query("SELECT count(*) AS n FROM grants WHERE actor = ?").get(viewer)).toEqual({
    n: 0,
  });
  expect(facts().map((fact) => [fact.type, fact.actor, JSON.parse(fact.credential)])).toEqual([
    ["grant.removed", owner, { kind: "token", id: tokenId }],
  ]);
});

test("a removal reserved before the event log records its fact, by the tombstone's actor, credential unknown", async () => {
  reserved(viewer, null);
  await retryRemovals(context);
  expect(db.query("SELECT count(*) AS n FROM grants WHERE actor = ?").get(viewer)).toEqual({
    n: 0,
  });
  expect(facts().map((fact) => [fact.type, fact.actor, JSON.parse(fact.credential)])).toEqual([
    ["grant.removed", owner, { kind: "unknown" }],
  ]);
});

test("a removal the directory does not acknowledge writes no fact", async () => {
  (context.directory as unknown as { removeMembership: () => Promise<never> }).removeMembership =
    async () => {
      throw new Error("the directory is away");
    };
  const removed = await removeGrant(context, as(owner), { target: viewer });
  expect(removed.ok).toBe(false);
  expect(facts()).toEqual([]);
});

test("deletion writes one fact, which the log keeps", async () => {
  expect(await deleteArtifact(context, owner)).toBe("deleted");
  expect(await deleteArtifact(context, owner)).toBe("deleted");
  expect(facts().map((fact) => [fact.type, JSON.parse(fact.credential)])).toEqual([
    ["artifact.deleted", { kind: "session" }],
  ]);
});

test("a transaction that fails after recording its fact leaves none", () => {
  expect(() =>
    context.storage.transactionSync(() => {
      recordFact(
        context.storage.sql,
        { actor: owner, credential: token },
        {
          type: "revision.published",
          refs: { revision: Revision.parse(2) },
        },
      );
      throw new Error("the head moved inside the transaction");
    }),
  ).toThrow();
  expect(facts()).toEqual([]);
});

test("a viewer's page leaves out comment and tool facts, and its cursor still passes them", async () => {
  await post();
  recordFact(
    context.storage.sql,
    { actor: owner, credential: token },
    {
      type: "tool.called",
      refs: { tool: "add_item", revision: Revision.parse(1) },
    },
  );
  await grant(context, as(owner), { target: newcomer, role: "viewer" });
  const firstTwo = await events(viewer, { limit: 2 });
  expect(firstTwo).toEqual({ events: [], next: 2 });
  const rest = await events(viewer, { after: firstTwo.next });
  expect(rest.events.map((fact) => fact.type)).toEqual(["grant.set"]);
  expect(rest.next).toBe(3);
  expect(await events(viewer, { after: rest.next })).toEqual({ events: [], next: 3 });
  const all = await events(owner);
  expect(all.events.map((fact) => fact.type)).toEqual([
    "comment.posted",
    "tool.called",
    "grant.set",
  ]);
  // A contributor reads comments but may not publish, so it sees no tool fact.
  expect((await events(contributor)).events.map((fact) => fact.type)).toEqual([
    "comment.posted",
    "grant.set",
  ]);
  // No grant: refused, as every artifact read is.
  expect(
    (
      await listEvents(context, as(actor("z")), {
        query: ListEventsQuery.parse({}),
      })
    ).ok,
  ).toBe(false);
});

test("a reader without artifact.publish sees each credential's kind, never its ID or the connection", async () => {
  const editor = actor("d");
  db.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, 'editor', ?, ?)", [
    editor,
    owner,
    at,
  ]);
  const connection = ConnectionId.parse(`con_${"k".repeat(26)}`);
  const published = Revision.parse(1);
  recordFact(
    context.storage.sql,
    { actor: owner, via: connection, credential: { kind: "connection", id: connection } },
    { type: "website.released", refs: { revision: published } },
  );
  recordFact(
    context.storage.sql,
    { actor: owner, credential: { kind: "publish-credential", source: token } },
    { type: "revision.published", refs: { revision: published } },
  );
  recordFact(
    context.storage.sql,
    { actor: owner, credential: token },
    { type: "website.offline", refs: {} },
  );
  const seen = (page: Awaited<ReturnType<typeof events>>) =>
    page.events.map(({ via, credential }) => ({ via, credential }));
  expect(seen(await events(viewer))).toEqual([
    { via: undefined, credential: { kind: "connection" } },
    { via: undefined, credential: { kind: "publish-credential" } },
    { via: undefined, credential: { kind: "token" } },
  ]);
  expect((await events(viewer)).events.some((fact) => "via" in fact)).toBe(false);
  // A contributor may not publish either.
  expect(seen(await events(contributor))).toEqual(seen(await events(viewer)));
  for (const reader of [editor, owner])
    expect(seen(await events(reader))).toEqual([
      { via: connection, credential: { kind: "connection", id: connection } },
      { via: undefined, credential: { kind: "publish-credential", source: token } },
      { via: undefined, credential: token },
    ]);
  // The log itself keeps every ID.
  expect(facts().map((row) => JSON.parse(row.credential))).toEqual([
    { kind: "connection", id: connection },
    { kind: "publish-credential", source: token },
    token,
  ]);
});

/** A fact row as the events table holds it, numbered `seq`. */
const eventRow = (seq: number) => [
  seq,
  at,
  "artifact.deleted",
  owner,
  null,
  '{"kind":"session"}',
  "{}",
];

test("the log refuses an update, a delete, a replacement and a number out of order", async () => {
  await post();
  expect(() => db.run("UPDATE events SET actor = ?", [owner])).toThrow();
  expect(() => db.run("DELETE FROM events")).toThrow();
  const insert =
    "INSERT INTO events (seq, at, type, actor, via, credential, refs) VALUES (?, ?, ?, ?, ?, ?, ?)";
  expect(() => db.run(insert.replace("INSERT", "INSERT OR REPLACE"), eventRow(1))).toThrow();
  expect(() => db.run(insert, eventRow(3))).toThrow();
  expect(facts().map((fact) => [fact.seq, fact.type])).toEqual([[1, "comment.posted"]]);
  db.run(insert, eventRow(2));
  expect(facts()).toHaveLength(2);
});

test("a write-tool call records its call before app code and its outcome after, a throw included", async () => {
  const by = { actor: owner, credential: token };
  const revision = Revision.parse(1);
  expect(
    await recordToolCall(context.storage, by, "add_item", revision, async () => {
      expect(facts().map((fact) => fact.type)).toEqual(["tool.called"]);
      return ["answer", "tool-error"] as const;
    }),
  ).toBe("answer");
  await expect(
    recordToolCall(context.storage, by, "add_item", revision, async () => {
      throw new Error("the facet's RPC failed");
    }),
  ).rejects.toThrow("the facet's RPC failed");
  expect(facts().map((fact) => [fact.seq, fact.type, JSON.parse(fact.refs)])).toEqual([
    [1, "tool.called", { tool: "add_item", revision: 1 }],
    [2, "tool.finished", { call: 1, tool: "add_item", outcome: "tool-error" }],
    [3, "tool.called", { tool: "add_item", revision: 1 }],
    [4, "tool.finished", { call: 3, tool: "add_item", outcome: "unavailable" }],
  ]);
  // Both need artifact.publish to see.
  expect((await events(contributor)).events).toEqual([]);
  expect((await events(owner)).events).toHaveLength(4);
});

test("the event log's migration applies over an artifact that has history", () => {
  const before = seeded(migrations.length - 1);
  before.run("UPDATE grants SET removal_seq = 3 WHERE actor = ?", [viewer]);
  for (const statements of migrations.slice(-1)) before.run(statements);
  expect(before.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 0 });
  expect(
    before.query("SELECT actor, removal_seq, removal_by FROM grants WHERE actor = ?").get(viewer),
  ).toEqual({
    actor: viewer,
    removal_seq: 3,
    removal_by: null,
  });
  expect(before.query("SELECT count(*) AS n FROM revisions").get()).toEqual({ n: 1 });
});

test("a property-only change becomes pending until its delivery is acknowledged", () => {
  recordListingDelivery(context.storage.sql, 3, Revision.parse(1));
  expect(hasPendingDelivery(context.storage)).toBe(false);
  const definition = PropertyDefinition.parse({ key: "tags", name: "Tags", cardinality: "many" });
  expect(setProperty(context.storage, as(owner), definition, { add: ["Private"] }).ok).toBe(true);
  expect(hasPendingDelivery(context.storage)).toBe(true);
  recordListingDelivery(context.storage.sql, 3, Revision.parse(1), 1);
  expect(hasPendingDelivery(context.storage)).toBe(false);
});

test("property.set facts never record open values, including removals", () => {
  const definition = PropertyDefinition.parse({ key: "tags", name: "Tags", cardinality: "many" });
  expect(setProperty(context.storage, as(owner), definition, { add: ["Private"] }).ok).toBe(true);
  expect(setProperty(context.storage, as(owner), definition, { remove: ["Private"] }).ok).toBe(
    true,
  );
  expect(facts().map(({ type, refs }) => ({ type, refs: JSON.parse(refs) }))).toEqual([
    { type: "property.set", refs: { key: "tags" } },
    { type: "property.set", refs: { key: "tags" } },
  ]);
});

test("a verified recipient consumes only the current offer and withdrawal stays effective on replay", async () => {
  const email = "recipient@example.test";
  const { storage } = context;
  expect(offerInvitation(storage, contributor, email, "contributor", week)).toBe("missing");
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("send");
  const first = recipientInvitation(storage.sql, email)!;
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("recent");
  expect(await claimInvitation(context, newcomer, "wrong@example.test", first.id)).toBe(false);
  expect(cancelInvitation(storage, owner, first.id)).toBe("cancelled");
  expect(cancelInvitation(storage, owner, first.id)).toBe("gone");
  expect(offerInvitation(storage, owner, email, "viewer", week, first.id)).toBe("gone");
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("send");
  const offered = recipientInvitation(storage.sql, email)!;
  expect(offerInvitation(storage, owner, email, "viewer", week, first.id)).toBe("gone");
  expect(await claimInvitation(context, newcomer, email, first.id)).toBe(false);
  expect(await claimInvitation(context, newcomer, email, offered.id)).toBe(true);
  expect(db.query("SELECT role FROM grants WHERE actor = ?").get(newcomer)).toEqual({
    role: "viewer",
  });
  expect((await removeGrant(context, as(owner), { target: newcomer })).ok).toBe(true);
  expect(await claimInvitation(context, newcomer, email, offered.id)).toBe(false);
  expect(db.query("SELECT role FROM grants WHERE actor = ?").get(newcomer)).toBeNull();
});

test("sign-in learns only whether an invitation awaits an address, until it ends", async () => {
  const email = "pending@example.test";
  const { storage } = context;
  expect(invitationPending(storage.sql, email)).toBe(false);
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("send");
  expect(invitationPending(storage.sql, email)).toBe(true);
  expect(invitationPending(storage.sql, "other@example.test")).toBe(false);
  const offered = recipientInvitation(storage.sql, email)!;
  expect(cancelInvitation(storage, owner, offered.id)).toBe("cancelled");
  expect(invitationPending(storage.sql, email)).toBe(false);
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("send");
  db.run("UPDATE invitations SET expires = 0");
  expect(invitationPending(storage.sql, email)).toBe(false);
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("send");
  expect(
    await claimInvitation(context, newcomer, email, recipientInvitation(storage.sql, email)!.id),
  ).toBe(true);
  expect(invitationPending(storage.sql, email)).toBe(false);
});

test("an invitation's end is stamped when it is offered: a resend and a lowered lifetime keep it", () => {
  const email = "stamped@example.test";
  const { storage } = context;
  const before = Date.now();
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("send");
  const offered = recipientInvitation(storage.sql, email)!;
  expect(offered.expires).toBeGreaterThanOrEqual(before + week);
  // A resend under a shorter lifetime, past the minute between sends, moves only sent_at.
  db.run("UPDATE invitations SET sent_at = 0");
  expect(offerInvitation(storage, owner, email, "viewer", 60_000)).toBe("send");
  expect(recipientInvitation(storage.sql, email)!.expires).toBe(offered.expires);
  expect(cancelInvitation(storage, owner, offered.id)).toBe("cancelled");
  // A new offer takes the lifetime it is offered under.
  const now = Date.now();
  expect(offerInvitation(storage, owner, email, "viewer", 60_000)).toBe("send");
  const shorter = recipientInvitation(storage.sql, email)!.expires;
  expect(shorter).toBeGreaterThanOrEqual(now + 60_000);
  expect(shorter).toBeLessThan(now + week);
});

test("expired and former-owner offers grant nothing, existing stronger access survives claim", async () => {
  const email = "review@example.test";
  const { storage } = context;
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("send");
  const expired = recipientInvitation(storage.sql, email)!;
  db.run("UPDATE invitations SET expires = 0");
  expect(await claimInvitation(context, newcomer, email, expired.id)).toBe(false);
  expect(offerInvitation(storage, owner, email, "viewer", week)).toBe("send");
  const offered = recipientInvitation(storage.sql, email)!;
  expect(offerInvitation(storage, owner, email, "viewer", week, expired.id)).toBe("gone");
  expect(await claimInvitation(context, contributor, email, offered.id)).toBe(true);
  expect(db.query("SELECT role FROM grants WHERE actor = ?").get(contributor)).toEqual({
    role: "contributor",
  });
  expect(offerInvitation(storage, owner, email, "contributor", week)).toBe("send");
  expect((await grant(context, as(owner), { target: viewer, role: "owner" })).ok).toBe(true);
  expect((await grant(context, as(viewer), { target: owner, role: "editor" })).ok).toBe(true);
  expect((await grant(context, as(viewer), { target: owner, role: "owner" })).ok).toBe(true);
  expect(pendingInvitations(storage.sql, owner)).toEqual([]);
});
