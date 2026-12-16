import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import {
  ActorId,
  ArtifactId,
  Digest,
  Revision,
  type PlatformEvent,
  type ReleaseChannel,
} from "@bricole/protocol";
import { canonicalJson } from "../domain/manifest";
import type { MigrationOutcome } from "../runtime/runtime";
import type { ObjectContext } from "./context";
import type { ActorCaller } from "./rpc";
import { migrations } from "./storage/migrate";
import { insertRevisionBase, recordBaseMove, setBasePending } from "./storage/base-write";
import { claimPosition, recordDivergence } from "./storage/history-write";
import { insertArtifact, insertRevision } from "./storage/revision-write";
import { create } from "./operations/create";
import { channelMissing, settleBase } from "./operations/stored-advance";
import { readBaseServing } from "./operations/stored-base";
import { readPreview } from "./operations/assets";
import { ownsDigest, readStoredRevision, sha256 } from "./operations/stored-bundles";
import { selectUnlistedBefore } from "./storage/blob-read";
import { recordListingDelivery } from "./storage/catalog-update-write";
import { deliverListing, hasPendingDelivery } from "./deliver";
import type { ListedDisplay } from "./directory/rpc";

// What an instance decides around its awaits on the base's object: the advance
// asks the channel's target again before it switches, and a based create asks for the grant again
// before it commits. The instance runs on SQLite against the artifact schema; the base's object and
// the runtime's migration outcomes are scripted in the order the instance asks.

const at = "2026-12-04T12:00:00.000Z";
const owner = ActorId.parse(`act_${"a".repeat(26)}`);
const instance = ArtifactId.parse(`art_${"i".repeat(26)}`);
const base = ArtifactId.parse(`art_${"b".repeat(26)}`);
const stable = "stable" as ReleaseChannel;

/**
 * A base revision's one file: its page, or from revision 5 on the migration that adds a seeds table,
 * and the manifest the base's object offers for it.
 */
async function released(revision: number) {
  const migrates = revision >= 5;
  const bytes = new TextEncoder().encode(
    migrates ? "CREATE TABLE seeds (id TEXT PRIMARY KEY);" : `<p>seed catalog v${revision}</p>`,
  );
  const file = {
    path: migrates ? "0000_seeds.sql" : "index.html",
    digest: await sha256(bytes),
    size: bytes.byteLength,
    type: migrates ? "application/sql" : "text/html",
  };
  const manifest = migrates
    ? {
        files: [file],
        bindings: ["database"],
        migrations: [{ name: "0000_seeds", path: file.path }],
      }
    : { entry: "index.html", files: [file] };
  return { revision, bytes, file, manifest };
}
type Released = Awaited<ReturnType<typeof released>>;

let db: Database;
let context: ObjectContext;
/** The channel's target at each ask, in order; the last one repeats. */
let targets: (number | undefined)[];
/** Whether the caller holds artifact.base at each ask, in order; the last one repeats. */
let grants: boolean[];
let revisions: Map<number, Released>;
let asked: string[];
/** What the instance told its stream subscribers. */
let notices: unknown[];
/** The runtime's answer to each migrate, in order; the last one repeats. */
let outcomes: ("applied" | "failed" | "fenced")[];
/** Runs as the channel is asked, before it answers: another writer acting meanwhile. */
let meanwhile: (() => void | Promise<void>) | undefined;

const next = <T>(answers: T[]): T => (answers.length > 1 ? answers.shift() : answers[0]) as T;

/** Bun's SQLite behind the slice of SqlStorage the operations call. */
function sqlOf(database: Database) {
  return {
    exec(query: string, ...bindings: (string | number | null)[]) {
      // SqlStorage answers a blob as an ArrayBuffer, where Bun's SQLite answers a Uint8Array.
      const rows = (database.query(query).all(...bindings) as Record<string, unknown>[]).map(
        (found) =>
          Object.fromEntries(
            Object.entries(found).map(([key, value]) => [
              key,
              value instanceof Uint8Array ? value.slice().buffer : value,
            ]),
          ) as Record<string, SqlStorageValue>,
      );
      const { n } = database.query("SELECT changes() AS n").get() as { n: number };
      let row = 0;
      return {
        rowsWritten: /^\s*(INSERT|UPDATE|DELETE)/i.test(query) ? n : 0,
        toArray: () => rows,
        [Symbol.iterator]: () => rows[Symbol.iterator](),
        next: () =>
          row < rows.length
            ? { done: false, value: rows[row++] }
            : { done: true, value: undefined },
        one: () => rows[0],
      };
    },
  };
}

