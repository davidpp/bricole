import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { timingSafeEqual } from "node:crypto";
import { ActorId } from "@bricole/protocol";
import { defaultLimits, type Limits } from "@bricole/protocol/limits";
import { decideArtifact } from "../domain/gate";
import {
  enterVisit,
  exchangeLink as exchangeLinkUnder,
  getShareLink,
  mintVisitTicket,
  resetShareLink,
  setLinkPassword,
  setShareLink as setShareLinkUnder,
  visitEnds,
  type ExchangeInput,
} from "./operations/share-link";
import { discover } from "./operations/discover";
import { roleOf } from "./operations/stored";
import type { ObjectContext } from "./context";
import type { ActorCaller, VisitCaller } from "./rpc";
import { artifact } from "./storage/migrations/0001-artifact";
import { artifactDeletion } from "./storage/migrations/0003-artifact-deletion";
import { events } from "./storage/migrations/0005-events";
import { shareLink } from "./storage/migrations/0012-share-link";
import { workspaceAccess } from "./storage/migrations/0017-workspace-access";

// The share link's rules on SQLite with the artifact's own migrations: who may change it, what a
// visit may do and when it ends, the exchange of the secret and password, and the throttle. The
// routes, cookies and Origin checks are checked on the local Worker.

const at = "2026-12-01T12:00:00.000Z";
const digest = `sha256:${"0a".repeat(32)}`;
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const owner = actor("a");
const viewer = actor("c");
const stranger = actor("d");

// A Durable Object answers a BLOB as an ArrayBuffer; bun:sqlite as a Uint8Array.
const value = (cell: unknown) =>
  cell instanceof Uint8Array ? cell.slice().buffer : (cell as SqlStorageValue);

// Workers' crypto.subtle has timingSafeEqual; Bun's has not.
const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: unknown };
subtle.timingSafeEqual ??= (a: ArrayBufferView, b: ArrayBufferView) =>
  timingSafeEqual(a as Uint8Array, b as Uint8Array);

let db: Database;
let storage: DurableObjectStorage;
let alarm: number | null;

beforeEach(() => {
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  for (const migration of [artifact, artifactDeletion, events, shareLink, workspaceAccess])
    db.run(migration);
  db.run(
    "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (1, 'Garden plan', ?, '{\"entry\":\"index.html\"}', ?, ?)",
    [owner, digest, at],
  );
  db.run(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (1, ?, 1, ?, ?, ?)",
    [`art_${"x".repeat(26)}`, owner, digest, at],
  );
  for (const [who, role] of [
    [owner, "owner"],
    [viewer, "viewer"],
  ] as const)
    db.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)", [
      who,
      role,
      owner,
      at,
    ]);
  const sql = {
    exec(query: string, ...bindings: (string | number | null | Uint8Array)[]) {
      const statement = db.query(query);
      const rows = (statement.all(...bindings) as Record<string, unknown>[]).map((row) =>
        Object.fromEntries(Object.entries(row).map(([key, cell]) => [key, value(cell)])),
      );
      let next = 0;
      return {
        toArray: () => rows,
        one: () => rows[0],
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
      };
    },
  };
  alarm = null;
  storage = {
    sql,
    transactionSync: <T>(run: () => T): T => db.transaction(run)(),
    getAlarm: async () => alarm,
    setAlarm: async (when: number) => {
      alarm = when;
    },
  } as unknown as DurableObjectStorage;
});

const as = (who: ActorId): ActorCaller => ({
  actor: who,
  credential: { kind: "session" },
  attested: { kind: "session" },
});

const visitor = (cookie: string, on: "host" | "origin" = "host"): VisitCaller => ({
  visit: { cookie: on, digest: cookie },
  credential: { kind: "link" },
});

function secretOf(): string {
  const state = getShareLink(storage.sql, as(owner));
  if (!state.ok || state.value.secret === null) throw new Error("the link is off");
  return state.value.secret;
}

