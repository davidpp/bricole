import { expect, test } from "bun:test";
import { originalOAuth, partitionOAuth } from "./partition";

const a = "a".repeat(24);
const b = "b".repeat(24);

function namespace() {
  const values = new Map<string, string>();
  const calls: unknown[][] = [];
  const item = (name: string) => ({
    value: values.get(name) ?? null,
    metadata: null,
    cacheStatus: null,
  });
  const kv = {
    async get(key: string | string[], options: unknown) {
      expect(this).toBe(kv);
      calls.push(["get", key, options]);
      if (typeof key === "string") return values.get(key) ?? null;
      return new Map(key.map((name) => [name, values.get(name) ?? null]));
    },
    async getWithMetadata(key: string | string[], options: unknown) {
      expect(this).toBe(kv);
      calls.push(["getWithMetadata", key, options]);
      if (typeof key === "string") return item(key);
      return new Map(key.map((name) => [name, item(name)]));
    },
    async put(key: string, value: string, options: unknown) {
      calls.push(["put", key, options]);
      values.set(key, value);
    },
    async delete(key: string) {
      values.delete(key);
    },
    async list(options: KVNamespaceListOptions) {
      calls.push(["list", options]);
      const keys = [...values.keys()]
        .filter((name) => name.startsWith(options.prefix ?? ""))
        .map((name) => ({ name, expiration: 123, metadata: { kind: "code" } }));
      return { list_complete: false, cursor: "next", keys, cacheStatus: "HIT" };
    },
  };
  const binding = kv as unknown as KVNamespace;
  return {
    values,
    calls,
    binding,
    one: partitionOAuth(binding, a),
    two: partitionOAuth(binding, b),
  };
}

test("invalid host IDs and out-of-partition list keys fail closed", async () => {
  const { binding, one } = namespace();
  expect(() => partitionOAuth(binding, "")).toThrow();
  expect(() => partitionOAuth(binding, `${a}:client`)).toThrow();
  binding.list = async () => ({
    list_complete: true,
    keys: [{ name: `managed:${b}:client:1` }],
    cacheStatus: null,
  });
  await expect(one.list()).rejects.toThrow("Unexpected OAuth partition");
});

test("the same provider key on two hosts never falls through to the other or to a static host", async () => {
  const { values, calls, one, two } = namespace();
  const key = "client:cli";
  values.set(key, "static");
  expect(await one.get(key)).toBeNull();
  await one.put(key, "first", { expirationTtl: 600 });
  expect(calls.at(-1)).toEqual(["put", `managed:${a}:${key}`, { expirationTtl: 600 }]);
  expect(await two.get(key)).toBeNull();
  await two.put(key, "second");
  expect(await one.get(key, { type: "json" })).toBe("first");
  expect(calls.at(-1)).toEqual(["get", `managed:${a}:${key}`, { type: "json" }]);
  await one.delete(key);
  expect(await one.get(key)).toBeNull();
  expect(await two.get(key)).toBe("second");
  expect(values.get(key)).toBe("static");
});

test("the promoted original keeps its grants but cannot address or enumerate any managed key", async () => {
  const { binding, values, one } = namespace();
  const key = "grant:user:client";
  const managed = `managed:${a}:${key}`;
  values.set(key, "before promotion");
  await one.put(key, "managed");
  const original = originalOAuth(binding);
  expect(await original.get(key)).toBe("before promotion");
  expect((await original.list({ prefix: "grant:" })).keys.map((item) => item.name)).toEqual([key]);
  for (const prefix of ["", "man", "managed:", managed])
    await expect(original.list({ prefix })).rejects.toThrow();
  await expect(original.get(managed)).rejects.toThrow();
  await expect(original.getWithMetadata([key, managed])).rejects.toThrow();
  expect(() => original.put(managed, "replacement")).toThrow();
  expect(() => original.delete(managed)).toThrow();
  await original.delete(key);
  expect(await one.get(key)).toBe("managed");
});

test("listing scopes every page and returns provider names usable as keys without losing metadata", async () => {
  const { values, calls, one, two } = namespace();
  values.set("grant:user:static", "static");
  await two.put("grant:user:second", "second");
  await one.put("grant:user:first", "first");
  await one.put("token:user:first", "token");
  const page = await one.list({ prefix: "grant:user:", cursor: "previous", limit: 1 });
  expect(calls.at(-1)).toEqual([
    "list",
    { prefix: `managed:${a}:grant:user:`, cursor: "previous", limit: 1 },
  ]);
  expect(page).toEqual({
    list_complete: false,
    cursor: "next",
    cacheStatus: "HIT",
    keys: [{ name: "grant:user:first", expiration: 123, metadata: { kind: "code" } }],
  });
  for (const { name } of page.keys) {
    expect(await one.get(name)).toBe("first");
    await one.delete(name);
  }
  expect((await one.list()).keys.map(({ name }) => name)).toEqual(["token:user:first"]);
  expect((await two.list({ prefix: null })).keys.map(({ name }) => name)).toEqual([
    "grant:user:second",
  ]);
});

test("bulk reads and metadata lookups use only local keys and return unprefixed names", async () => {
  const { values, one, two } = namespace();
  values.set("token:static", "static");
  await one.put("token:1", "first");
  await two.put("token:2", "second");
  const keys = ["token:1", "token:2", "token:static"];
  expect(await one.get(keys, "text")).toEqual(
    new Map([
      ["token:1", "first"],
      ["token:2", null],
      ["token:static", null],
    ]),
  );
  expect((await two.getWithMetadata("token:1")).value).toBeNull();
  const records = await one.getWithMetadata(keys, { type: "text" });
  expect([...records].map(([key, entry]) => [key, entry.value])).toEqual([
    ["token:1", "first"],
    ["token:2", null],
    ["token:static", null],
  ]);
});