/** The base's object, answering as releases.ts does. */
const baseObject = {
  releaseTarget: async (channel: ReleaseChannel) => {
    asked.push(`releaseTarget ${channel}`);
    await meanwhile?.();
    return next(targets);
  },
  offerBase: async (caller: ActorCaller | undefined, ref: { revision?: number }) => {
    asked.push(
      `offerBase ${caller === undefined ? "platform" : "caller"} ${ref.revision ?? "channel"}`,
    );
    if (caller !== undefined) await meanwhile?.();
    if (caller !== undefined && !next(grants)) return { ok: false, error: { error: "not-found" } };
    const offered = revisions.get(ref.revision ?? (targets[0] as number));
    if (offered === undefined) throw new Error("not released");
    return {
      ok: true,
      value: {
        revision: offered.revision,
        manifest: canonicalJson(offered.manifest),
        registry: undefined,
      },
    };
  },
  baseBytes: async (revision: number) => {
    const offered = revisions.get(revision);
    return offered === undefined ? [] : [{ digest: offered.file.digest, bytes: offered.bytes }];
  },
};

/** The runtime's migrate, answering as the facet wrapper's runner does for each outcome. */
async function migrate(
  _artifact: ArtifactId,
  from: number,
  _attempt: string,
  pending: readonly { name: string; digest: Digest }[],
): Promise<MigrationOutcome> {
  const file = pending[0];
  if (file === undefined) return { ok: true, applied: [] };
  asked.push(`migrate ${from} ${file.name}`);
  switch (next(outcomes)) {
    case "applied":
      return { ok: true, applied: [{ name: file.name, digest: file.digest, appliedAt: at }] };
    case "failed":
      return { ok: false, applied: [], failed: { name: file.name, message: "no such table" } };
    case "fenced":
      return {
        ok: false,
        applied: [],
        conflict: { position: from, expected: { ...file }, found: null },
      };
  }
}

afterEach(() => setSystemTime());

/** Moves the clock past the channel memory, so the next request asks the channel again. */
const later = () => setSystemTime(new Date(Date.now() + 61_000));

beforeEach(async () => {
  db = new Database(":memory:");
  for (const migration of migrations) db.run(migration);
  targets = [];
  grants = [true];
  asked = [];
  notices = [];
  outcomes = ["applied"];
  meanwhile = undefined;
  revisions = new Map((await Promise.all([4, 5, 6, 7].map(released))).map((r) => [r.revision, r]));
  let alarm: number | null = null;
  context = {
    state: {},
    storage: {
      sql: sqlOf(db),
      transactionSync: <T>(run: () => T): T => db.transaction(run)(),
      getAlarm: async () => alarm,
      setAlarm: async (time: number) => {
        alarm = time;
      },
    },
    env: { ARTIFACTS: { idFromName: (name: string) => name, get: () => baseObject } },
    runtime: { migrate, receipt: async () => null, provision: async () => undefined },
    directory: {
      named: async (ids: readonly ActorId[]) =>
        ids.map((id) => ({ id, label: "Mara Quill", kind: "person" })),
    },
    notify: async (event: PlatformEvent) => {
      notices.push(event);
    },
    wake: async () => undefined,
  } as unknown as ObjectContext;
});

/** Revision 1 of the instance follows the stable channel from base revision `recorded`. */
function created(recorded: number) {
  const sql = context.storage.sql;
  insertArtifact(sql, {
    id: instance,
    createdBy: owner,
    requestKey: undefined,
    createDigest: Digest.parse(`sha256:${"c".repeat(64)}`),
    createdAt: at,
  });
  insertRevision(sql, {
    revision: Revision.parse(1),
    title: "Seed log",
    author: owner,
    via: undefined,
    manifest: JSON.stringify({ base: { artifact: base, channel: stable } }),
    manifestDigest: Digest.parse(`sha256:${"d".repeat(64)}`),
    rollbackOf: undefined,
    createdAt: at,
    files: [],
    registry: undefined,
  });
  insertRevisionBase(sql, 1, { artifact: base, channel: stable, revision: recorded });
}

/** Revision 1 of the instance follows the stable channel, and serves base revision 4. */
function following() {
  created(4);
  recordBaseMove(context.storage.sql, {
    revision: 1,
    artifact: base,
    baseRevision: 4,
    cause: "create",
    at,
  });
}