/** The operations under the default limits, unless a test says otherwise. */
const setShareLink = (
  on: DurableObjectStorage,
  caller: ActorCaller,
  input: Parameters<typeof setShareLinkUnder>[2],
  lifetimes: Limits["lifetimes"] = defaultLimits.lifetimes,
) => setShareLinkUnder(on, caller, input, lifetimes);
const exchangeLink = (on: DurableObjectStorage, input: ExchangeInput, limits = defaultLimits) =>
  exchangeLinkUnder(on, input, limits);

const exchange = (fields: Partial<ExchangeInput> & { visit: string }) =>
  exchangeLink(storage, { secret: secretOf(), client: "client-1", ...fields });

const facts = () =>
  db
    .query("SELECT type FROM events ORDER BY seq")
    .all()
    .map((row) => (row as { type: string }).type);

test("only an owner sees or changes the link; a viewer is forbidden and a stranger finds nothing", async () => {
  expect(getShareLink(storage.sql, as(owner))).toEqual({
    ok: true,
    value: { enabled: false, secret: null, expiresAt: null, password: false, version: 0 },
  });
  expect(getShareLink(storage.sql, as(viewer))).toEqual({
    ok: false,
    error: { error: "forbidden", role: "viewer" },
  });
  expect(await setShareLink(storage, as(stranger), { enabled: true })).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
  expect(facts()).toEqual([]);
});

test("a visit is the viewer role narrowed to reading, while the link is on, and ends with a reset", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  expect(await exchange({ visit: "v1" })).toMatchObject({ ok: true, value: { started: true } });
  const visit = visitor("v1");
  expect(roleOf(storage.sql, visit)).toBe("viewer");
  const read = decideArtifact("data.read", roleOf(storage.sql, visit), visit.credential, []);
  expect(read.ok && [...read.value].toSorted()).toEqual(["artifact.read", "data.read"]);
  expect(
    decideArtifact("data.write", roleOf(storage.sql, visit), visit.credential, []).ok,
  ).toBeFalse();
  const old = secretOf();
  resetShareLink(storage, as(owner));
  expect(roleOf(storage.sql, visit)).toBeUndefined();
  expect(await exchangeLink(storage, { secret: old, client: "c", visit: "v2" })).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
  expect(facts()).toEqual(["link.enabled", "link.reset"]);
});

test("a wrong secret, a link that is off and an expired link answer alike", async () => {
  const wrong = { secret: "A".repeat(43), client: "c", visit: "v" };
  expect(await exchangeLink(storage, wrong)).toEqual({ ok: false, error: { error: "not-found" } });
  await setShareLink(storage, as(owner), { enabled: true });
  expect(await exchangeLink(storage, wrong)).toEqual({ ok: false, error: { error: "not-found" } });
  const secret = secretOf();
  db.run("UPDATE share_link SET expires_at = '2026-01-01T00:00:00.000Z'");
  expect(await exchangeLink(storage, { ...wrong, secret })).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
});

test("turning the link off and on again makes a new link at a higher version and revives no visit", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  await exchange({ visit: "v1" });
  const first = secretOf();
  await setShareLink(storage, as(owner), { enabled: false });
  expect(roleOf(storage.sql, visitor("v1"))).toBeUndefined();
  const on = await setShareLink(storage, as(owner), { enabled: true });
  expect(on.ok && on.value.version).toBe(2);
  expect(secretOf()).not.toBe(first);
  expect(roleOf(storage.sql, visitor("v1"))).toBeUndefined();
  expect(facts()).toEqual(["link.enabled", "link.disabled", "link.enabled"]);
});

const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

test("an expiry must be ahead and within a year", async () => {
  expect(
    (await setShareLink(storage, as(owner), { enabled: true, expiresAt: ahead(-1000) })).ok,
  ).toBeFalse();
  expect(
    (await setShareLink(storage, as(owner), { enabled: true, expiresAt: ahead(400 * 86_400_000) }))
      .ok,
  ).toBeFalse();
  const set = await setShareLink(storage, as(owner), {
    enabled: true,
    expiresAt: ahead(86_400_000),
  });
  expect(set.ok && set.value.expiresAt).toBeString();
});

