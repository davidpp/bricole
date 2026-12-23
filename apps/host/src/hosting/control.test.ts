import { Database } from "bun:sqlite";
import { afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { timingSafeEqual } from "node:crypto";
import {
  beginAudit,
  finishAudit,
  readAudit,
  type AuditIntent,
  type AuditOutcome,
  type AuditPage,
  type AuditQuery,
} from "./audit";
import { companyAction, type CompanyAction } from "./company";
import { control } from "./control";
import { googleIssuer, type GoogleProof } from "./google";
import { listHosts, type Inventory, type InventoryQuery } from "./inventory";
import { originalId } from "./promotion";
import { lookupHost } from "./registry";
import {
  admitHost,
  discoverHosts,
  findHost,
  migrateRegistry,
  provisionHost,
  setDefaultRole,
  setHostStatus,
  type DefaultRole,
  type Host,
  type HostKey,
  type ExternalLookup,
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
  const values = new Map<string, unknown>();
  storage = {
    kv: {
      get: (key: string) => values.get(key),
      put: (key: string, value: unknown) => values.set(key, value),
    },
    sql: {
      exec(query: string, ...args: (string | number | null)[]) {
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
          company: (action: CompanyAction) => companyAction(storage, action, env),
          lookup: (key: HostKey | ExternalLookup) => findHost(storage, key, env),
          provision: (value: unknown) => provisionHost(storage, value, env),
          setStatus: (id: string, status: Host["status"]) =>
            setHostStatus(storage, id, status, env),
          setDefaultRole: (id: string, role: DefaultRole) => setDefaultRole(storage, id, role),
          inventory: (query: InventoryQuery) => listHosts(storage, query, env),
          audit: (query: AuditQuery) => readAudit(storage, query),
          beginAudit: (intent: AuditIntent) => beginAudit(storage, intent),
          finishAudit: (entry: number, outcome: AuditOutcome) =>
            finishAudit(storage, entry, outcome),
        };
      },
    },
  } as unknown as Env;
});

afterEach(() => db.close());

