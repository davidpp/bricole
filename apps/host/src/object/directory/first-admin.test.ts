import { Database, type SQLQueryBindings } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { ActorId } from "@bricole/protocol";
import { claimFirstAdmin, createActor, setHostRole, setupClosed } from "./actors";
import { directory } from "./migrations/0001-directory";
import { connections } from "./migrations/0002-connections";
import { consentDecisions } from "./migrations/0003-consent-decisions";
import { publishCredentials } from "./migrations/0004-publish-credentials";
import { actorDisabled } from "./migrations/0005-actor-disabled";
import { bricoleSessions } from "./migrations/0006-bricole-sessions";
import { publishCredentialSources } from "./migrations/0007-publish-credential-sources";
import { deletedArtifacts } from "./migrations/0008-deleted-artifacts";
import { hostRoles } from "./migrations/0009-host-roles";
import { artifactPreviews } from "./migrations/0010-artifact-previews";
import { sessionEmail } from "./migrations/0011-session-email";
import { properties } from "./migrations/0012-properties";
import { usage } from "./migrations/0013-usage";
import { listingGrants } from "./migrations/0014-listing-grants";
import { bootstrap } from "./migrations/0015-bootstrap";
import { agentExpiry } from "./migrations/0022-agent-expiry";
import type { Acting } from "./rpc";
import { actorForSession, startSession } from "./sessions";

// The first-admin claim is decided by these statements against the directory's
// rows, so they run on SQLite, the engine a Durable Object runs. The setup code, the form's checks
// and the page are checked on the local Worker.

let db: Database;
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const avery = actor("a");
const blake = actor("b");
const sessionOf = (who: ActorId) => `digest-${who}`;
const operator: Acting = { kind: "operator" };
const before0015 = [
  directory,
  connections,
  consentDecisions,
  publishCredentials,
  actorDisabled,
  bricoleSessions,
  publishCredentialSources,
  deletedArtifacts,
  hostRoles,
  artifactPreviews,
  sessionEmail,
  properties,
  usage,
  listingGrants,
];

function storage(): DurableObjectStorage {
  const sql = {
    exec(query: string, ...bindings: SQLQueryBindings[]) {
      if (bindings.includes(undefined as never)) throw new TypeError("undefined is not bindable");
      const rows = db.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      let next = 0;
      return {
        toArray: () => rows,
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
      };
    },
  };
  return {
    sql,
    transactionSync: <T>(body: () => T): T => db.transaction(body)(),
  } as unknown as DurableObjectStorage;
}

function person(who: ActorId, role: "member" | "admin" = "member", disabled = false): void {
  db.run(
    "INSERT INTO actors (id, label, host_role, created_at, disabled_at) VALUES (?, ?, ?, ?, ?)",
    [who, `${who}@example.com`, role, "2026-11-20T08:00:00.000Z", disabled ? "2026-11-21" : null],
  );
  db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
    sessionOf(who),
    who,
    "2026-11-29T08:00:00.000Z",
    "2099-01-01T00:00:00.000Z",
  ]);
}

const roleOf = (who: ActorId) =>
  (db.query("SELECT host_role FROM actors WHERE id = ?").get(who) as { host_role: string })
    .host_role;
const closedSetup = { ok: false, error: { error: "setup-closed" } } as const;
const marker = () => db.query("SELECT id, claimed_by FROM bootstrap").all();

beforeEach(() => {
  db = new Database(":memory:");
  for (const migration of before0015) db.run(migration);
  // Starting a session extends connections, so it needs their end column.
  db.run(agentExpiry);
});

test("0015 leaves a host without an admin open", () => {
  person(avery);
  db.run(bootstrap);
  expect(marker()).toEqual([]);
  expect(setupClosed(storage())).toBe(false);
});

test("0015 closes a host that already has an admin, a disabled one included", () => {
  person(avery, "admin", true);
  person(blake);
  db.run(bootstrap);
  expect(marker()).toEqual([{ id: 1, claimed_by: null }]);
  expect(setupClosed(storage())).toBe(true);
  expect(claimFirstAdmin(storage(), blake, sessionOf(blake))).toEqual(closedSetup);
  expect(roleOf(blake)).toBe("member");
});

test("the first claim makes the actor admin and spends the code; a second claim is refused", () => {
  db.run(bootstrap);
  person(avery);
  person(blake);
  const claimed = claimFirstAdmin(storage(), avery, sessionOf(avery));
  expect(claimed.ok && claimed.value.hostRole).toBe("admin");
  expect(marker()).toEqual([{ id: 1, claimed_by: avery }]);
  expect(claimFirstAdmin(storage(), blake, sessionOf(blake))).toEqual(closedSetup);
  expect(claimFirstAdmin(storage(), avery, sessionOf(avery))).toEqual(closedSetup);
  expect(roleOf(blake)).toBe("member");
});