test("an installation's lifetimes.maxLinkSeconds bounds how far ahead a link may expire", async () => {
  const lifetimes = { ...defaultLimits.lifetimes, maxLinkSeconds: 7 * 86_400 };
  expect(
    await setShareLink(
      storage,
      as(owner),
      { enabled: true, expiresAt: ahead(8 * 86_400_000) },
      lifetimes,
    ),
  ).toEqual({
    ok: false,
    error: {
      error: "invalid-request",
      message:
        "expiresAt must be in the future and at most 7 days ahead, lifetimes.maxLinkSeconds.",
    },
  });
  const set = await setShareLink(
    storage,
    as(owner),
    { enabled: true, expiresAt: ahead(6 * 86_400_000) },
    lifetimes,
  );
  expect(set.ok).toBeTrue();
});

test("an open link keeps an expiry set before maxLinkSeconds was lowered; a new one is held to it", async () => {
  const far = new Date(Date.parse(ahead(6 * 86_400_000))).toISOString();
  expect((await setShareLink(storage, as(owner), { enabled: true, expiresAt: far })).ok).toBeTrue();
  const lowered = { ...defaultLimits.lifetimes, maxLinkSeconds: 86_400 };
  const kept = await setShareLink(storage, as(owner), { enabled: true, expiresAt: far }, lowered);
  expect(kept.ok && kept.value.expiresAt).toBe(far);
  expect(
    (
      await setShareLink(
        storage,
        as(owner),
        { enabled: true, expiresAt: ahead(2 * 86_400_000) },
        lowered,
      )
    ).ok,
  ).toBeFalse();
});

test("a lowered visit lifetime ends only new visits sooner; a visit already started keeps its end", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  const started = Date.now();
  const before = await exchange({ visit: "v1" });
  if (!before.ok) throw new Error("the first visit did not start");
  expect(Date.parse(before.value.expiresAt)).toBeGreaterThanOrEqual(started + 30 * 86_400_000);
  const lowered = {
    ...defaultLimits,
    lifetimes: { ...defaultLimits.lifetimes, visitSeconds: 3600 },
  };
  const after = await exchangeLink(
    storage,
    { secret: secretOf(), client: "client-1", visit: "v2" },
    lowered,
  );
  if (!after.ok) throw new Error("the second visit did not start");
  expect(Date.parse(after.value.expiresAt)).toBeLessThanOrEqual(Date.now() + 3_600_000);
  expect(visitEnds(storage.sql, "v1")).toBe(before.value.expiresAt);
  // The first visit presented again under the lowered lifetime is the one it holds, unchanged.
  expect(
    await exchangeLink(
      storage,
      { secret: secretOf(), client: "client-1", presented: "v1", visit: "v3" },
      lowered,
    ),
  ).toEqual({ ok: true, value: { expiresAt: before.value.expiresAt, started: false } });
});

test("a password is asked for after the secret, and setting one ends every visit", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  await exchange({ visit: "v1" });
  expect(await setLinkPassword(storage, as(viewer), "correct horse")).toMatchObject({ ok: false });
  expect((await setLinkPassword(storage, as(owner), "correct horse")).ok).toBeTrue();
  expect(roleOf(storage.sql, visitor("v1"))).toBeUndefined();
  expect(await exchange({ visit: "v2" })).toEqual({
    ok: false,
    error: { error: "password", wrong: false },
  });
  expect(await exchange({ visit: "v2", password: "wrong horse" })).toEqual({
    ok: false,
    error: { error: "password", wrong: true },
  });
  expect(await exchange({ visit: "v2", password: "correct horse" })).toMatchObject({ ok: true });
  expect(roleOf(storage.sql, visitor("v2"))).toBe("viewer");
  // The hash and salt are stored, never the password, and the fact names none of them.
  expect(JSON.stringify(db.query("SELECT * FROM share_link").all())).not.toContain("correct horse");
  expect(db.query("SELECT refs FROM events").all()).toEqual([{ refs: "{}" }, { refs: "{}" }]);
  // Clearing it also ends every visit.
  await setLinkPassword(storage, as(owner), null);
  expect(roleOf(storage.sql, visitor("v2"))).toBeUndefined();
  expect(facts()).toEqual(["link.enabled", "link.password.set", "link.password.cleared"]);
});

