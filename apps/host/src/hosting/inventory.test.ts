import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { beginAudit, finishAudit, maxAuditEntries, readAudit } from "./audit";
import { audited } from "./audited";
import { listHosts } from "./inventory";
import { originalId } from "./promotion";
import { findHost, migrateRegistry, provisionHost, setHostStatus } from "./registry-store";

let db: Database;
let storage: DurableObjectStorage;
let lastQuery: string;
const env = {
  MANAGED_DOMAIN: "hosts.example",
  ACCESS_TEAM_DOMAIN: "https://team.example",
} as unknown as Env;
const promoted = { ...env, MANAGED_APPS_DOMAIN: "apps.example" } as Env;

beforeEach(() => {
  db = new Database(":memory:");
  const values = new Map<string, unknown>();
  storage = {
    kv: { get: (k: string) => values.get(k), put: (k: string, v: unknown) => values.set(k, v) },
    sql: {
      exec(query: string, ...args: (string | number | null)[]) {
        lastQuery = query;
        const rows = db.query(query).all(...args);
        return { one: () => rows[0], toArray: () => rows };
      },
    },
    transactionSync: <T>(run: () => T) => db.transaction(run)(),
  } as unknown as DurableObjectStorage;
  migrateRegistry(storage);
});
afterEach(() => db.close());

function reserve(slug: string): string {
  const made = provisionHost(
    storage,
    { slug, externalId: "account-" + slug, ownerSubject: "owner-" + slug },
    env,
  );
  if (!made.ok) throw new Error(made.error);
  return made.value.host.id;
}

function plan(query: string, ...args: (string | number)[]): string {
  return JSON.stringify(db.query("EXPLAIN QUERY PLAN " + query).all(...args));
}

test("a traversal returns every host once in ID order, suspended ones and the original included", () => {
  const ids = ["orchard", "meadow", "river", "harbor", "field"].map(reserve);
  setHostStatus(storage, ids[1]!, "suspended", env);
  setHostStatus(storage, originalId, "suspended", promoted);
  const expected = [originalId, ...ids.toSorted()];
  for (const limit of [1, 2, 3, 5, 6, 100]) {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = listHosts(storage, { cursor, limit }, promoted);
      expect(page.hosts.length).toBeGreaterThan(0);
      expect(page.hosts.length).toBeLessThanOrEqual(limit);
      seen.push(...page.hosts.map((host) => host.id));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor !== undefined);
    expect(seen).toEqual(expected);
    expect(pages).toBe(Math.ceil(expected.length / limit));
  }

  const all = listHosts(storage, { limit: 100 }, promoted).hosts;
  expect(all[0]).toEqual({ id: originalId, status: "suspended" });
  // Owners and sign-in policy stay behind the single-host read.
  expect(all.find((host) => host.id === ids[1])).toEqual({
    id: ids[1]!,
    slug: "meadow",
    externalId: "account-meadow",
    status: "suspended",
  });
  expect(listHosts(storage, { limit: 100 }, env).hosts.map((host) => host.id)).toEqual(
    ids.toSorted(),
  );
});

test("hosts reserved or suspended during a traversal never repeat or displace another", () => {
  const before = ["a", "b", "c", "d"].map(reserve).toSorted();
  const first = listHosts(storage, { limit: 2 }, env);
  setHostStatus(storage, before[3]!, "suspended", env);
  ["e", "f", "g"].forEach(reserve);
  const rest = listHosts(storage, { cursor: first.nextCursor!, limit: 100 }, env);
  const seen = [...first.hosts, ...rest.hosts].map((host) => host.id);
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen).toEqual(seen.toSorted());
  expect(seen).toEqual(expect.arrayContaining(before));
});

test("an empty registry is one empty page, and both reads seek on the primary key", () => {
  expect(listHosts(storage, { limit: 50 }, env)).toEqual({ hosts: [], nextCursor: null });
  expect(plan(lastQuery, "", 51)).toContain("SEARCH hosts");
  expect(readAudit(storage, { limit: 50 })).toEqual({ entries: [], nextCursor: null });
  expect(plan(lastQuery, 1, 51)).toContain("SEARCH audit");
});

test("upgrading a registry adds an empty audit trail and keeps its reservations", () => {
  const id = reserve("orchard");
  setHostStatus(storage, id, "suspended", env);
  const saved = findHost(storage, { id }, env);
  db.run("DROP TABLE audit");
  db.run(
    "DELETE FROM schema_migrations WHERE version = (SELECT max(version) FROM schema_migrations)",
  );
  migrateRegistry(storage);
  migrateRegistry(storage);
  expect(findHost(storage, { id }, env)).toEqual(saved);
  expect(readAudit(storage, { limit: 50 }).entries).toEqual([]);
  beginAudit(storage, { role: "operator", action: "host.resume", host: id });
  migrateRegistry(storage);
  expect(readAudit(storage, { limit: 50 }).entries).toHaveLength(1);
});

