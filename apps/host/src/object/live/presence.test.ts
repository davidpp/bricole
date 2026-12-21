import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { ActorId, presenceLimits } from "@bricole/protocol";
import type { ObjectContext } from "../context";
import type { CredentialProof } from "../directory/rpc";
import type { ActorCaller } from "../rpc";
import { migrations } from "../storage/migrate";
import { accept, onMessage, publish } from "./index";
import { leave, listPresence, relay, waitingLimit } from "./presence";
import { upgradeRequest, type Subscriber } from "./subscriber";

// The relay's credential bound and the upgrade's second gate, on SQLite with the artifact's own
// migrations. The directory and the sockets are stand-ins: what they answer is the input here, and
// the relay over real sockets is checked on the local Worker.

const at = "2026-12-04T12:00:00.000Z";
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const ada = actor("a");
const bo = actor("b");

function sqlOf(database: Database) {
  return {
    exec(query: string, ...bindings: (string | number | null)[]) {
      const rows = database.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      let next = 0;
      return {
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

function seeded(): Database {
  const database = new Database(":memory:");
  database.run("PRAGMA foreign_keys = ON");
  for (const statements of migrations) database.run(statements);
  database.run(
    'INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (1, \'Plan\', ?, \'{"entry":"index.html","bindings":["live"]}\', ?, ?)',
    [ada, `sha256:${"0a".repeat(32)}`, at],
  );
  database.run(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (1, ?, 1, ?, ?, ?)",
    [`art_${"x".repeat(26)}`, ada, `sha256:${"0a".repeat(32)}`, at],
  );
  for (const [who, role] of [
    [ada, "owner"],
    [bo, "viewer"],
  ] as const)
    database.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)", [
      who,
      role,
      ada,
      at,
    ]);
  return database;
}

/** A hibernatable socket as the relay uses it: its attachment, what it was sent, how it closed. */
class Socket {
  attachment: unknown;
  sent: unknown[] = [];
  closed: number | undefined;
  refuseWrites = false;
  constructor(attachment: unknown) {
    this.attachment = structuredClone(attachment);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
  serializeAttachment(value: unknown) {
    if (this.refuseWrites) throw new Error("closed");
    this.attachment = structuredClone(value);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text).event);
  }
  get readyState() {
    return this.closed === undefined ? WebSocket.OPEN : WebSocket.CLOSED;
  }
  close(code: number) {
    this.closed ??= code;
  }
}

const subscriber = (who: ActorId, digest: string): Subscriber => ({
  actor: who,
  credential: { kind: "session" },
  proof: { kind: "token", digest },
});

let db: Database;
let sockets: Socket[];
/** The directory's answer to each liveProofs call; the default confirms every proof. */
let answer: (proofs: CredentialProof[]) => Promise<CredentialProof[]>;
let calls: number;
let context: ObjectContext;
let now: number;

function seat(who: ActorId, digest: string, checkedAt: number): Socket {
  const socket = new Socket({
    ...subscriber(who, digest),
    presence: { connection: `conn-${digest}`, label: who, checkedAt },
  });
  sockets.push(socket);
  return socket;
}

beforeEach(() => {
  db = seeded();
  sockets = [];
  calls = 0;
  now = Date.parse(at);
  setSystemTime(new Date(now));
  answer = async (proofs) =>
    proofs.map((proof) => ({ ...proof, actor: proof.digest.startsWith("ada") ? ada : bo }));
  context = {
    env: {},
    state: {
      getWebSockets: () => sockets.filter((socket) => socket.closed === undefined),
      acceptWebSocket: () => undefined,
    },
    storage: { sql: sqlOf(db) },
    directory: {
      liveProofs: async (_artifact: string, proofs: CredentialProof[]) => {
        calls += 1;
        return answer(proofs);
      },
      actor: async (id: ActorId) => ({ id, label: "Fictional", canCreate: false }),
    },
  } as unknown as ObjectContext;
});