test("a wrong password backs off its own client from the sixth failure; a right one clears it", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  await setLinkPassword(storage, as(owner), "correct horse");
  const answers = [];
  for (let i = 0; i < 7; i++)
    answers.push((await exchange({ visit: `v${i}`, password: "wrong horse" })).ok);
  const last = await exchange({ visit: "v8", password: "correct horse" });
  expect(last).toMatchObject({ ok: false, error: { error: "throttled" } });
  // Another address is not held back by this one's failures, and its right password opens.
  expect(
    await exchange({ visit: "v9", password: "correct horse", client: "client-2" }),
  ).toMatchObject({ ok: true });
  expect(db.query("SELECT client, failures FROM link_throttle ORDER BY client").all()).toEqual([
    { client: "*", failures: 6 },
    { client: "client-1", failures: 6 },
  ]);
});

/** Thirty wrong passwords from thirty addresses: the artifact-wide ceiling. */
async function fail() {
  for (let i = 0; i < 30; i++)
    await exchange({ visit: `w${i}`, password: "wrong horse", client: `client-${i}` });
}

const opens = () => exchange({ visit: "v1", password: "fresh horse", client: "client-new" });

test("a reset, a new password or turning the link off forgets every failed attempt, the ceiling's too", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  await setLinkPassword(storage, as(owner), "fresh horse");
  for (const change of [
    () => resetShareLink(storage, as(owner)),
    () => setLinkPassword(storage, as(owner), "fresh horse"),
    async () => {
      await setShareLink(storage, as(owner), { enabled: false });
      await setShareLink(storage, as(owner), { enabled: true });
    },
  ]) {
    await fail();
    expect(await opens()).toMatchObject({ ok: false, error: { error: "throttled" } });
    await change();
    expect(db.query("SELECT count(*) AS n FROM link_throttle").get()).toEqual({ n: 0 });
    expect(await opens()).toMatchObject({ ok: true });
  }
});

/** Lets the exchange in flight run until it has counted its attempt. */
async function untilCounted(): Promise<void> {
  while ((db.query("SELECT count(*) AS n FROM link_throttle").get() as { n: number }).n === 0)
    await new Promise((resolve) => setTimeout(resolve, 0));
}

test("an attempt at a link reset meanwhile counts nothing against the new one", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  await setLinkPassword(storage, as(owner), "fresh horse");
  // Reset after the secret was read but before the attempt is counted.
  const before = exchange({ visit: "v1", password: "wrong horse" });
  resetShareLink(storage, as(owner));
  expect(await before).toEqual({ ok: false, error: { error: "not-found" } });
  expect(db.query("SELECT count(*) AS n FROM link_throttle").get()).toEqual({ n: 0 });
  // A right password counted, then derived across a reset, takes nothing back from the new link.
  const across = exchange({ visit: "v2", password: "fresh horse" });
  await untilCounted();
  resetShareLink(storage, as(owner));
  await exchange({ visit: "v3", password: "wrong horse", client: "client-2" });
  expect(await across).toEqual({ ok: false, error: { error: "not-found" } });
  expect(db.query("SELECT client, failures FROM link_throttle ORDER BY client").all()).toEqual([
    { client: "*", failures: 1 },
    { client: "client-2", failures: 1 },
  ]);
});

