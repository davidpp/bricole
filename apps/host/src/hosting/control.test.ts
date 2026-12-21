import { Database } from "bun:sqlite";
import { afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { timingSafeEqual } from "node:crypto";
import { control } from "./control";
import { lookupHost } from "./registry";
import {
  findHost,
  migrateRegistry,
  provisionHost,
  setHostStatus,
  type Host,
  type HostKey,
} from "./registry-store";

const token = "t".repeat(32);
const base = "https://control.example.org/operator/hosts";
const input = { slug: "team-7", externalId: "tenant-A", ownerSubject: "Owner-A" };
let db: Database;
let storage: DurableObjectStorage;
let env: Env;
let opens: number;

// Bun's Web Crypto lacks the Workers constant-time comparison.
beforeAll(() => {
  crypto.subtle.timingSafeEqual ??= (a, b) =>
    a instanceof Uint8Array && b instanceof Uint8Array && timingSafeEqual(a, b);
});

beforeEach(() => {
  db = new Database(":memory:");
  storage = {
    sql: {
      exec(query: string, ...args: (string | number)[]) {
        const rows = db.query(query).all(...args);
        return { one: () => rows[0], toArray: () => rows };
      },
    },
    transactionSync: <T>(run: () => T) => db.transaction(run)(),
  } as unknown as DurableObjectStorage;
  migrateRegistry(storage);
  opens = 0;
  env = {
    OPERATOR_TOKEN: token,
    MANAGED_DOMAIN: "hosts.example",
    ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com",
    HOST_REGISTRY: {
      idFromName: (name: string) => name,
      get: () => {
        opens++;
        return {
          lookup: (key: HostKey) => findHost(storage.sql, key),
          provision: (value: unknown) => provisionHost(storage, value, env.ACCESS_TEAM_DOMAIN),
          setStatus: (id: string, status: Host["status"]) => setHostStatus(storage.sql, id, status),
        };
      },
    },
  } as unknown as Env;
});

afterEach(() => db.close());

async function send(method: string, path: string, body?: string, auth = `Bearer ${token}`) {
  const request = new Request(base + path, {
    method,
    headers: auth ? { Authorization: auth, "Content-Type": "application/json" } : {},
    body: body ?? null,
  });
  const response = await control(request, env);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return response;
}

const provision = (fields: unknown = input) => send("POST", "", JSON.stringify(fields));

test("all control routes authenticate before reaching the registry", async () => {
  const path = "/" + "a".repeat(24);
  for (const [method, suffix] of [
    ["POST", ""],
    ["GET", path],
    ["POST", path + "/suspend"],
    ["POST", path + "/resume"],
  ] as const) {
    for (const auth of ["", "Bearer wrong", "Bearer " + "u".repeat(32), `Basic ${token}`]) {
      const response = await send(method, suffix, undefined, auth);
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toContain("Bearer");
    }
  }
  env.OPERATOR_TOKEN = "short";
  expect((await send("POST", "", undefined, "Bearer short")).status).toBe(404);
  expect(opens).toBe(0);
});

test("body and RPC must agree on strict inputs before any reservation", async () => {
  for (const slug of [
    "",
    "control",
    "Team",
    "xn--a",
    "a.b",
    "a_b",
    "-t",
    "t-",
    "x".repeat(64),
    "å",
  ]) {
    expect((await provision({ ...input, slug })).status).toBe(400);
  }
  for (const fields of [
    null,
    {},
    [],
    { ...input, id: "0".repeat(24) },
    { ...input, status: "active" },
    { ...input, ownerSubject: "" },
    { ...input, ownerSubject: 42 },
    { ...input, ownerSubject: "\ud800" },
    { ...input, ownerSubject: "a\0b" },
    { ...input, externalId: " " },
    { slug: "ok", externalId: "id" },
  ]) {
    expect((await provision(fields)).status).toBe(400);
    expect(provisionHost(storage, fields, env.ACCESS_TEAM_DOMAIN)).toEqual({
      ok: false,
      error: "invalid-request",
    });
  }
  expect((await send("POST", "", "{")).status).toBe(400);
  expect((await provision({ ...input, externalId: "x".repeat(8192) })).status).toBe(400);
  expect(db.query("SELECT * FROM hosts").all()).toHaveLength(0);
  expect((await provision({ ...input, slug: "7" })).status).toBe(201);
  expect((await provision({ ...input, slug: "a".repeat(63), externalId: "other" })).status).toBe(
    201,
  );
});

test("one reservation wins; only an exact retry receives the same host and status", async () => {
  const [first, retry] = await Promise.all([provision(), provision()]);
  expect([first.status, retry.status].toSorted()).toEqual([200, 201]);
  const host = await first.json<Host>();
  expect(host).toEqual({
    ...input,
    ownerIssuer: env.ACCESS_TEAM_DOMAIN,
    id: expect.stringMatching(/^[a-f0-9]{24}$/),
    status: "active",
  });
  expect(await retry.json()).toEqual(host);

  for (const changes of [
    { slug: "new" },
    { externalId: "tenant-a" },
    { ownerSubject: "owner-a" },
  ]) {
    const response = await provision({ ...input, ...changes });
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain(host.ownerSubject);
  }
  const second = await provision({ ...input, slug: "new", externalId: "tenant-a" });
  expect(second.status).toBe(201);
  expect((await second.json<Host>()).id).not.toBe(host.id);
  expect((await provision({ ...input, slug: "new" })).status).toBe(409);
  expect(db.query("SELECT * FROM hosts").all()).toHaveLength(2);
});

test("SQLite itself enforces both permanent reservations and the primary key", async () => {
  const host = await (await provision()).json<Host>();
  const insert = db.query(
    "INSERT INTO hosts (id, slug, external_id, owner_issuer, owner_subject, status) VALUES (?, ?, ?, 'issuer', 'other', 'active')",
  );
  const otherId = "0".repeat(24);
  expect(() => insert.run(host.id, "other", "other")).toThrow("UNIQUE");
  expect(() => insert.run(otherId, host.slug, "other")).toThrow("UNIQUE");
  expect(() => insert.run(otherId, "other", host.externalId)).toThrow("UNIQUE");
});

test("suspension retains both keys through restart and resume changes only status", async () => {
  const host = await (await provision()).json<Host>();
  const path = "/" + host.id;
  const route = {
    id: host.id,
    slug: input.slug,
    ownerSubject: input.ownerSubject,
    status: "active",
  } as const;
  expect(await lookupHost(env, { slug: input.slug })).toEqual(route);
  for (const status of ["suspended", "suspended", "active", "active"] as const) {
    const changed = await send("POST", path + (status === "active" ? "/resume" : "/suspend"));
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ ...host, status });
    migrateRegistry(storage);
    expect(await lookupHost(env, { id: host.id })).toEqual({ ...route, status });
    expect(await lookupHost(env, { slug: host.slug })).toEqual({ ...route, status });
    expect(await (await send("GET", path)).json()).toEqual({ ...host, status });
    const retry = await provision();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ...host, status });
    expect((await provision({ ...input, externalId: "other" })).status).toBe(409);
    expect((await provision({ ...input, slug: "other" })).status).toBe(409);
  }
});