test("an entry is pending until its first outcome, on the server's clock", () => {
  using clock = spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 0, 1));
  const entry = beginAudit(storage, { role: "operator", action: "host.provision" });
  const pending = {
    id: entry,
    role: "operator",
    action: "host.provision",
    host: null,
    result: "pending",
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: null,
  } as const;
  expect(readAudit(storage, { limit: 1 }).entries).toEqual([pending]);
  clock.mockReturnValue(Date.UTC(2026, 0, 2));
  finishAudit(storage, entry, { result: "succeeded", host: "a".repeat(24) });
  clock.mockReturnValue(Date.UTC(2026, 0, 3));
  finishAudit(storage, entry, { result: "failed", host: "b".repeat(24) });
  expect(readAudit(storage, { limit: 1 }).entries).toEqual([
    {
      ...pending,
      host: "a".repeat(24),
      result: "succeeded",
      finishedAt: "2026-01-02T00:00:00.000Z",
    },
  ]);
});

test("an entry has no room for request details", () => {
  const intent = { role: "operator", action: "host.suspend" } as const;
  for (const extra of [
    { host: "orchard" },
    { host: "https://orchard.hosts.example" },
    { action: "host.delete" },
    { role: "owner" },
    { email: "alex@orchard.example" },
    { startedAt: 0 },
  ])
    expect(() => beginAudit(storage, { ...intent, ...extra } as never)).toThrow();
  const entry = beginAudit(storage, intent);
  expect(() => finishAudit(storage, entry, { result: "no such table" } as never)).toThrow();
  expect(() => finishAudit(storage, entry, { result: "failed", message: "x" } as never)).toThrow();
  expect(readAudit(storage, { limit: 100 }).entries).toMatchObject([{ result: "pending" }]);
});

test("the newest entries are kept, one leaves as one arrives, and pages skip none", () => {
  const seed = db.query(
    "INSERT INTO audit(seq, started_at, role, action) VALUES (?, 0, 'operator', 'host.resume')",
  );
  db.transaction(() => {
    for (let seq = 1; seq <= maxAuditEntries; seq++) seed.run(seq);
  })();
  const count = () => db.query("SELECT count(*) AS n, min(seq) AS oldest FROM audit").get();
  expect(count()).toEqual({ n: maxAuditEntries, oldest: 1 });
  const newest = beginAudit(storage, { role: "operator", action: "host.suspend" });
  expect(newest).toBe(maxAuditEntries + 1);
  expect(count()).toEqual({ n: maxAuditEntries, oldest: 2 });
  // Finishing an entry that has already left must not bring it back.
  finishAudit(storage, 1, { result: "succeeded" });
  expect(count()).toEqual({ n: maxAuditEntries, oldest: 2 });

  const first = readAudit(storage, { limit: 2 });
  expect(first.entries.map((entry) => entry.id)).toEqual([newest, newest - 1]);
  beginAudit(storage, { role: "operator", action: "host.suspend" });
  const second = readAudit(storage, { cursor: first.nextCursor!, limit: 2 });
  expect(second.entries.map((entry) => entry.id)).toEqual([newest - 2, newest - 3]);
  expect(readAudit(storage, { cursor: "4", limit: 1 })).toMatchObject({
    entries: [{ id: 3 }],
    nextCursor: null,
  });
  expect(readAudit(storage, { cursor: "3", limit: 1 })).toEqual({ entries: [], nextCursor: null });
});

const latest = () => readAudit(storage, { limit: 1 }).entries[0]?.result;
const done = () => ({ result: "succeeded" }) as const;

test("a change runs only after its intent is saved, and its own answer always survives", async () => {
  const intent = { role: "operator", action: "host.suspend", host: "a".repeat(24) } as const;
  const ledger = {
    beginAudit: async (value: Parameters<typeof beginAudit>[1]) => beginAudit(storage, value),
    finishAudit: async (entry: number, value: Parameters<typeof finishAudit>[2]) =>
      finishAudit(storage, entry, value),
  } as unknown as Parameters<typeof audited>[0];

  const during = await audited(ledger, intent, async () => latest(), done);
  expect(during).toBe("pending");
  expect(latest()).toBe("succeeded");

  const lost = new Error("downstream");
  await expect(audited(ledger, intent, () => Promise.reject(lost), done)).rejects.toBe(lost);
  expect(latest()).toBe("failed");

  using log = spyOn(console, "error").mockImplementation(() => {});
  const noOutcome = { ...ledger, finishAudit: () => Promise.reject(new Error("secret detail")) };
  expect(await audited(noOutcome as never, intent, async () => "changed", done)).toBe("changed");
  expect(latest()).toBe("pending");
  expect(JSON.stringify(log.mock.calls)).not.toContain("secret detail");

  let ran = false;
  const noIntent = { ...ledger, beginAudit: () => Promise.reject(lost) };
  const change = async () => {
    ran = true;
  };
  await expect(audited(noIntent as never, intent, change, done)).rejects.toBe(lost);
  expect(ran).toBe(false);
});