test("a counted attempt sets the sweep's alarm before deriving, even when deriving fails", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  await setLinkPassword(storage, as(owner), "fresh horse");
  // PBKDF2 refuses more than 2^32 - 1 iterations, so deriving throws after the attempt is counted.
  db.run("UPDATE share_link SET password_iterations = 4294967296");
  expect(alarm).toBeNull();
  await expect(exchange({ visit: "v1", password: "fresh horse" })).rejects.toThrow();
  const lastAt = Date.parse(
    (
      db.query("SELECT last_at FROM link_throttle WHERE client = 'client-1'").get() as {
        last_at: string;
      }
    ).last_at,
  );
  expect(alarm).toBe(lastAt + 60 * 60 * 1000);
});

test("turning the link on with a password sets both in one change, so it never opens without it", async () => {
  expect(
    await setShareLink(storage, as(owner), { enabled: false, password: "fresh horse" }),
  ).toMatchObject({ ok: false, error: { error: "invalid-request" } });
  expect(
    await setShareLink(storage, as(viewer), { enabled: true, password: "fresh horse" }),
  ).toMatchObject({ ok: false });
  expect(db.query("SELECT count(*) AS n FROM share_link").get()).toEqual({ n: 0 });
  expect(
    await setShareLink(storage, as(owner), { enabled: true, password: "fresh horse" }),
  ).toMatchObject({ ok: true, value: { enabled: true, password: true } });
  // One transaction: the first visit already needs the password.
  expect(await exchange({ visit: "v1" })).toEqual({
    ok: false,
    error: { error: "password", wrong: false },
  });
  expect(await exchange({ visit: "v1", password: "fresh horse" })).toMatchObject({ ok: true });
  // Leaving it out keeps it; null clears it.
  await setShareLink(storage, as(owner), { enabled: true, expiresAt: null });
  expect(getShareLink(storage.sql, as(owner))).toMatchObject({ value: { password: true } });
  await setShareLink(storage, as(owner), { enabled: true, password: null });
  expect(getShareLink(storage.sql, as(owner))).toMatchObject({ value: { password: false } });
  expect(facts()).toEqual(["link.enabled", "link.password.set", "link.password.cleared"]);
});

test("asking for a password that is kept refuses, in the same change, a link left without one", async () => {
  const keep = { enabled: true, requirePassword: true } as const;
  // No password yet: refused, and nothing is written, so the link stays off.
  expect(await setShareLink(storage, as(owner), keep)).toMatchObject({
    ok: false,
    error: { error: "invalid-request" },
  });
  expect(db.query("SELECT count(*) AS n FROM share_link").get()).toEqual({ n: 0 });
  await setShareLink(storage, as(owner), { enabled: true, password: "fresh horse" });
  expect(await setShareLink(storage, as(owner), keep)).toMatchObject({
    ok: true,
    value: { enabled: true, password: true },
  });
  // Another owner clears it after this one looked: the save that keeps it is refused, not applied.
  await setLinkPassword(storage, as(owner), null);
  const before = getShareLink(storage.sql, as(owner));
  expect(await setShareLink(storage, as(owner), { ...keep, expiresAt: null })).toMatchObject({
    ok: false,
  });
  expect(getShareLink(storage.sql, as(owner))).toEqual(before);
  expect(await setShareLink(storage, as(owner), { ...keep, password: null })).toMatchObject({
    ok: false,
    error: { error: "invalid-request" },
  });
  expect(await setShareLink(storage, as(owner), { ...keep, password: "new horse!" })).toMatchObject(
    { ok: true, value: { password: true } },
  );
});

test("any member reads whether the link opens the artifact, and with a password, never the link", async () => {
  const access = async () => {
    const found = await discover({ storage } as unknown as ObjectContext, as(viewer), {});
    if (!found.ok) throw new Error("the viewer cannot discover");
    return found.value.shareLinkMode;
  };
  expect(await access()).toBe("private");
  await setShareLink(storage, as(owner), { enabled: true });
  expect(await access()).toBe("link");
  await setLinkPassword(storage, as(owner), "fresh horse");
  expect(await access()).toBe("password");
  await setShareLink(storage, as(owner), { enabled: false });
  expect(await access()).toBe("private");
});