afterEach(() => setSystemTime());

/** A directory answer held until it is released, then confirming every proof it was asked for. */
function heldAnswer(who: ActorId) {
  let asked: CredentialProof[] = [];
  let resolve: ((proofs: CredentialProof[]) => void) | undefined;
  return {
    answer: (proofs: CredentialProof[]) => {
      asked = proofs;
      return new Promise<CredentialProof[]>((settle) => {
        resolve = settle;
      });
    },
    release: () => resolve?.(asked.map((proof) => ({ ...proof, actor: who }))),
  };
}

const frame = (data: unknown) => JSON.stringify({ type: "presence", data });
const send = (from: Socket, data: unknown) =>
  relay(context, from as unknown as WebSocket, frame(data));
const checkedAt = (socket: Socket) =>
  (socket.attachment as { presence: { checkedAt: number } }).presence.checkedAt;

test("a delayed alarm cannot extend presence for a sender or recipient", async () => {
  const a = seat(ada, "ada-1", now);
  const b = seat(bo, "bo-1", now);
  a.attachment = { ...(a.attachment as object), expiresAt: new Date(now - 1).toISOString() };
  await send(a, { x: 1 });
  await send(b, { x: 2 });
  expect(a.sent).toEqual([]);
  expect(b.sent).toEqual([]);
});

test("fresh sockets relay without a directory call", async () => {
  const a = seat(ada, "ada-1", now);
  const b = seat(bo, "bo-1", now);
  await send(a, { x: 1 });
  expect(calls).toBe(0);
  expect(b.sent).toEqual([expect.objectContaining({ type: "presence", data: { x: 1 } })]);
});

test("an overdue sender is confirmed before its message goes out", async () => {
  const a = seat(ada, "ada-1", now - presenceLimits.recheckMs);
  const b = seat(bo, "bo-1", now);
  const held = heldAnswer(ada);
  answer = held.answer;
  const pending = send(a, { x: 1 });
  await Promise.resolve();
  expect(b.sent).toEqual([]);
  held.release();
  await pending;
  expect(calls).toBe(1);
  expect(b.sent).toHaveLength(1);
  expect(checkedAt(a)).toBe(now);
});

test("an overdue recipient gets nothing until it is confirmed, and a dead one ends with 4401", async () => {
  const a = seat(ada, "ada-1", now);
  const b = seat(bo, "bo-1", now - presenceLimits.recheckMs - 1);
  answer = async () => [];
  await send(a, { x: 1 });
  expect(calls).toBe(1);
  expect(b.sent).toEqual([]);
  expect(b.closed).toBe(4401);
  expect(a.closed).toBeUndefined();
});

test("a directory that fails moves no checkedAt, and the overdue socket stays silent", async () => {
  const stale = now - presenceLimits.recheckMs;
  const a = seat(ada, "ada-1", stale);
  const b = seat(bo, "bo-1", now);
  answer = async () => {
    throw new Error("unreachable");
  };
  const errors = console.error;
  console.error = () => {};
  try {
    await send(a, { x: 1 });
    await send(a, { x: 2 });
  } finally {
    console.error = errors;
  }
  expect(checkedAt(a)).toBe(stale);
  expect(b.sent).toEqual([]);
  expect(a.closed).toBeUndefined();
  // Each message asks again; the next answer lets the sender through.
  expect(calls).toBe(2);
  answer = async (proofs) => proofs.map((proof) => ({ ...proof, actor: ada }));
  await send(a, { x: 3 });
  expect(b.sent).toEqual([expect.objectContaining({ data: { x: 3 } })]);
});

test("messages that wait on one check share it and keep their order", async () => {
  const a = seat(ada, "ada-1", now - presenceLimits.recheckMs);
  const b = seat(bo, "bo-1", now);
  const held = heldAnswer(ada);
  answer = held.answer;
  const first = send(a, { n: 1 });
  const second = send(a, { n: 2 });
  held.release();
  await Promise.all([first, second]);
  expect(calls).toBe(1);
  expect(b.sent.map((event) => (event as { data: unknown }).data)).toEqual([{ n: 1 }, { n: 2 }]);
});

