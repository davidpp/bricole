import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { ArtifactId } from "@bricole/protocol";
import { minute, second } from "@bricole/protocol/constants";
import { claimFirstAdmin, linkAccess, setHostRole, setupClosed } from "./actors";
import { actorForArtifactSession, startArtifactSession } from "./artifact-sessions";
import { recordConnection } from "./connections";
import { issueEntryTicket, redeemEntryTicket } from "./entry-tickets";
import { migrate } from "./migrate";
import { startOrganizationCredential, type OrganizationCredential } from "./organization";
import { issuePublishCredential, livePublishCredential } from "./publish-credentials";
import { disableActor, enableActor } from "./revocation";
import { actorForSession } from "./sessions";
import { liveProofs } from "./stream-proofs";
import { actorForToken, issueToken } from "./tokens";

// Who an organization's credential belongs to and when it ends is decided against the directory's
// rows, so these run on SQLite, the engine a Durable Object runs, with every migration applied.

let db: Database;
let storage: DurableObjectStorage;
const issuer = "https://id.example";
const start = Date.parse("2026-12-01T10:00:00.000Z");
const artifact = ArtifactId.parse(`art_${"a".repeat(26)}`);
const operator = { kind: "operator" } as const;
const digest = (letter: string) => letter.repeat(64);