test("a live visit cookie presented with the secret keeps its visit", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  await exchange({ visit: "v1" });
  expect(await exchange({ visit: "v2", presented: "v1" })).toMatchObject({
    ok: true,
    value: { started: false },
  });
  expect(db.query("SELECT count(*) AS n FROM link_visits").get()).toEqual({ n: 1 });
});

test("a visit's ticket is spent once, and binds its cookie on the visitor origin", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  await exchange({ visit: "v1" });
  expect(visitEnds(storage.sql, "v1")).toBeString();
  expect(await mintVisitTicket(storage, "nobody", "t0")).toBeFalse();
  expect(await mintVisitTicket(storage, "v1", "t1")).toBeTrue();
  // Minting again replaces the visit's last ticket.
  expect(await mintVisitTicket(storage, "v1", "t2")).toBeTrue();
  expect(enterVisit(storage, "t1", "o1", undefined).ok).toBeFalse();
  expect(enterVisit(storage, "t2", "o1", undefined)).toMatchObject({
    ok: true,
    value: { wasLive: false },
  });
  expect(enterVisit(storage, "t2", "o1", undefined).ok).toBeFalse();
  expect(roleOf(storage.sql, visitor("o1", "origin"))).toBe("viewer");
  await mintVisitTicket(storage, "v1", "t3");
  expect(enterVisit(storage, "t3", "o2", "o1")).toMatchObject({
    ok: true,
    value: { wasLive: true },
  });
  expect(roleOf(storage.sql, visitor("o1", "origin"))).toBeUndefined();
  expect(roleOf(storage.sql, visitor("o2", "origin"))).toBe("viewer");
});

test("a link holds at most 1,000 live visits: one more ends the oldest", async () => {
  await setShareLink(storage, as(owner), { enabled: true });
  const version = (getShareLink(storage.sql, as(owner)) as { value: { version: number } }).value
    .version;
  const insert = db.prepare(
    "INSERT INTO link_visits (digest, link_version, password_version, expires_at, created_at) VALUES (?, ?, 0, '2099-01-01T00:00:00.000Z', ?)",
  );
  for (let i = 0; i < 1000; i++)
    insert.run(
      `old${String(i).padStart(4, "0")}`,
      version,
      `2026-11-01T00:00:${String(i % 60).padStart(2, "0")}.${String(i).padStart(3, "0")}Z`,
    );
  await exchange({ visit: "new" });
  expect(db.query("SELECT count(*) AS n FROM link_visits").get()).toEqual({ n: 1000 });
  expect(roleOf(storage.sql, visitor("new"))).toBe("viewer");
});

test("an expired link reads as off, and turning it on again opens a new one without the old expiry", async () => {
  await setShareLink(storage, as(owner), { enabled: true, expiresAt: ahead(86_400_000) });
  await exchange({ visit: "v1" });
  db.run("UPDATE share_link SET expires_at = '2026-01-01T00:00:00.000Z'");
  expect(getShareLink(storage.sql, as(owner))).toMatchObject({
    ok: true,
    value: { enabled: false, secret: null, version: 1 },
  });
  expect(resetShareLink(storage, as(owner)).ok).toBeFalse();
  expect(roleOf(storage.sql, visitor("v1"))).toBeUndefined();
  expect(await setShareLink(storage, as(owner), { enabled: true })).toMatchObject({
    ok: true,
    value: { enabled: true, expiresAt: null, version: 2 },
  });
  expect(await exchange({ visit: "v2" })).toMatchObject({ ok: true });
  expect(roleOf(storage.sql, visitor("v1"))).toBeUndefined();
});