const pendingOf = () => readBaseServing(context.storage.sql).pending;
const blockedFacts = () =>
  db.query("SELECT refs FROM events WHERE type = 'base.blocked'").all() as { refs: string }[];

const moves = () =>
  db.query("SELECT refs FROM events WHERE type = 'base.moved'").all() as { refs: string }[];

test("a channel moved again during the advance is not switched to, and the next request follows it", async () => {
  following();
  // Resolved at 5; by the time 5 is copied the channel points at 6.
  targets = [5, 6];
  await settleBase(context);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(4));
  expect(moves().map(({ refs }) => JSON.parse(refs).to)).toEqual([]);
  expect(asked).toEqual([
    "releaseTarget stable",
    "offerBase platform 5",
    "migrate 0 0000_seeds",
    "releaseTarget stable",
  ]);
  // The target just remembered is where the next request heads, without asking first.
  asked = [];
  await settleBase(context);
  expect(asked).toEqual(["offerBase platform 6", "releaseTarget stable"]);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(6));
  expect(moves().map(({ refs }) => JSON.parse(refs).to)).toEqual([6]);
});

test("a channel back on the revision served clears the move left pending", async () => {
  following();
  const sql = context.storage.sql;
  setBasePending(sql, JSON.stringify({ revision: 5, at, reason: "retrying" }));
  targets = [4];
  await settleBase(context);
  expect(readBaseServing(sql)).toEqual({ serving: Revision.parse(4), pending: undefined });
});

test("a missing channel is reported for the head that follows it, not for a later head", async () => {
  following();
  targets = [undefined];
  await settleBase(context);
  expect(channelMissing(context.state, Revision.parse(1))).toBe(true);
  expect(channelMissing(context.state, Revision.parse(2))).toBe(false);
});

test("a based create whose base grant is withdrawn before it commits creates nothing", async () => {
  const caller: ActorCaller = {
    actor: owner,
    credential: { kind: "service-token" },
  } as unknown as ActorCaller;
  // Granted when the base is first resolved, withdrawn by the recheck before the transaction.
  grants = [true, false];
  const answer = await create(context, caller, {
    id: instance,
    request: {
      title: "Seed log",
      manifest: { base: { artifact: base, revision: Revision.parse(4) }, files: [] },
    },
  });
  expect(answer).toMatchObject({ ok: false, error: { error: "not-found" } });
  expect(asked).toEqual(["offerBase caller 4", "offerBase caller 4"]);
  expect(readStoredRevision(context.storage.sql, 1)).toBeUndefined();
});

test("a first advance whose migration failed follows the channel to a corrected release", async () => {
  created(5);
  outcomes = ["failed", "failed", "applied"];
  // The first serve moves to the revision 1 recorded, and its migration fails there.
  await settleBase(context);
  expect(pendingOf()).toMatchObject({ revision: 5, reason: "migration-failed" });
  expect(asked).toEqual(["offerBase platform 5", "migrate 0 0000_seeds"]);
  // The channel is asked, still points at 5, and 5 is not tried again.
  asked = [];
  targets = [5];
  await settleBase(context);
  expect(asked).toEqual(["releaseTarget stable"]);
  // Revision 6, released, fails as well; a channel that then does not answer reruns neither.
  asked = [];
  targets = [6];
  later();
  await settleBase(context);
  expect(pendingOf()).toMatchObject({ revision: 6, reason: "migration-failed" });
  asked = [];
  targets = [undefined];
  later();
  await settleBase(context);
  expect(asked).toEqual(["releaseTarget stable"]);
  expect(pendingOf()).toMatchObject({ revision: 6 });
  // Once a corrected revision 7 is released, the next resolution moves there.
  asked = [];
  targets = [7];
  later();
  await settleBase(context);
  expect(asked).toEqual([
    "releaseTarget stable",
    "offerBase platform 7",
    "migrate 0 0000_seeds",
    "releaseTarget stable",
  ]);
  expect(readBaseServing(context.storage.sql)).toEqual({
    serving: Revision.parse(7),
    pending: undefined,
  });
  expect(moves().map(({ refs }) => JSON.parse(refs))).toEqual([
    { revision: 1, to: 7, cause: "release" },
  ]);
});