test("a claim needs the live session of an enabled actor, checked in its transaction", () => {
  db.run(bootstrap);
  person(avery, "member", true);
  person(blake);
  const ended = { ok: false, error: { error: "credential-ended" } } as const;
  // Disabled since the edge read the session.
  expect(claimFirstAdmin(storage(), avery, sessionOf(avery))).toEqual(ended);
  // Another actor's session, then a session signed out.
  expect(claimFirstAdmin(storage(), blake, sessionOf(avery))).toEqual(ended);
  db.run("DELETE FROM sessions WHERE digest = ?", [sessionOf(blake)]);
  expect(claimFirstAdmin(storage(), blake, sessionOf(blake))).toEqual(ended);
  expect(marker()).toEqual([]);
  expect([roleOf(avery), roleOf(blake)]).toEqual(["member", "member"]);
});

test("the code stays spent after every admin is demoted", () => {
  db.run(bootstrap);
  person(avery);
  person(blake);
  expect(claimFirstAdmin(storage(), avery, sessionOf(avery)).ok).toBe(true);
  expect(setHostRole(storage(), avery, "member", operator).ok).toBe(true);
  expect(db.query("SELECT count(*) AS n FROM actors WHERE host_role = 'admin'").get()).toEqual({
    n: 0,
  });
  expect(setupClosed(storage())).toBe(true);
  expect(claimFirstAdmin(storage(), blake, sessionOf(blake)).ok).toBe(false);
});

test("naming an admin any other way closes setup too", () => {
  db.run(bootstrap);
  person(avery);
  expect(setHostRole(storage(), avery, "creator", operator).ok).toBe(true);
  expect(setupClosed(storage())).toBe(false);
  expect(setHostRole(storage(), avery, "admin", operator).ok).toBe(true);
  expect(marker()).toEqual([{ id: 1, claimed_by: null }]);

  db = new Database(":memory:");
  for (const migration of [...before0015, bootstrap]) db.run(migration);
  expect(createActor(storage(), "Casey Fictional", "creator", operator).ok).toBe(true);
  expect(setupClosed(storage())).toBe(false);
  expect(createActor(storage(), "Drew Fictional", "admin", operator).ok).toBe(true);
  expect(setupClosed(storage())).toBe(true);
});

const future = new Date("2099-01-01T00:00:00.000Z");

test("the first managed owner session claims setup once, even if the operator later demotes the owner", () => {
  db.run(bootstrap);
  person(avery);
  const first = startSession(storage(), avery, "first", future, undefined, true);
  expect(first.ok && first.value.hostRole).toBe("admin");
  expect(actorForSession(storage(), "first")?.canCreate).toBe(true);
  expect(marker()).toEqual([{ id: 1, claimed_by: avery }]);

  expect(setHostRole(storage(), avery, "member", operator).ok).toBe(true);
  const next = startSession(storage(), avery, "next", future, undefined, true);
  expect(next.ok && next.value.hostRole).toBe("member");
  expect(actorForSession(storage(), "next")?.canCreate).toBe(false);
});

test("a disabled owner gets neither a session nor the first admin role", () => {
  db.run(bootstrap);
  person(avery, "member", true);
  expect(startSession(storage(), avery, "disabled", future, undefined, true)).toEqual({
    ok: false,
    error: { error: "disabled" },
  });
  expect(db.query("SELECT actor FROM sessions WHERE digest = 'disabled'").get()).toBeNull();
  expect(roleOf(avery)).toBe("member");
  expect(marker()).toEqual([]);
});

test("neither a static sign-in nor an already expired owner session claims setup", () => {
  db.run(bootstrap);
  person(avery);
  expect(startSession(storage(), avery, "static", future).ok).toBe(true);
  startSession(storage(), avery, "expired", new Date(0), undefined, true);
  expect(roleOf(avery)).toBe("member");
  expect(marker()).toEqual([]);
});

test("a managed owner cannot claim a host that already had an admin", () => {
  person(avery, "admin", true);
  person(blake);
  db.run(bootstrap);
  const started = startSession(storage(), blake, "owner", future, undefined, true);
  expect(started.ok && started.value.hostRole).toBe("member");
  expect(roleOf(blake)).toBe("member");
  expect(marker()).toEqual([{ id: 1, claimed_by: null }]);
});