test("a later message from a sender waits behind one that waits on a check", async () => {
  const a = seat(ada, "ada-1", now);
  const b = seat(bo, "bo-1", now - presenceLimits.recheckMs);
  const c = seat(bo, "bo-2", now);
  const held = heldAnswer(bo);
  answer = held.answer;
  const first = send(a, { n: 1 });
  // The overdue recipient closes while its check runs, so the second message needs no check.
  b.close(1000);
  const second = send(a, { n: 2 });
  held.release();
  await Promise.all([first, second]);
  expect(c.sent.map((event) => (event as { data: unknown }).data)).toEqual([{ n: 1 }, { n: 2 }]);
});

test("a sender that closes while its message waits on a check sends nothing", async () => {
  const a = seat(ada, "ada-1", now - presenceLimits.recheckMs);
  const b = seat(bo, "bo-1", now);
  const held = heldAnswer(ada);
  answer = held.answer;
  const pending = send(a, { x: 1 });
  a.close(1000);
  await leave(context, a as unknown as WebSocket);
  held.release();
  await pending;
  expect(b.sent).toEqual([]);
});

test("with a stalled directory, at most waitingLimit messages wait and the oldest are dropped and counted", async () => {
  const a = seat(ada, "ada-1", now - presenceLimits.recheckMs);
  const b = seat(bo, "bo-1", now);
  const held = heldAnswer(ada);
  answer = held.answer;
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (line: string) => warnings.push(line);
  const extra = 5;
  try {
    const pending = Array.from({ length: 1 + waitingLimit + extra }, (_, n) => send(a, { n }));
    held.release();
    await Promise.all(pending);
    await leave(context, a as unknown as WebSocket);
  } finally {
    console.warn = warn;
  }
  expect(calls).toBe(1);
  // The first was being forwarded; of the rest, the newest waitingLimit kept their order.
  const kept = Array.from({ length: waitingLimit }, (_, n) => ({ n: 1 + extra + n }));
  expect(b.sent.map((event) => (event as { data: unknown }).data)).toEqual([{ n: 0 }, ...kept]);
  expect(warnings.at(0)).toContain("has dropped 1 message(s)");
  expect(warnings.at(-1)).toContain(`closed after dropping ${extra} message(s)`);
});

test("with a stalled directory, a message queued behind another settles its handler at once", async () => {
  const a = seat(ada, "ada-1", now - presenceLimits.recheckMs);
  const b = seat(bo, "bo-1", now);
  const held = heldAnswer(ada);
  answer = held.answer;
  let first = false;
  const owner = send(a, { n: 0 }).then(() => {
    first = true;
  });
  const queued = Array.from({ length: 3 * waitingLimit }, (_, n) => send(a, { n: n + 1 }));
  const stalled = Symbol("stalled");
  const settled = await Promise.race([
    Promise.all(queued),
    new Promise((resolve) => setTimeout(() => resolve(stalled), 50)),
  ]);
  // Every queued handler is done while the check is still held; only the queue's owner waits.
  expect(settled).not.toBe(stalled);
  expect(first).toBe(false);
  expect(b.sent).toEqual([]);
  held.release();
  await owner;
  const kept = Array.from({ length: waitingLimit }, (_, n) => ({ n: 2 * waitingLimit + 1 + n }));
  expect(b.sent.map((event) => (event as { data: unknown }).data)).toEqual([{ n: 0 }, ...kept]);
  const warn = console.warn;
  console.warn = () => {};
  try {
    await leave(context, a as unknown as WebSocket);
  } finally {
    console.warn = warn;
  }
});