test("a migration the fence shut out is retried, not blocked as another lineage", async () => {
  following();
  targets = [5];
  outcomes = ["fenced", "applied"];
  await settleBase(context);
  expect(pendingOf()).toMatchObject({ revision: 5, reason: "retrying" });
  expect(blockedFacts()).toEqual([]);
  // The claim was freed, and the next resolution applies the file at the same position.
  later();
  asked = [];
  await settleBase(context);
  expect(asked).toContain("migrate 0 0000_seeds");
  expect(readBaseServing(context.storage.sql)).toEqual({
    serving: Revision.parse(5),
    pending: undefined,
  });
});

test("a position claimed while the channel is asked again stops the switch", async () => {
  following();
  targets = [5];
  let asks = 0;
  meanwhile = () => {
    // The recheck before the switch: a publish claims the next position meanwhile.
    if (++asks === 2)
      claimPosition(
        context.storage.sql,
        1,
        "0001_more",
        Digest.parse(`sha256:${"e".repeat(64)}`),
        "1-other",
        at,
        undefined,
      );
  };
  await settleBase(context);
  expect(asks).toBe(2);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(4));
  expect(moves()).toEqual([]);
});

test("a blocked release is tried again once the channel came back to the revision served", async () => {
  following();
  targets = [5];
  outcomes = ["failed", "applied"];
  await settleBase(context);
  expect(pendingOf()).toMatchObject({ revision: 5, reason: "migration-failed" });
  // Moved back to 4: the blocked target is cleared.
  targets = [4];
  later();
  await settleBase(context);
  expect(pendingOf()).toBeUndefined();
  // 5 released again is tried again, and applies.
  targets = [5];
  later();
  asked = [];
  await settleBase(context);
  expect(asked).toContain("migrate 0 0000_seeds");
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(5));
});

test("an instance whose channel moved just after its switch follows it at the next resolution", async () => {
  following();
  // 5 at the resolution and at the recheck; released 6 lands right after the switch.
  targets = [5, 5, 6];
  await settleBase(context);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(5));
  // Within the minute the instance keeps serving what the channel has left.
  asked = [];
  await settleBase(context);
  expect(asked).toEqual([]);
  later();
  await settleBase(context);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(6));
  expect(moves().map(({ refs }) => JSON.parse(refs).to)).toEqual([5, 6]);
  // The instance's revision stays 1, so each notice names the base revision it serves now.
  expect(notices).toEqual([
    { type: "published", revision: 1, base: { artifact: base, revision: 5 } },
    { type: "published", revision: 1, base: { artifact: base, revision: 6 } },
  ]);
});

test("a based create whose same-key retry committed during its base recheck answers that create", async () => {
  const caller: ActorCaller = {
    actor: owner,
    credential: { kind: "service-token" },
  } as unknown as ActorCaller;
  const input = {
    id: instance,
    request: {
      title: "Seed log",
      requestKey: "seed-log-1",
      manifest: { base: { artifact: base, revision: Revision.parse(4) }, files: [] },
    },
  };
  let rechecks = 0;
  let retried: Awaited<ReturnType<typeof create>> | undefined;
  meanwhile = async () => {
    // The first attempt's recheck: its retry with the same key runs whole, then the grant is gone.
    if (++rechecks !== 2) return;
    retried = await create(context, caller, input);
  };
  grants = [true, true, true, false];
  const answer = await create(context, caller, input);
  expect(retried).toMatchObject({ ok: true });
  expect(answer).toMatchObject({ ok: true });
  expect(readStoredRevision(context.storage.sql, 1)).toBeDefined();
});

test("a position claimed while the channel is asked again stops a move back to a base with no database", async () => {
  following();
  targets = [5];
  await settleBase(context);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(5));
  // The channel moves back to 4, which declares no database; a publish claims a position as it is
  // asked again before the switch.
  later();
  targets = [4];
  let asks = 0;
  meanwhile = () => {
    if (++asks === 2)
      claimPosition(
        context.storage.sql,
        1,
        "0001_more",
        Digest.parse(`sha256:${"e".repeat(64)}`),
        "1-other",
        at,
        undefined,
      );
  };
  await settleBase(context);
  expect(asks).toBe(2);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(5));
  expect(moves().map(({ refs }) => JSON.parse(refs).to)).toEqual([5]);
});

/** A divergence recorded at position 1, as reconciliation records it; only an owner clears it. */
function diverged() {
  const sql = context.storage.sql;
  const digest = Digest.parse(`sha256:${"e".repeat(64)}`);
  claimPosition(sql, 1, "0001_more", digest, "1-other", at, undefined);
  expect(recordDivergence(sql, 1, "1-other", "null", at)).toBe(true);
}