function sqliteStorage(): DurableObjectStorage {
  const sql = {
    exec(query: string, ...bindings: SQLQueryBindings[]) {
      if (bindings.includes(undefined as never)) throw new TypeError("undefined is not bindable");
      // A migration holds several statements, which only run() executes in full.
      if (bindings.length === 0 && query.includes(";")) {
        db.run(query);
        return { toArray: () => [], next: () => ({ done: true, value: undefined }) };
      }
      const rows = db.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      let next = 0;
      return {
        one: () => rows[0],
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

const admit = (letter: string, change: Partial<OrganizationCredential> = {}) =>
  startOrganizationCredential(
    storage,
    {
      issuer,
      subject: "avery",
      label: "avery@example.com",
      role: "member",
      expiresAt: new Date(Date.now() + 5 * minute),
      digest: digest(letter),
      kind: "session",
      ...change,
    },
    issuer,
  );
const session = (letter: string) => actorForSession(storage, digest(letter));
const token = (letter: string) => actorForToken(storage, digest(letter));
const actorOf = (letter: string) => {
  const actor = session(letter) ?? token(letter);
  if (actor === undefined) throw new Error("no live credential");
  return actor.id;
};
const rows = () =>
  ["actors", "access_links", "sessions", "agent_tokens", "bootstrap"].map((table) =>
    db.query(`SELECT * FROM ${table}`).all(),
  );

beforeEach(() => {
  setSystemTime(new Date(start));
  db = new Database(":memory:");
  storage = sqliteStorage();
  migrate(storage);
});
afterEach(() => {
  setSystemTime();
});

test("one issuer and subject is one actor for sessions and agents; a shared label links nobody", () => {
  expect(admit("a")).toBe(true);
  expect(admit("b", { kind: "agent", label: "renamed@example.com" })).toBe(true);
  expect(admit("c", { subject: "blake" })).toBe(true);
  expect(admit("d", { subject: "Avery" })).toBe(true);
  const other = linkAccess(storage, "https://other.example", "avery", "avery@example.com");
  expect(token("b")).toMatchObject({ id: actorOf("a"), label: "avery@example.com" });
  expect(new Set([actorOf("a"), actorOf("c"), actorOf("d"), other.id]).size).toBe(4);
  expect(session("b")).toBeUndefined();
  expect(token("a")).toBeUndefined();
});

test("a refused admission writes nothing", () => {
  const before = rows();
  const refused: Partial<Record<keyof OrganizationCredential, unknown>>[] = [
    { issuer: "https://other.example" },
    { issuer: `${issuer}/` },
    { subject: "" },
    { label: " " },
    { role: "admin" },
    { kind: "connection" },
    { digest: "a-raw-secret" },
    { expiresAt: new Date(start) },
    { expiresAt: new Date(start + 5 * minute + 1) },
    { expiresAt: new Date(Number.NaN) },
  ];
  for (const change of refused)
    expect(admit("a", change as Partial<OrganizationCredential>)).toBe(false);
  const input = {
    issuer,
    subject: "avery",
    label: "Avery",
    role: "member",
    expiresAt: new Date(start + minute),
    digest: digest("a"),
    kind: "session",
  } as const;
  expect(startOrganizationCredential(storage, input, undefined)).toBe(false);
  expect(rows()).toEqual(before);
});

test("a failed credential insert rolls back the role change and the revocations", () => {
  admit("a", { role: "creator" });
  admit("b", { subject: "blake" });
  const before = rows();
  expect(() => admit("b", { role: "member" })).toThrow();
  expect(rows()).toEqual(before);
});

test("a disabled actor stays disabled, and enabling revives no earlier credential", () => {
  admit("a");
  admit("b", { kind: "agent" });
  const id = actorOf("a");
  expect(disableActor(storage, id, operator).ok).toBe(true);
  const before = rows();
  for (const kind of ["session", "agent"] as const)
    expect(admit("c", { kind, role: "creator" })).toBe(false);
  expect(rows()).toEqual(before);
  expect(enableActor(storage, id, operator).ok).toBe(true);
  expect([session("a"), token("b")]).toEqual([undefined, undefined]);
  expect(admit("c")).toBe(true);
  expect(actorOf("c")).toBe(id);
});

test("a role change ends every earlier credential, so none regains a role it lost", () => {
  admit("a", { role: "creator" });
  admit("b", { role: "creator", kind: "agent" });
  admit("c", { subject: "blake", role: "creator" });
  const id = actorOf("a");
  const mint = issuePublishCredential(
    storage,
    {
      digest: "mint",
      actor: id,
      artifact,
      scopes: ["bricole:write"],
      source: { kind: "token", digest: digest("b") },
    },
    15 * minute,
  );
  expect(mint.ok).toBe(true);
  expect(admit("d", { role: "creator" })).toBe(true);
  expect(session("a")?.hostRole).toBe("creator");

  expect(admit("e")).toBe(true);
  expect(session("e")).toMatchObject({ id, hostRole: "member", canCreate: false });
  expect(admit("f", { role: "creator" })).toBe(true);
  expect(session("f")).toMatchObject({ id, hostRole: "creator", canCreate: true });
  expect(["a", "d", "e"].map(session)).toEqual([undefined, undefined, undefined]);
  expect(token("b")).toBeUndefined();
  expect(livePublishCredential(storage, "mint", artifact)).toBeUndefined();
  expect(session("c")?.hostRole).toBe("creator");
});

test("nobody becomes admin here: setup closes, and an actor already admin takes the organization's role", () => {
  expect(setupClosed(storage)).toBe(false);
  admit("a");
  const id = actorOf("a");
  expect(setupClosed(storage)).toBe(true);
  expect(claimFirstAdmin(storage, id, digest("a"))).toEqual({
    ok: false,
    error: { error: "setup-closed" },
  });
  expect(setHostRole(storage, id, "admin", operator, issuer)).toEqual({
    ok: false,
    error: { error: "not-permitted" },
  });
  db.run("UPDATE actors SET host_role = 'admin' WHERE id = ?", [id]);
  expect(admit("b", { role: "creator" })).toBe(true);
  expect(session("b")?.hostRole).toBe("creator");
  expect(session("a")).toBeUndefined();
});

test("an organization's actor gets no long-lived token or connection; another actor still does", () => {
  admit("a");
  const other = linkAccess(storage, "https://other.example", "blake", "blake@example.com");
  const issue = (actor: typeof other.id, name: string) =>
    issueToken(storage, actor, name, operator, false, issuer);
  expect(issue(actorOf("a"), "one")).toEqual({ ok: false, error: { error: "session-required" } });
  expect(issue(other.id, "two").ok).toBe(true);
  const connection = {
    actor: actorOf("a"),
    managedGoogle: false,
    clientId: "https://agent.example/client",
    clientDomain: "agent.example",
    clientName: "Agent",
    redirectHost: "localhost",
    scopes: ["bricole:read"],
    resource: "https://pew.example.com/mcp",
    session: digest("a"),
  } as const;
  expect(recordConnection(storage, connection, issuer)).toEqual({
    ok: false,
    error: { error: "credential-ended" },
  });
  expect(db.query("SELECT * FROM connections").all()).toEqual([]);
});

test("everything derived from a credential ends with it, to the millisecond", () => {
  admit("a");
  admit("b", { kind: "agent" });
  const actor = actorOf("a");
  const end = new Date(start + 5 * minute).toISOString();
  const cookie = { digest: "cookie", actor, artifact, parent: digest("a") };
  expect(startArtifactSession(storage, cookie)).toEqual({ ok: true, value: { expiresAt: end } });
  for (const [name, source] of [
    ["by-session", { kind: "session", digest: digest("a") }],
    ["by-token", { kind: "token", digest: digest("b") }],
  ] as const)
    expect(
      issuePublishCredential(
        storage,
        { digest: name, actor, artifact, scopes: ["bricole:write"], source },
        15 * minute,
      ),
    ).toEqual({ ok: true, value: end });
  const proofs = [
    { kind: "token", digest: digest("b") },
    { kind: "artifact-cookie", digest: "cookie" },
  ] as const;
  const working = () => [
    session("a") !== undefined,
    token("b") !== undefined,
    actorForArtifactSession(storage, "cookie", artifact) !== undefined,
    livePublishCredential(storage, "by-session", artifact) !== undefined,
    livePublishCredential(storage, "by-token", artifact) !== undefined,
    liveProofs(storage, artifact, proofs).length === 2,
  ];

  setSystemTime(new Date(start + 5 * minute - 1));
  expect(working()).toEqual([true, true, true, true, true, true]);
  // A ticket has its own minute, but its session ends first.
  const ticket = { digest: "ticket", actor, artifact, session: digest("a") };
  expect(issueEntryTicket(storage, ticket).ok).toBe(true);
  setSystemTime(new Date(start + 5 * minute));
  expect(working()).toEqual([false, false, false, false, false, false]);
  expect(liveProofs(storage, artifact, proofs)).toEqual([]);
  expect(redeemEntryTicket(storage, "ticket", artifact).ok).toBe(false);
  expect(startArtifactSession(storage, { ...cookie, digest: "late" }).ok).toBe(false);
});

test("a shorter end is kept as given", () => {
  admit("a", { expiresAt: new Date(start + 30 * second) });
  setSystemTime(new Date(start + 30 * second));
  expect(session("a")).toBeUndefined();
});
