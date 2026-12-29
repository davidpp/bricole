import { Database } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { ActorId, ArtifactId, type Digest } from "@bricole/protocol";
import type { ObjectContext } from "./context";
import type { ActorCaller } from "./rpc";
import { uploadBlobPart } from "./operations/blob-part";
import { create } from "./operations/create";
import { bundleStore, sha256 } from "./operations/stored-bundles";
import { migrations } from "./storage/migrate";

// A file sent in parts, on SQLite against the artifact schema, with limits of a few bytes.

const callerOf = (letter: string) =>
  ({
    actor: ActorId.parse(`act_${letter.repeat(26)}`),
    credential: { kind: "service-token" },
  }) as unknown as ActorCaller;
const owner = callerOf("a");
const stranger = callerOf("b");
const file = new TextEncoder().encode("0123456789");
let digest: Digest;
let db: Database;
let context: ObjectContext;
let charged: unknown[];

/** The Workers runtime's hashing stream, which Bun does not have. */
class DigestStream extends WritableStream<Uint8Array> {
  readonly digest: Promise<ArrayBuffer>;
  constructor() {
    const hash = new Bun.CryptoHasher("sha256");
    const done = Promise.withResolvers<ArrayBuffer>();
    super({
      write: (chunk) => void hash.update(chunk),
      close: () => done.resolve(new Uint8Array(hash.digest()).buffer),
    });
    this.digest = done.promise;
  }
}

beforeAll(() => {
  Object.defineProperty(crypto, "DigestStream", { value: DigestStream, configurable: true });
});
afterAll(() => {
  Reflect.deleteProperty(crypto, "DigestStream");
});

/** Bun's SQLite behind the slice of SqlStorage the operations call. */
const sqlOf = (database: Database) => ({
  exec(query: string, ...bindings: (string | number | null | ArrayBuffer)[]) {
    const bound = bindings.map((value) =>
      value instanceof ArrayBuffer ? new Uint8Array(value) : value,
    );
    const rows = (database.query(query).all(...bound) as Record<string, unknown>[]).map((found) =>
      Object.fromEntries(
        Object.entries(found).map(([key, value]) => [
          key,
          value instanceof Uint8Array ? value.slice().buffer : value,
        ]),
      ),
    );
    let row = 0;
    return {
      rowsWritten: rows.length,
      toArray: () => rows,
      [Symbol.iterator]: () => rows[Symbol.iterator](),
      next: () =>
        row < rows.length ? { done: false, value: rows[row++] } : { done: true, value: undefined },
      one: () => rows[0],
    };
  },
});

beforeEach(async () => {
  digest = await sha256(file);
  db = new Database(":memory:");
  for (const migration of migrations) db.run(migration);
  charged = [];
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
    env: { LIMITS: '{"publish":{"fileBytes":4,"largeFileBytes":12}}' },
    runtime: {},
    directory: {
      named: async (ids: readonly ActorId[]) =>
        ids.map((id) => ({ id, label: "Mara Quill", kind: "person" })),
      admitWrite: async (write: unknown) => {
        charged.push(write);
      },
    },
    notify: async () => undefined,
    wake: async () => undefined,
  } as unknown as ObjectContext;
  const made = await create(context, owner, {
    id: ArtifactId.parse(`art_${"i".repeat(26)}`),
    request: { title: "Seed film", manifest: { files: [] } },
  });
  expect(made.ok).toBe(true);
});

const send = (offset: number, bytes = file.slice(offset, offset + 4), caller = owner) =>
  uploadBlobPart(context, caller, { digest, size: file.byteLength, offset, bytes });
const stored = (state: string, received: number) => ({
  ok: true as const,
  value: { stored: state, received },
});

test("parts in order make the file, and nothing reads it before the last", async () => {
  const store = bundleStore(context.storage.sql);
  expect(await send(0)).toMatchObject(stored("partly", 4));
  expect(await send(4)).toMatchObject(stored("partly", 8));
  expect(store.has(digest)).toBe(false);
  expect(store.get(digest)).toBeUndefined();
  expect(await send(8)).toMatchObject(stored("now", 10));
  expect(store.get(digest)).toEqual(file);
  expect(await send(0)).toMatchObject(stored("already", 10));
});

test("a part out of place is not stored, and the answer says where to go on", async () => {
  expect(await send(4)).toMatchObject(stored("partly", 0));
  await send(0);
  expect(await send(0)).toMatchObject(stored("partly", 4));
  expect(await send(8)).toMatchObject(stored("partly", 4));
});

test("parts that hash to something else are refused and dropped", async () => {
  await send(0, new Uint8Array(4));
  await send(4);
  expect(await send(8)).toMatchObject({ ok: false, error: { error: "invalid-request" } });
  expect(await send(4)).toMatchObject(stored("partly", 0));
});

test("a file over the limit, a short middle part and another size are refused", async () => {
  expect(
    await uploadBlobPart(context, owner, { digest, size: 13, offset: 0, bytes: file.slice(0, 4) }),
  ).toMatchObject({ ok: false, error: { error: "too-large" } });
  expect(await send(0, file.slice(0, 2))).toMatchObject({
    ok: false,
    error: { error: "invalid-request" },
  });
  await send(0);
  expect(
    await uploadBlobPart(context, owner, { digest, size: 11, offset: 4, bytes: file.slice(4, 8) }),
  ).toMatchObject({ ok: false, error: { error: "invalid-request" } });
});

test("a caller who cannot publish learns nothing of what is stored", async () => {
  await send(0);
  const refused = await send(4, undefined, stranger);
  expect(refused.ok).toBe(false);
  expect(JSON.stringify(refused)).not.toContain("received");
});

test("a managed workspace is charged once for each part stored", async () => {
  Object.assign(context.env, { MANAGED_HOST_ID: "fictional" });
  await send(0);
  await send(0);
  await send(4);
  await send(8);
  await send(8);
  expect(charged).toEqual([4, 4, 2].map((bytes) => ({ kind: "upload", bytes })));
});