test("a recorded divergence holds a move to a base with a database, not to one without", async () => {
  following();
  targets = [5];
  await settleBase(context);
  diverged();
  // Back to 4, which declares no database and so applies nothing at the diverged position.
  later();
  targets = [4];
  await settleBase(context);
  expect(readBaseServing(context.storage.sql)).toEqual({
    serving: Revision.parse(4),
    pending: undefined,
  });
  // Forward to 6, which declares one: it waits for the repair.
  later();
  targets = [6];
  await settleBase(context);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(4));
  expect(pendingOf()).toMatchObject({ revision: 6, reason: "retrying" });
  expect(moves().map(({ refs }) => JSON.parse(refs).to)).toEqual([5, 4]);
});

test("a never-served instance with a recorded divergence serves a base with no database", async () => {
  created(4);
  diverged();
  await settleBase(context);
  expect(readBaseServing(context.storage.sql)).toEqual({
    serving: Revision.parse(4),
    pending: undefined,
  });
  expect(moves().map(({ refs }) => JSON.parse(refs))).toEqual([
    { revision: 1, to: 4, cause: "create" },
  ]);
});

test("a based create whose same-key retry committed during its first base resolution answers that create", async () => {
  const caller: ActorCaller = {
    actor: owner,
    credential: { kind: "service-token" },
  } as unknown as ActorCaller;
  const input = {
    id: instance,
    request: {
      title: "Seed log",
      requestKey: "seed-log-1",
      manifest: { base: { artifact: base, revision: Revision.parse(4) }, files: [] },
    },
  };
  let asks = 0;
  let retried: Awaited<ReturnType<typeof create>> | undefined;
  meanwhile = async () => {
    // The first attempt's first resolution: its retry with the same key runs whole, then the grant
    // is gone.
    if (++asks !== 1) return;
    retried = await create(context, caller, input);
  };
  grants = [true, true, false];
  const answer = await create(context, caller, input);
  expect(retried).toMatchObject({ ok: true });
  expect(answer).toMatchObject({ ok: true });
  expect(asked).toEqual(["offerBase caller 4", "offerBase caller 4", "offerBase caller 4"]);
  expect(readStoredRevision(context.storage.sql, 1)).toBeDefined();
});

/** Base revision 8: a released app whose one file is its cover, named as its preview. */
async function coverRelease() {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 8]);
  const file = {
    path: "cover.png",
    digest: await sha256(bytes),
    size: bytes.byteLength,
    type: "image/png",
  };
  const cover = { revision: 8, bytes, file, manifest: { files: [file], preview: file.path } };
  revisions.set(8, cover as unknown as Released);
  return cover;
}

const creator: ActorCaller = {
  actor: owner,
  credential: { kind: "service-token" },
} as unknown as ActorCaller;

const createOn = (revision: number) =>
  create(context, creator, {
    id: instance,
    request: {
      title: "Seed log",
      manifest: { base: { artifact: base, revision: Revision.parse(revision) }, files: [] },
    },
  });

test("an instance created and never served shows its base's preview, without an advance", async () => {
  const cover = await coverRelease();
  expect(await createOn(8)).toMatchObject({ ok: true });
  const read = readPreview(context, creator);
  expect(read).toMatchObject({ ok: true, value: { info: { digest: cover.file.digest } } });
  expect(read.ok && [...read.value.bytes]).toEqual([...cover.bytes]);
  // The read moved nothing: no base revision is served or held, and no move was recorded.
  expect(readBaseServing(context.storage.sql).serving).toBeUndefined();
  expect(db.query("SELECT count(*) AS n FROM base_moves").get()).toEqual({ n: 0 });
  expect(db.query("SELECT count(*) AS n FROM base_revisions").get()).toEqual({ n: 0 });
  // The copy is the base's: not the instance's own for a publish, and kept by the cleanup.
  expect(ownsDigest(context.storage.sql, cover.file.digest)).toBe(false);
  expect(selectUnlistedBefore(context.storage.sql, "9999-01-01T00:00:00.000Z")).toEqual([]);
  // The first serve advances over the same cover.
  await settleBase(context);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(8));
  expect(readPreview(context, creator)).toMatchObject({
    ok: true,
    value: { info: { digest: cover.file.digest } },
  });
});