test("unknown routes, methods, IDs and extra mutation arguments cannot change a host", async () => {
  const host = await (await provision()).json<Host>();
  const path = "/" + host.id;
  const missing = "/" + "f".repeat(24);
  expect(await lookupHost(env, { slug: "missing" })).toBeUndefined();
  expect((await send("GET", missing)).status).toBe(404);
  expect((await send("POST", missing + "/resume")).status).toBe(404);
  expect((await send("DELETE", path)).status).toBe(404);
  expect((await send("GET", path + "/suspend")).status).toBe(404);
  expect((await send("POST", path + "/suspend", '{"id":"other"}')).status).toBe(400);
  expect((await send("POST", path + "/remove")).status).toBe(404);
  expect(await (await send("GET", path)).json()).toEqual(host);
});

test("unavailable storage and missing bindings fail closed without leaking diagnostics", async () => {
  db.run("DROP TABLE hosts");
  const unavailable = await provision();
  expect(unavailable.status).toBe(503);
  expect(await unavailable.text()).not.toContain("no such table");
  env = { OPERATOR_TOKEN: token } as Env;
  expect((await provision()).status).toBe(503);
  expect(await lookupHost(env, { slug: input.slug })).toBeUndefined();
});

test("switching Access teams cannot transfer an existing owner's subject", async () => {
  const host = await (await provision()).json<Host>();
  env.ACCESS_TEAM_DOMAIN = "https://other.cloudflareaccess.com";
  expect(await lookupHost(env, { slug: host.slug })).toBeUndefined();
  expect(await lookupHost(env, { id: host.id })).toBeUndefined();
  expect((await provision()).status).toBe(409);
});