test("a sender that closes with messages waiting relays none of them", async () => {
  const a = seat(ada, "ada-1", now - presenceLimits.recheckMs);
  const b = seat(bo, "bo-1", now);
  const held = heldAnswer(ada);
  answer = held.answer;
  const pending = [send(a, { n: 0 }), send(a, { n: 1 }), send(a, { n: 2 })];
  a.close(1000);
  await leave(context, a as unknown as WebSocket);
  held.release();
  await Promise.all(pending);
  expect(b.sent).toEqual([]);
});

test("a leave told while closing is forgotten after enough others, and only the latest are kept", async () => {
  const b = seat(bo, "bo-1", now);
  const closing = Array.from({ length: 65 }, (_, n) => seat(ada, `ada-told-${n}`, now));
  for (const socket of closing) await send(socket, { x: 1 });
  b.sent = [];
  for (const socket of closing) {
    socket.refuseWrites = true;
    await leave(context, socket as unknown as WebSocket);
  }
  expect(b.sent).toHaveLength(65);
  // The newest is still remembered, so its second close tells nothing.
  await leave(context, closing[64] as unknown as WebSocket);
  expect(b.sent).toHaveLength(65);
  // The oldest was forgotten past the bound.
  await leave(context, closing[0] as unknown as WebSocket);
  expect(b.sent).toHaveLength(66);
});

test("a leave reaches only recipients confirmed within the bound, once", async () => {
  const a = seat(ada, "ada-1", now);
  const b = seat(bo, "bo-1", now);
  await send(a, { x: 1 });
  now += presenceLimits.recheckMs;
  setSystemTime(new Date(now));
  answer = async () => [];
  a.refuseWrites = true;
  await leave(context, a as unknown as WebSocket);
  expect(b.closed).toBe(4401);
  expect(b.sent).toHaveLength(1);
  // The second of an error and a close: the marker could not be cleared, yet no second leave.
  answer = async (proofs) => proofs.map((proof) => ({ ...proof, actor: bo }));
  const c = seat(bo, "bo-2", now);
  await leave(context, a as unknown as WebSocket);
  expect(c.sent).toEqual([]);
});

test("an upgrade whose grant is removed during the directory lookup is refused", async () => {
  context = {
    ...context,
    directory: {
      actor: async (id: ActorId) => {
        db.run("DELETE FROM grants WHERE actor = ?", [bo]);
        return { id, label: "Bo Fictional", canCreate: false };
      },
    },
  } as unknown as ObjectContext;
  const response = await accept(
    context,
    upgradeRequest("http://localhost/a/art_x/events", subscriber(bo, "bo-1")),
  );
  expect(response.status).toBe(404);
});

const caller = (who: ActorId): ActorCaller => ({
  actor: who,
  credential: { kind: "session" },
  attested: { kind: "session" },
});

test("who is here lists each actor once whose open socket shared presence, by name", async () => {
  const quiet = seat(ada, "ada-idle", now);
  const b1 = seat(bo, "bo-1", now);
  const b2 = seat(bo, "bo-2", now);
  const a = seat(ada, "ada-1", now);
  expect(await listPresence(context, caller(ada))).toEqual({ ok: true, value: [] });
  await send(b2, { x: 1 });
  await send(a, { x: 1 });
  await send(b1, { x: 1 });
  expect(await listPresence(context, caller(ada))).toEqual({ ok: true, value: [ada, bo] });
  expect(quiet.sent).toHaveLength(3);
  await leave(context, b1 as unknown as WebSocket);
  b1.close(1000);
  b2.close(1000);
  expect(await listPresence(context, caller(bo))).toEqual({ ok: true, value: [ada] });
});