test("an instance of a base with no preview has none before its first serve", async () => {
  expect(await createOn(4)).toMatchObject({ ok: true });
  expect(readPreview(context, creator)).toMatchObject({ ok: false, error: { error: "not-found" } });
  expect(db.query("SELECT count(*) AS n FROM base_previews").get()).toEqual({ n: 0 });
});

test("a based create whose base does not send its cover still creates, coverless until its first serve", async () => {
  const cover = await coverRelease();
  const sends = baseObject.baseBytes;
  for (const failing of [
    async () => {
      throw new Error("the base is away");
    },
    async () => [],
    async () => [{ digest: cover.file.digest, bytes: new Uint8Array([1, 2, 3]) }],
  ]) {
    db = new Database(":memory:");
    for (const migration of migrations) db.run(migration);
    (context.storage as unknown as { sql: unknown }).sql = sqlOf(db);
    (context.storage as unknown as { transactionSync: unknown }).transactionSync = <T>(
      run: () => T,
    ): T => db.transaction(run)();
    baseObject.baseBytes = failing as typeof baseObject.baseBytes;
    try {
      expect(await createOn(8)).toMatchObject({ ok: true });
      expect(readPreview(context, creator)).toMatchObject({
        ok: false,
        error: { error: "not-found" },
      });
      expect(db.query("SELECT count(*) AS n FROM base_previews").get()).toEqual({ n: 0 });
    } finally {
      baseObject.baseBytes = sends;
    }
    // The first serve copies the base revision, cover included.
    await settleBase(context);
    expect(readPreview(context, creator)).toMatchObject({
      ok: true,
      value: { info: { digest: cover.file.digest } },
    });
  }
});

/** A base revision whose one file is its cover, `fill` its bytes, asking to list within `listing`. */
async function listedRelease(revision: number, fill: number, listing: { property?: string[] }) {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, fill]);
  const file = {
    path: "cover.png",
    digest: await sha256(bytes),
    size: bytes.byteLength,
    type: "image/png",
  };
  const manifest = { files: [file], preview: file.path, listing };
  revisions.set(revision, { revision, bytes, file, manifest } as unknown as Released);
  return file.digest;
}

/** The directory's listing index, keeping each display row the instance delivers. */
function listingIndex() {
  const rows: ListedDisplay[] = [];
  const directory = {
    applyListing: async (display: ListedDisplay) => {
      rows.push(display);
    },
  } as unknown as Parameters<typeof deliverListing>[1];
  const deliver = async () => {
    const before = rows.length;
    await deliverListing(context.storage, directory);
    return rows.length > before ? rows.at(-1) : undefined;
  };
  return { deliver };
}

test("a base move re-sends the display row under the same head: first serve and a release each bring the served cover and listing", async () => {
  let woken = 0;
  (context as { wake: () => Promise<void> }).wake = async () => {
    woken++;
  };
  const first = await listedRelease(9, 9, {});
  const second = await listedRelease(10, 10, { property: ["project=apollo"] });
  // Created coverless (the create could not copy it), and never served: no cover, no request.
  created(9);
  const { deliver } = listingIndex();
  expect(await deliver()).toMatchObject({ revision: 1, preview: null, listing: null, served: 0 });
  expect(hasPendingDelivery(context.storage)).toBe(false);
  // The first serve moves to base revision 9: the same head, delivered again with what it serves.
  targets = [9];
  await settleBase(context);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(9));
  expect(woken).toBe(1);
  expect(hasPendingDelivery(context.storage)).toBe(true);
  expect(await deliver()).toMatchObject({ revision: 1, preview: first, listing: [], served: 1 });
  expect(await deliver()).toBeUndefined();
  // The channel moves to 10, with another cover and scope; the follower's next request moves it.
  later();
  targets = [10];
  await settleBase(context);
  expect(readBaseServing(context.storage.sql).serving).toBe(Revision.parse(10));
  expect(woken).toBe(2);
  expect(await deliver()).toMatchObject({
    revision: 1,
    preview: second,
    listing: ["project=apollo"],
    served: 2,
  });
  expect(hasPendingDelivery(context.storage)).toBe(false);
});

test("an instance whose row was delivered before the served marker re-sends it once", async () => {
  following();
  const { deliver } = listingIndex();
  // An object from before the column recorded its row at this head with no move.
  recordListingDelivery(context.storage.sql, 0, Revision.parse(1), 0);
  expect(hasPendingDelivery(context.storage)).toBe(true);
  expect(await deliver()).toMatchObject({ revision: 1, served: 1 });
  expect(hasPendingDelivery(context.storage)).toBe(false);
});