async function send(method: string, path: string, body?: string, auth = `Bearer ${token}`) {
  const request = new Request(path.startsWith("/operator/") ? new URL(path, base) : base + path, {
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
    ["GET", ""],
    ["GET", "/operator/audit"],
    ["POST", ""],
    ["POST", "/lookup"],
    ["GET", path + "/quota"],
    ["PUT", path + "/quota"],
    ["DELETE", path + "/quota"],
    ["GET", path + "/invitations"],
    ["POST", path + "/invitations"],
    ["DELETE", path + "/invitations"],
    ["POST", "/operator/domains/challenge"],
    ["POST", "/operator/domains/verify"],
    ["GET", path],
    ["PUT", path + "/default-role"],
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
    "auth",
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
    expect(provisionHost(storage, fields, env)).toEqual({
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

test("only promotion gives the original an address, with no reservation or owner", async () => {
  const path = "/" + originalId;
  expect((await send("GET", path)).status).toBe(404);
  expect((await send("POST", path + "/suspend")).status).toBe(404);
  expect((await send("GET", path + "/quota")).status).toBe(404);
  const team = "https://fiction.cloudflareaccess.com";
  Object.assign(env, {
    MANAGED_APPS_DOMAIN: "apps.example",
    MANAGED_ACCESS_TEAM_DOMAIN: team,
    MANAGED_ACCESS_AUD: "new-aud",
  });
  const tenant = await (await provision()).json<Host>();
  expect(tenant.ownerIssuer).toBe(team);
  expect(tenant.id).not.toBe(originalId);
  expect(await lookupHost(env, { id: tenant.id })).toMatchObject({ id: tenant.id });
  expect(await lookupHost(env, { slug: originalId })).toBeUndefined();
  expect((await send("GET", path + "/invitations")).status).toBe(404);
  expect(await (await send("GET", path)).json()).toEqual({ id: originalId, status: "active" });
  for (const status of ["suspended", "suspended", "active"] as const) {
    const change = await send("POST", path + (status === "active" ? "/resume" : "/suspend"));
    const expected = { id: originalId, status } as const;
    expect(await change.json()).toEqual(expected);
    migrateRegistry(storage);
    expect(await lookupHost(env, { id: originalId })).toEqual(expected);
    expect(await (await send("GET", path)).json()).toEqual(expected);
    expect(await (await send("GET", "/" + tenant.id)).json()).toEqual(tenant);
  }
  Object.assign(env, { MANAGED_ACCESS_TEAM_DOMAIN: undefined });
  expect(await lookupHost(env, { id: tenant.id })).toBeUndefined();
  expect((await provision()).status).toBe(400);
});

test("the original quota targets the existing directory, including while suspended", async () => {
  Object.assign(env, {
    MANAGED_APPS_DOMAIN: "apps.example",
    MANAGED_ACCESS_TEAM_DOMAIN: "https://fiction.cloudflareaccess.com",
    MANAGED_ACCESS_AUD: "new-aud",
    DIRECTORY: {
      idFromName: (name: string) => name,
      get: (name: string) => ({ workspaceQuota: (change: unknown) => ({ name, change }) }),
    },
  });
  const path = "/" + originalId;
  const quota = { creates: 2, publishes: null, uploadBytes: 512 };
  expect((await send("POST", path + "/suspend")).status).toBe(200);
  const put = await send("PUT", path + "/quota", JSON.stringify(quota));
  expect(await put.json()).toEqual({ name: "directory", change: quota });
  expect(await (await send("GET", path + "/quota")).json()).toEqual({ name: "directory" });
  expect(await (await send("DELETE", path + "/quota")).json()).toEqual({
    name: "directory",
    change: null,
  });
  const tenant = await (await provision()).json<Host>();
  expect(await (await send("GET", "/" + tenant.id + "/quota")).json()).toEqual({
    name: tenant.id + ":directory",
  });
});

test("the reserved address cannot become a tenant even if drawn at random", () => {
  using random = spyOn(crypto, "getRandomValues").mockImplementation((bytes) => bytes);
  expect(provisionHost(storage, input, env).ok).toBe(false);
  expect(random).toHaveBeenCalled();
  expect(findHost(storage, { slug: input.slug }, env)).toBeUndefined();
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

const domain = "company.example";
const claimant = { externalId: input.externalId, domain };
const company = { ...input, google: { domain } };
const owner: GoogleProof = {
  issuer: googleIssuer,
  subject: input.ownerSubject,
  email: "owner@company.example",
  emailVerified: true,
};
const employee: GoogleProof = {
  ...owner,
  subject: "another",
  email: "Employee@Company.Example",
  hostedDomain: "COMPANY.EXAMPLE",
};
function googleOn() {
  Object.assign(env, { MANAGED_GOOGLE: "auth.hosts.example", GOOGLE_IDENTITY: {} });
}
const domainPost = (action: "challenge" | "verify", body: unknown = claimant) =>
  send("POST", "/operator/domains/" + action, JSON.stringify(body));

async function challenge(request = claimant) {
  const response = await domainPost("challenge", request);
  expect(response.status).toBe(200);
  return response.json<{
    externalId: string;
    domain: string;
    verified: false;
    value: string;
    name: string;
    expiresAt: number;
  }>();
}

const question = { name: "_bricole.company.example.", type: 16 };
const answer = (value: string) => ({
  Status: 0,
  TC: false,
  Question: [question],
  Answer: [{ ...question, data: JSON.stringify(value) }],
});
const verify = async () => {
  googleOn();
  const pending = await challenge();
  using dns = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(answer(pending.value)));
  const verified = await domainPost("verify");
  expect(verified.status).toBe(200);
  expect(dns).toHaveBeenCalledTimes(1);
};

test("only the first DNS proof reserves a domain; pending requests neither squat nor replace each other", async () => {
  expect((await provision(company)).status).toBe(400);
  expect((await domainPost("challenge")).status).toBe(404);
  googleOn();
  const other = { ...claimant, externalId: "other" };
  const first = await challenge(other);
  const current = await challenge({ ...claimant, domain: "Company.Example" });
  expect(current).toEqual({
    ...claimant,
    verified: false,
    name: "_bricole.company.example",
    value: expect.stringMatching(/^bricole-verification=[0-9a-f]{64}$/),
    expiresAt: expect.any(Number),
  });
  expect(current.value).not.toBe(first.value);
  expect(await challenge(other)).toEqual(first);
  expect(await challenge()).toEqual(current);
  expect((await provision(company)).status).toBe(409);
  expect((await domainPost("verify", { ...claimant, value: current.value })).status).toBe(400);
  using dns = spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected DNS lookup"))
    .mockResolvedValueOnce(Response.json(answer(current.value)))
    .mockResolvedValueOnce(Response.json(answer(current.value)));
  expect((await domainPost("verify", other)).status).toBe(409);
  expect(await (await domainPost("verify")).json()).toEqual({ ...claimant, verified: true });
  migrateRegistry(storage);
  expect(await (await domainPost("verify")).json()).toEqual({ ...claimant, verified: true });
  expect((await domainPost("challenge", other)).status).toBe(409);
  expect((await domainPost("verify", other)).status).toBe(409);
  expect((await domainPost("challenge", { ...claimant, domain: "other.example" })).status).toBe(
    409,
  );
  expect((await provision()).status).toBe(409);
  expect((await provision({ ...company, externalId: other.externalId })).status).toBe(409);
  expect(dns).toHaveBeenCalledTimes(2);
  const [url, options] = dns.mock.calls[0] ?? [];
  expect(String(url)).toBe(
    "https://cloudflare-dns.com/dns-query?name=_bricole.company.example&type=TXT",
  );
  expect(options).toMatchObject({
    headers: { Accept: "application/dns-json" },
    redirect: "manual",
  });
});

test("DNS failures, aliases, partial records and caller-supplied evidence never verify a domain", async () => {
  googleOn();
  using dns = spyOn(globalThis, "fetch").mockRejectedValue(new Error("network"));
  for (const invalid of [
    "",
    "*.example.org",
    "example",
    "local.test/path",
    "bad?.example",
    "bad@company.example",
    "127.0.0.1",
    ".bad.example",
    "bad..example",
    "-bad.example",
    "bad-.example",
    "é.example",
    "a".repeat(64) + ".example",
  ]) {
    expect((await domainPost("challenge", { ...claimant, domain: invalid })).status).toBe(400);
  }
  expect(
    (await domainPost("challenge", { ...claimant, resolver: "https://wrong.example/" })).status,
  ).toBe(400);
  expect((await domainPost("verify")).status).toBe(409);
  expect(dns).not.toHaveBeenCalled();
  const pending = await challenge();
  expect((await domainPost("verify")).status).toBe(503);
  const good = answer(pending.value);
  for (const bad of [
    { Status: 3 },
    { Answer: [] },
    ...[
      { name: "alias.example." },
      { type: 5 },
      { data: JSON.stringify("prefix" + pending.value) },
      { data: JSON.stringify(pending.value + " and more") },
    ].map((change) => ({
      Answer: [{ ...question, data: JSON.stringify(pending.value), ...change }],
    })),
  ]) {
    dns.mockResolvedValueOnce(Response.json({ ...good, ...bad }));
    expect((await domainPost("verify")).status).toBe(409);
  }
  for (const failure of [
    { Status: 2 },
    { TC: true },
    { Question: [] },
    { Question: [{ name: "elsewhere.example.", type: 16 }] },
  ]) {
    dns.mockResolvedValueOnce(Response.json({ ...good, ...failure }));
    expect((await domainPost("verify")).status).toBe(503);
  }
  dns.mockResolvedValueOnce(Response.json(good, { status: 500 }));
  expect((await domainPost("verify")).status).toBe(503);
  expect((await provision(company)).status).toBe(409);
});

test("a token that expires or loses an ownership race while DNS is outstanding cannot verify", async () => {
  googleOn();
  const pending = await challenge();
  const first = Promise.withResolvers<Response>();
  using dns = spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected DNS lookup"))
    .mockReturnValueOnce(first.promise);
  const verification = companyAction(storage, { kind: "verify", ...claimant }, env);
  expect(dns).toHaveBeenCalledTimes(1);
  db.run("UPDATE domain_challenges SET expires_at = 0");
  first.resolve(Response.json(answer(pending.value)));
  expect(await verification).toEqual({ ok: false, error: "unverified" });
  const replacement = await challenge();
  expect(replacement.value).not.toBe(pending.value);
  const rival = { ...claimant, externalId: "other" };
  const rivalToken = await challenge(rival);
  const second = Promise.withResolvers<Response>();
  dns.mockReturnValueOnce(second.promise);
  const later = companyAction(storage, { kind: "verify", ...claimant }, env);
  expect(dns).toHaveBeenCalledTimes(2);
  dns.mockResolvedValueOnce(Response.json(answer(rivalToken.value)));
  expect((await domainPost("verify", rival)).status).toBe(200);
  second.resolve(Response.json(answer(replacement.value)));
  expect(await later).toEqual({ ok: false, error: "conflict" });
  expect((await provision(company)).status).toBe(409);
  expect((await provision({ ...company, externalId: rival.externalId })).status).toBe(201);
});

test("Google email admission needs an exact verified address domain, not a domain claim", async () => {
  googleOn();
  const request = { ...input, google: { emailDomain: domain.toUpperCase() } };
  const first = await provision(request);
  expect(first.status).toBe(201);
  const host = await first.json<Host>();
  expect(host.google).toEqual({ emailDomain: domain, defaultRole: "member" });
  migrateRegistry(storage);
  expect(await (await provision(request)).json()).toEqual(host);
  for (const google of [
    {},
    { domain },
    { emailDomain: "other.example" },
    { emailDomain: domain, defaultRole: "creator" },
  ]) {
    expect((await provision({ ...input, google })).status).toBe(409);
  }
  expect((await provision({ ...input, google: { domain, emailDomain: domain } })).status).toBe(400);
  const workspace = { id: host.id, slug: host.slug, owner: false, creator: false };
  expect(admitHost(storage.sql, host.id, owner, env)).toEqual({ ...workspace, owner: true });
  const member = { ...owner, email: employee.email, subject: employee.subject };
  expect(discoverHosts(storage.sql, member, env)).toEqual([workspace]);
  expect(admitHost(storage.sql, host.id, member, env)).toEqual(workspace);
  const unverified = { ...employee };
  Object.assign(unverified, { emailVerified: false });
  for (const proof of [
    { ...employee, email: "staff@sub.company.example" },
    { ...employee, email: "staff@notcompany.example" },
    { ...employee, email: "staff@company.example.evil" },
    { ...owner, email: "admin@other.example", hostedDomain: domain },
    unverified,
  ]) {
    expect(discoverHosts(storage.sql, proof, env)).toEqual([]);
    expect(admitHost(storage.sql, host.id, proof, env)).toBeUndefined();
  }
  const other = { ...input, externalId: "other", slug: "other" };
  expect(
    (await provision({ ...other, google: { emailDomain: domain, defaultRole: "creator" } })).status,
  ).toBe(201);
  expect(discoverHosts(storage.sql, member, env)).toHaveLength(2);
  expect((await domainPost("challenge", { externalId: "separate", domain })).status).toBe(200);
  await send("POST", "/" + host.id + "/suspend");
  expect(admitHost(storage.sql, host.id, member, env)).toBeUndefined();
});

test("an operator changes the role new people get, only where a workspace has one", async () => {
  googleOn();
  const google = { emailDomain: domain, defaultRole: "member" };
  const host = await (await provision({ ...input, google })).json<Host>();
  const change = (id: string, body: unknown, method = "PUT") =>
    send(method, `/${id}/default-role`, JSON.stringify(body));
  const member = { ...owner, email: employee.email, subject: employee.subject };
  expect(admitHost(storage.sql, host.id, member, env)?.creator).toBe(false);

  const raised = { ...google, defaultRole: "creator" };
  const changed = await change(host.id, { defaultRole: "creator" });
  expect(changed.status).toBe(200);
  expect(await changed.json()).toEqual({ ...host, google: raised });
  expect(admitHost(storage.sql, host.id, member, env)?.creator).toBe(true);
  // A retried reservation must now name the role the workspace has.
  expect((await provision({ ...input, google })).status).toBe(409);
  expect((await provision({ ...input, google: raised })).status).toBe(200);

  for (const body of [{}, { defaultRole: "admin" }, { defaultRole: "member", slug: "other" }])
    expect((await change(host.id, body)).status).toBe(400);
  expect((await change(host.id, { defaultRole: "member" }, "POST")).status).toBe(404);
  const personal = { ...input, externalId: "personal", slug: "personal", google: {} };
  const { id } = await (await provision(personal)).json<Host>();
  for (const unknown of [id, originalId, "f".repeat(24)])
    expect((await change(unknown, { defaultRole: "creator" })).status).toBe(404);
  expect(await (await send("GET", "/" + id)).json()).toMatchObject({ google: {} });
  expect(admitHost(storage.sql, host.id, member, env)?.creator).toBe(true);
});

test("a verified company's policy is immutable and every sign-in needs exact hd, including its owner", async () => {
  await verify();
  const first = await provision({ ...input, google: { domain: "Company.Example" } });
  expect(first.status).toBe(201);
  const host = await first.json<Host>();
  const google = { domain, defaultRole: "member", admission: "domain" };
  expect(host).toMatchObject({ ...input, ownerIssuer: googleIssuer, google });
  expect(await (await provision({ ...input, google })).json()).toEqual(host);
  for (const policy of [
    { ...google, defaultRole: "creator" },
    { ...google, admission: "invited" },
    { domain: "elsewhere.example" },
    {},
  ]) {
    expect((await provision({ ...input, google: policy })).status).toBe(409);
  }
  expect((await provision()).status).toBe(409);
  expect((await provision({ ...company, ownerSubject: "another" })).status).toBe(409);
  const workspace = { id: host.id, slug: input.slug, owner: false, creator: false };
  expect(discoverHosts(storage.sql, employee, env)).toEqual([workspace]);
  expect(admitHost(storage.sql, host.id, { ...owner, hostedDomain: domain }, env)).toEqual({
    ...workspace,
    owner: true,
  });
  for (const proof of [
    owner,
    { ...owner, hostedDomain: "other.example" },
    { ...employee, hostedDomain: "sub.company.example" },
    { ...employee, hostedDomain: "company.example.evil" },
    { ...employee, hostedDomain: "company.example." },
    { ...employee, issuer: env.ACCESS_TEAM_DOMAIN },
    { ...employee, email: "" },
    { ...employee, subject: " " },
  ]) {
    expect(discoverHosts(storage.sql, proof, env)).toEqual([]);
    expect(admitHost(storage.sql, host.id, proof, env)).toBeUndefined();
  }
  const unverified = { ...employee };
  Object.assign(unverified, { emailVerified: false });
  expect(admitHost(storage.sql, host.id, unverified, env)).toBeUndefined();
  expect((await send("GET", "/" + host.id + "/invitations")).status).toBe(404);
  await send("POST", "/" + host.id + "/suspend");
  expect(discoverHosts(storage.sql, employee, env)).toEqual([]);
  expect(admitHost(storage.sql, host.id, employee, env)).toBeUndefined();
  expect(await (await provision(company)).json()).toEqual({ ...host, status: "suspended" });
  await send("POST", "/" + host.id + "/resume");
  db.run("DELETE FROM verified_domains");
  expect(admitHost(storage.sql, host.id, employee, env)).toBeUndefined();
});

test("invitation changes take effect on the next admission; only a matching owner can skip the list", async () => {
  await verify();
  const result = await provision({
    ...input,
    google: { domain, defaultRole: "creator", admission: "invited" },
  });
  const { id } = await result.json<Host>();
  const path = "/" + id + "/invitations";
  const invite = (email: string) => send("POST", path, JSON.stringify({ email }));
  expect(discoverHosts(storage.sql, employee, env)).toEqual([]);
  expect(admitHost(storage.sql, id, owner, env)).toBeUndefined();
  expect(admitHost(storage.sql, id, { ...owner, hostedDomain: domain }, env)?.owner).toBe(true);
  expect((await invite("@company.example")).status).toBe(400);
  expect(
    (await send("POST", path, JSON.stringify({ email: employee.email, owner: true }))).status,
  ).toBe(400);
  const email = employee.email.toLowerCase();
  expect(await (await invite(" " + employee.email + " ")).json()).toEqual({ email, invited: true });
  expect((await invite(email)).status).toBe(200);
  migrateRegistry(storage);
  expect(await (await send("GET", path)).json()).toEqual({ emails: [email] });
  const workspace = { id, slug: input.slug, owner: false, creator: true };
  expect(discoverHosts(storage.sql, employee, env)).toEqual([workspace]);
  expect(admitHost(storage.sql, id, employee, env)).toEqual(workspace);
  expect(
    admitHost(storage.sql, id, { ...employee, hostedDomain: "other.example" }, env),
  ).toBeUndefined();
  expect(
    admitHost(storage.sql, id, { ...employee, email: "employee+tag@company.example" }, env),
  ).toBeUndefined();
  expect(await (await send("DELETE", path, JSON.stringify({ email }))).json()).toEqual({
    email,
    invited: false,
  });
  expect(admitHost(storage.sql, id, employee, env)).toBeUndefined();
  expect(discoverHosts(storage.sql, employee, env)).toEqual([]);
});

test("personal Google reservations are subject-only, scoped to their deployment and routed slugs", async () => {
  googleOn();
  const personal = { ...input, google: {} };
  for (const body of [
    { ...personal, ownerSubject: "bad subject" },
    { ...personal, ownerSubject: undefined },
    { ...personal, google: { defaultRole: "creator" } },
    { ...personal, google: { admission: "invited" } },
    { ...personal, google: { domain, verified: true } },
    { ...personal, google: { domain, defaultRole: "admin" } },
  ])
    expect((await provision(body)).status).toBe(400);
  expect((await provision({ ...input, slug: "access", externalId: "access" })).status).toBe(201);
  const googleEnv = env;
  env = { ...googleEnv, MANAGED_SLUG_SUFFIX: "-pilot" };
  expect((await provision(personal)).status).toBe(400);
  expect((await provision()).status).toBe(400);
  const valid = { ...personal, slug: "team-pilot" };
  const { id } = await (await provision(valid)).json<Host>();
  expect(discoverHosts(storage.sql, owner, env)).toEqual([
    { id, slug: valid.slug, owner: true, creator: false },
  ]);
  expect(admitHost(storage.sql, id, { ...owner, subject: "owner-a" }, env)).toBeUndefined();
  expect((await provision({ ...input, slug: valid.slug })).status).toBe(409);
  expect((await domainPost("challenge")).status).toBe(409);
  env = { ...googleEnv, MANAGED_SLUG_SUFFIX: "-other" };
  expect((await provision(valid)).status).toBe(200);
  expect(discoverHosts(storage.sql, owner, env)).toEqual([]);
  expect(admitHost(storage.sql, id, owner, env)).toBeUndefined();
  env = { ...googleEnv, MANAGED_GOOGLE: "disabled" };
  expect(admitHost(storage.sql, id, owner, env)).toBeUndefined();
  expect(await lookupHost(env, { id })).toBeUndefined();
});

test("upgrading a v1 registry preserves suspended and legacy auth Access reservations verbatim", async () => {
  db.close();
  db = new Database(":memory:");
  db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES(1,'2026-01-01');
    CREATE TABLE hosts (
      id TEXT NOT NULL PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      external_id TEXT NOT NULL UNIQUE,
      owner_issuer TEXT NOT NULL,
      owner_subject TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active','suspended'))
    );`);
  const existing: Host = {
    ...input,
    id: "a".repeat(24),
    slug: "auth",
    ownerIssuer: env.ACCESS_TEAM_DOMAIN,
    ownerSubject: " Access Owner ",
    status: "suspended",
  };
  db.run("INSERT INTO hosts VALUES (?,?,?,?,?,?)", [
    existing.id,
    existing.slug,
    existing.externalId,
    existing.ownerIssuer,
    existing.ownerSubject ?? "",
    existing.status,
  ]);
  migrateRegistry(storage);
  migrateRegistry(storage);
  expect(findHost(storage, { id: existing.id }, env)).toEqual(existing);
  expect(
    await (
      await provision({ ...input, ownerSubject: existing.ownerSubject, slug: existing.slug })
    ).json(),
  ).toEqual(existing);
  googleOn();
  expect((await provision({ ...input, google: {} })).status).toBe(409);
  expect((await domainPost("challenge")).status).toBe(409);
  expect((await provision({ ...input, externalId: "another", google: {} })).status).toBe(201);
  expect(findHost(storage, { slug: existing.slug }, env)).toEqual(existing);
});

test("an app-origin prefix on a shared zone rejects retries and lookup by ID too", async () => {
  const body = { ...input, slug: "site-river" };
  const created = await provision(body);
  expect(created.status).toBe(201);
  const { id } = await created.json<Host>();
  env = {
    ...env,
    MANAGED_DOMAIN: "shared.example",
    APPS_DOMAIN: "shared.example",
    MANAGED_TRUSTED_APPS: "true",
  };
  expect((await provision(body)).status).toBe(400);
  expect(await lookupHost(env, { id })).toBeUndefined();
});

test("the generated origin suffix is selected only at reservation", async () => {
  const named = { ...input, originLabel: "slug" };
  for (const slug of ["a".repeat(24), "a--b"])
    expect((await provision({ ...named, slug })).status).toBe(400);
  expect((await provision(named)).status).toBe(201);
  expect((await provision(named)).status).toBe(200);
  expect((await provision()).status).toBe(409);
  expect(findHost(storage, { slug: input.slug }, env)).toMatchObject(named);
});

test("operators can recover active or suspended reservations by exact external ID only", async () => {
  const lookup = (body: unknown) => send("POST", "/lookup", JSON.stringify(body));
  const query = { externalId: input.externalId };
  expect((await lookup(query)).status).toBe(404);
  const saved = await (await provision()).json();
  expect(await (await lookup(query)).json()).toEqual(saved);
  expect((await lookup({ externalId: input.externalId.toLowerCase() })).status).toBe(404);
  expect((await lookup({ externalId: input.slug })).status).toBe(404);
  for (const bad of [input, {}, { externalId: "" }, { externalId: "a\0b" }])
    expect((await lookup(bad)).status).toBe(400);
  const host = findHost(storage, query, env);
  if (!host) throw new Error("Missing reservation");
  await send("POST", "/" + host.id + "/suspend");
  expect(await (await lookup(query)).json()).toMatchObject({ id: host.id, status: "suspended" });
});

const orgIssuer = "https://id.orchard.example";
const org = { slug: "orchard", externalId: "org-42", organization: { issuer: orgIssuer } };
const bindIssuer = (issuer: string) =>
  Object.assign(env, {
    MANAGED_ORGANIZATION_ISSUER: issuer,
    ORGANIZATION_IDENTITY: {},
  });

test("an organization reservation has no owner and binds externalId to the configured issuer", async () => {
  expect((await provision(org)).status).toBe(400);
  bindIssuer(orgIssuer);
  for (const fields of [
    { ...org, ownerSubject: "Owner-A" },
    { ...org, google: {} },
    { ...org, organization: { issuer: "https://other.example" } },
    { ...org, organization: { issuer: env.ACCESS_TEAM_DOMAIN } },
    { ...org, organization: { issuer: "http://id.orchard.example" } },
    { ...org, organization: { issuer: orgIssuer + "?x" } },
    { ...org, organization: { issuer: orgIssuer, subject: "x" } },
    { ...org, organization: {} },
    { slug: org.slug, externalId: org.externalId },
  ])
    expect((await provision(fields)).status).toBe(400);
  // Google on the same deployment leaves no organization issuer to bind.
  Object.assign(env, { MANAGED_GOOGLE: "auth.hosts.example" });
  expect((await provision(org)).status).toBe(400);
  Object.assign(env, { MANAGED_GOOGLE: undefined });
  expect(db.query("SELECT count(*) AS n FROM hosts").get()).toEqual({ n: 0 });

  const created = await provision(org);
  expect(created.status).toBe(201);
  const host = (await created.json()) as Host;
  expect(host).toMatchObject({ ...org, ownerIssuer: orgIssuer, status: "active" });
  expect(host.ownerSubject).toBeUndefined();
  const retry = await provision(org);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual(host);
  // Neither key can be claimed by an owner, another slug or another issuer afterwards.
  expect((await provision({ ...input, externalId: org.externalId })).status).toBe(409);
  expect((await provision({ ...input, slug: org.slug })).status).toBe(409);
  expect((await provision({ ...org, slug: "elsewhere" })).status).toBe(409);
  bindIssuer("https://id.moved.example");
  expect(
    (await provision({ ...org, organization: { issuer: "https://id.moved.example" } })).status,
  ).toBe(409);
  // An owned reservation cannot be retried as an organization either.
  bindIssuer(orgIssuer);
  expect((await provision(input)).status).toBe(201);
  expect(
    (
      await provision({
        slug: input.slug,
        externalId: input.externalId,
        organization: org.organization,
      })
    ).status,
  ).toBe(409);
});

test("organization routing requires the exact issuer and respects suspension", async () => {
  bindIssuer(orgIssuer);
  const host = (await (await provision(org)).json()) as Host;
  expect(await lookupHost(env, { id: host.id })).toMatchObject({ organizationId: org.externalId });
  bindIssuer("https://other.example");
  expect(await lookupHost(env, { slug: host.slug })).toBeUndefined();
  bindIssuer(orgIssuer);
  expect(await (await send("GET", "/" + host.id)).json()).toEqual(host);
  const suspended = await send("POST", "/" + host.id + "/suspend");
  expect(await suspended.json()).toEqual({ ...host, status: "suspended" });
  expect(await lookupHost(env, { slug: host.slug })).toMatchObject({ status: "suspended" });
});

const scoped = "p".repeat(32);
const asProvisioner = (method: string, path: string, body?: unknown) =>
  send(method, path, body === undefined ? undefined : JSON.stringify(body), "Bearer " + scoped);
const allowProvisioning = () => {
  bindIssuer(orgIssuer);
  Object.assign(env, { PROVISIONING_TOKEN: scoped });
};

test("a provisioner reserves organizations idempotently and reads back only four fields", async () => {
  allowProvisioning();
  const [first, retry] = await Promise.all([
    asProvisioner("POST", "", org),
    asProvisioner("POST", "", org),
  ]);
  expect([first.status, retry.status].toSorted()).toEqual([200, 201]);
  const host = await first.json<Pick<Host, "id" | "externalId" | "slug" | "status">>();
  expect(host).toEqual({
    id: expect.stringMatching(/^[a-f0-9]{24}$/),
    externalId: org.externalId,
    slug: org.slug,
    status: "active",
  });
  expect(await retry.json()).toEqual(host);
  const lookup = () => asProvisioner("POST", "/lookup", { externalId: org.externalId });
  expect(await (await lookup()).json()).toEqual(host);
  // Both credentials name one reservation, and the operator still reads all of it.
  const full = await provision(org);
  expect(full.status).toBe(200);
  expect(await full.json()).toEqual({ ...host, ...org, ownerIssuer: orgIssuer });

  await send("POST", "/" + host.id + "/suspend");
  expect(await (await lookup()).json()).toEqual({ ...host, status: "suspended" });
  const suspended = await asProvisioner("POST", "", org);
  expect(suspended.status).toBe(200);
  expect(await suspended.json()).toEqual({ ...host, status: "suspended" });
  expect((await asProvisioner("POST", "", { ...org, slug: "elsewhere" })).status).toBe(409);
});

test("a provisioner is refused every other control route before the registry opens", async () => {
  allowProvisioning();
  const { id } = await (await provision(org)).json<Host>();
  opens = 0;
  for (const target of ["/" + id, "/" + "f".repeat(24), "/" + originalId])
    for (const [method, action] of [
      ["GET", ""],
      ["POST", "/suspend"],
      ["POST", "/resume"],
      ["GET", "/quota"],
      ["PUT", "/quota"],
      ["DELETE", "/quota"],
      ["GET", "/invitations"],
      ["POST", "/invitations"],
      ["DELETE", "/invitations"],
    ] as const)
      expect((await asProvisioner(method, target + action)).status).toBe(403);
  for (const [method, path] of [
    ["GET", ""],
    ["PUT", ""],
    ["GET", "/lookup"],
    ["POST", "/lookup/"],
    ["POST", "/operator/domains/challenge"],
    ["POST", "/operator/domains/verify"],
    ["GET", "/operator/audit"],
    ["GET", "/operator/later"],
  ] as const)
    expect((await asProvisioner(method, path)).status).toBe(403);
  expect(opens).toBe(0);
  expect(findHost(storage, { id }, env)).toMatchObject({ status: "active" });
});

test("a provisioner can neither reserve nor recognize another kind of workspace", async () => {
  allowProvisioning();
  for (const fields of [input, { ...input, google: {} }])
    expect((await asProvisioner("POST", "", fields)).status).toBe(403);
  const otherIssuer = { ...org, organization: { issuer: "https://other.example" } };
  expect((await asProvisioner("POST", "", otherIssuer)).status).toBe(400);
  expect((await asProvisioner("POST", "", { ...org, ownerSubject: "Owner-A" })).status).toBe(400);
  expect(db.query("SELECT count(*) AS n FROM hosts").get()).toEqual({ n: 0 });

  expect((await provision()).status).toBe(201);
  const missing = await asProvisioner("POST", "/lookup", { externalId: "missing" });
  const owned = await asProvisioner("POST", "/lookup", { externalId: input.externalId });
  expect([owned.status, await owned.text()]).toEqual([missing.status, await missing.text()]);
  const taken = await asProvisioner("POST", "", { ...org, externalId: input.externalId });
  expect(taken.status).toBe(409);
  expect(await taken.text()).not.toContain(input.ownerSubject);

  // A reservation of an issuer this installation no longer uses is not the provisioner's either.
  expect((await provision(org)).status).toBe(201);
  bindIssuer("https://id.moved.example");
  const moved = await asProvisioner("POST", "/lookup", { externalId: org.externalId });
  expect(moved.status).toBe(404);
});

test("a misconfigured provisioning token opens nothing", async () => {
  const attempt = async () => {
    const response = await asProvisioner("POST", "", org);
    expect(await response.text()).not.toContain(scoped);
    return response.status;
  };
  // Organization sign-in is off, then only half configured, then displaced by Google.
  Object.assign(env, { PROVISIONING_TOKEN: scoped });
  expect(await attempt()).toBe(401);
  Object.assign(env, { MANAGED_ORGANIZATION_ISSUER: orgIssuer });
  expect(await attempt()).toBe(401);
  bindIssuer(orgIssuer);
  Object.assign(env, { MANAGED_GOOGLE: "auth.hosts.example" });
  expect(await attempt()).toBe(401);
  Object.assign(env, { MANAGED_GOOGLE: undefined });

  Object.assign(env, { PROVISIONING_TOKEN: "short" });
  expect((await send("POST", "", JSON.stringify(org), "Bearer short")).status).toBe(401);
  // With no operator token, or the same value for both, every control route is off.
  Object.assign(env, { PROVISIONING_TOKEN: scoped, OPERATOR_TOKEN: undefined });
  expect(await attempt()).toBe(404);
  Object.assign(env, { OPERATOR_TOKEN: scoped });
  expect(await attempt()).toBe(404);
  expect(opens).toBe(0);
  Object.assign(env, { OPERATOR_TOKEN: token });
  expect(await attempt()).toBe(201);
});

const trail = async () =>
  (await (await send("GET", "/operator/audit?limit=100")).json<AuditPage>()).entries;

test("inventory and audit pages accept only one exact cursor and limit", async () => {
  await provision();
  await provision({ ...input, slug: "second", externalId: "tenant-B" });
  const first = await (await send("GET", "?limit=1")).json<Inventory>();
  expect(first.hosts).toHaveLength(1);
  const second = await (await send("GET", "?limit=1&cursor=" + first.nextCursor)).json<Inventory>();
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.hosts, ...second.hosts].map(({ id }) => id)).size).toBe(2);
  expect(JSON.stringify([first, second])).not.toContain(input.ownerSubject);

  for (const query of ["?limit=0", "?limit=101", "?limit=1.5", "?limit=", "?limit=1&limit=2"]) {
    expect((await send("GET", query)).status).toBe(400);
    expect((await send("GET", "/operator/audit" + query)).status).toBe(400);
  }
  for (const query of ["?cursor=team-7", "?cursor=", "?after=" + "a".repeat(24)])
    expect((await send("GET", query)).status).toBe(400);
  for (const query of ["?cursor=0", "?cursor=-1", "?cursor=1e3", "?host=" + "a".repeat(24)])
    expect((await send("GET", "/operator/audit" + query)).status).toBe(400);
  expect((await send("POST", "/operator/audit")).status).toBe(404);
  expect((await send("DELETE", "/operator/audit")).status).toBe(404);
});

test("each control change leaves one entry with its outcome and no request details", async () => {
  googleOn();
  let quotaFails = false;
  Object.assign(env, {
    DIRECTORY: {
      idFromName: (name: string) => name,
      get: () => ({
        workspaceQuota: async () => {
          if (quotaFails) throw new Error("private diagnostic");
          return {};
        },
      }),
    },
  });
  const { id } = await (await provision({ ...input, google: {} })).json<Host>();
  const missing = "f".repeat(24);
  const quota = JSON.stringify({ creates: 987654, publishes: null, uploadBytes: null });
  const email = JSON.stringify({ email: "alex@orchard.example" });
  await provision({ ...input, slug: "taken", google: {} });
  const claiming = { ...claimant, externalId: "tenant-C" };
  await domainPost("verify", claiming);
  await domainPost("challenge", claiming);
  using dns = spyOn(globalThis, "fetch").mockRejectedValue(new Error("private diagnostic"));
  expect((await domainPost("verify", claiming)).status).toBe(503);
  expect(dns).toHaveBeenCalled();
  await send("POST", `/${id}/invitations`, email);
  await send("DELETE", `/${id}/invitations`, email);
  await send("PUT", `/${id}/quota`, quota);
  await send("DELETE", `/${id}/quota`);
  quotaFails = true;
  const failed = await send("PUT", `/${id}/quota`, quota);
  expect(failed.status).toBe(503);
  await send("POST", `/${id}/suspend`);
  await send("POST", `/${id}/resume`);
  await send("POST", `/${missing}/suspend`);
  await send("PUT", `/${id}/default-role`, JSON.stringify({ defaultRole: "creator" }));
  const entries = (await trail()).toReversed();
  expect(entries.map(({ action, host, result }) => [action, host, result])).toEqual([
    ["host.provision", id, "succeeded"],
    ["host.provision", null, "refused"],
    ["domain.verify", null, "refused"],
    ["domain.challenge", null, "succeeded"],
    ["domain.verify", null, "failed"],
    ["invitation.add", id, "refused"],
    ["invitation.remove", id, "refused"],
    ["quota.replace", id, "succeeded"],
    ["quota.reset", id, "succeeded"],
    ["quota.replace", id, "failed"],
    ["host.suspend", id, "succeeded"],
    ["host.resume", id, "succeeded"],
    ["host.suspend", missing, "refused"],
    ["host.default-role", id, "refused"],
  ]);
  expect(entries.every(({ role, finishedAt }) => role === "operator" && finishedAt)).toBe(true);
  const stored = JSON.stringify(db.query("SELECT * FROM audit").all());
  for (const detail of [
    input.slug,
    input.externalId,
    input.ownerSubject,
    "example",
    "@",
    "987654",
    "private",
    token,
  ])
    expect(stored).not.toContain(detail);
});

test("reads, bad credentials and malformed requests leave no entry", async () => {
  const { id } = await (await provision()).json<Host>();
  await send("GET", "");
  await send("GET", "/" + id);
  await send("POST", "/lookup", JSON.stringify({ externalId: input.externalId }));
  await send("POST", `/${id}/suspend`, undefined, "Bearer wrong");
  await send("POST", `/${id}/suspend`, "{}");
  await send("POST", "", "{");
  expect(await trail()).toHaveLength(1);
});

test("a change is refused when its intent cannot be saved, and recorded when it fails", async () => {
  const { id } = await (await provision()).json<Host>();
  db.run("ALTER TABLE hosts RENAME TO hidden");
  expect((await send("POST", `/${id}/suspend`)).status).toBe(503);
  expect((await trail())[0]).toMatchObject({ action: "host.suspend", host: id, result: "failed" });
  db.run("ALTER TABLE hidden RENAME TO hosts");
  db.run("DROP TABLE audit");
  expect((await send("POST", `/${id}/suspend`)).status).toBe(503);
  expect(findHost(storage, { id }, env)).toMatchObject({ status: "active" });
});