test("who is here confirms an idle viewer past recheckMs, keeps a healthy one and drops a revoked one", async () => {
  const a = seat(ada, "ada-1", now);
  const b = seat(bo, "bo-1", now);
  await send(a, { x: 1 });
  await send(b, { x: 1 });
  expect(calls).toBe(0);
  // Both idle past recheckMs, before any keep-alive: the read confirms them both in one call.
  setSystemTime(new Date(now + presenceLimits.recheckMs));
  expect(await listPresence(context, caller(ada))).toEqual({ ok: true, value: [ada, bo] });
  expect(calls).toBe(1);
  expect(checkedAt(b)).toBe(now + presenceLimits.recheckMs);
  // Bo's credential is then revoked: the next read past the bound drops him and ends his socket.
  setSystemTime(new Date(now + 2 * presenceLimits.recheckMs));
  answer = async (proofs) =>
    proofs
      .filter((proof) => proof.digest.startsWith("ada"))
      .map((proof) => ({ ...proof, actor: ada }));
  expect(await listPresence(context, caller(ada))).toEqual({ ok: true, value: [ada] });
  expect(b.closed).toBe(4401);
});

test("who is here refuses a caller whose grant went while the directory was asked", async () => {
  const b = seat(bo, "bo-1", now);
  await send(b, { x: 1 });
  setSystemTime(new Date(now + presenceLimits.recheckMs));
  answer = async (proofs) => {
    db.run("DELETE FROM grants WHERE actor = ?", [bo]);
    return proofs.map((proof) => ({ ...proof, actor: bo }));
  };
  expect(await listPresence(context, caller(bo))).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
});

test("who is here leaves out a candidate the directory does not answer for", async () => {
  const b = seat(bo, "bo-1", now);
  await send(b, { x: 1 });
  setSystemTime(new Date(now + presenceLimits.recheckMs));
  answer = async () => {
    throw new Error("the directory is away");
  };
  expect(await listPresence(context, caller(ada))).toEqual({ ok: true, value: [] });
  expect(b.closed).toBeUndefined();
});

test("who is here drops a socket that has sent nothing for expiryMs", async () => {
  const a = seat(ada, "ada-1", now);
  const b = seat(bo, "bo-1", now);
  await send(a, { x: 1 });
  await send(b, { x: 1 });
  // Ada keeps alive; Bo stays silent until expiryMs has passed since he last sent.
  setSystemTime(new Date(now + presenceLimits.expiryMs));
  await send(a, { x: 1 });
  expect(await listPresence(context, caller(ada))).toEqual({ ok: true, value: [ada] });
});

test("who is here is refused without a grant, without the read scope, and on a head without live", async () => {
  expect(await listPresence(context, caller(actor("c")))).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
  expect(
    await listPresence(context, {
      ...caller(bo),
      credential: { kind: "delegated", tokenScopes: [], connectionScopes: [] },
    }),
  ).toEqual({ ok: false, error: { error: "insufficient_scope", scopes: ["bricole:read"] } });
  db.run(
    "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (2, 'Plan', ?, '{\"entry\":\"index.html\"}', ?, ?)",
    [ada, `sha256:${"0b".repeat(32)}`, at],
  );
  db.run("UPDATE artifact SET head = 2");
  expect(await listPresence(context, caller(ada))).toEqual({
    ok: false,
    error: { error: "live-off" },
  });
});

test("managed suspension also stops existing sockets before presence or event delivery", async () => {
  const id = "a".repeat(24);
  const env = {
    MANAGED_DOMAIN: "hosts.example",
    MANAGED_HOST_ID: id,
    HOST_REGISTRY: {
      idFromName: () => "registry",
      get: () => ({ lookup: () => ({ id, status: "suspended" }) }),
    },
  } as unknown as Env;
  const managed = { ...context, env };
  for (const kind of ["message", "event"]) {
    const sender = seat(ada, "ada", now);
    const receiver = seat(bo, "bo", now);
    if (kind === "message")
      await onMessage(managed, sender as unknown as WebSocket, frame({ typing: true }));
    else await publish(managed, "changes", { value: "new" });
    expect(sender.closed).toBe(4403);
    expect(receiver.closed).toBe(4403);
    expect(receiver.sent).toHaveLength(0);
    expect(calls).toBe(0);
  }
});
