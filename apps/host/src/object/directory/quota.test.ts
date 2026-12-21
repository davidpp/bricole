import { expect, test } from "bun:test";
import { charge, deploymentQuota, workspaceQuota } from "./quota";

function workspace() {
  const rows = new Map<string, unknown>();
  return {
    kv: {
      get: (key: string) => rows.get(key),
      put: (key: string, value: unknown) => rows.set(key, value),
      delete: (key: string) => rows.delete(key),
    },
    transactionSync: <T>(run: () => T) => run(),
  } as unknown as DurableObjectStorage;
}

const defaults = { creates: 1, publishes: 2, uploadBytes: 10 };
const december = new Date("2026-12-31T23:59:59.999Z");
const january = new Date("2027-01-01T00:00:00.000Z");

test("a refusal spends nothing, and a new UTC month starts with fresh allowances", () => {
  const store = workspace();
  const use = (kind: "create" | "publish" | "upload", bytes: number) =>
    charge(store.kv, defaults, { kind, bytes }, december);
  expect(use("upload", 6)).toBeUndefined();
  expect(use("create", 5)?.message).toContain("uploadBytes");
  expect(use("create", 4)).toBeUndefined();
  expect(use("create", 0)?.message).toContain("creates");
  expect(use("publish", 1)?.message).toContain(january.toISOString());
  expect(use("publish", 0)).toBeUndefined();
  expect(use("publish", 0)).toBeUndefined();
  expect(use("publish", 0)?.message).toContain("publishes");
  expect(workspaceQuota(store, defaults, undefined, december)).toMatchObject({
    used: defaults,
    month: "2026-12",
    resetsAt: january.toISOString(),
  });
  expect(workspaceQuota(store, defaults, undefined, january)).toMatchObject({
    used: { creates: 0, publishes: 0, uploadBytes: 0 },
    month: "2027-01",
  });
  expect(charge(store.kv, defaults, { kind: "create", bytes: 10 }, january)).toBeUndefined();
});

test("raising, lowering and removing a workspace override preserve usage, even when unlimited", () => {
  const store = workspace();
  const unlimited = deploymentQuota(undefined);
  const use = (kind: "create" | "publish", bytes: number) =>
    charge(store.kv, defaults, { kind, bytes }, december);
  expect(workspaceQuota(store, defaults, unlimited, december).source).toBe("workspace");
  expect(use("create", 50)).toBeUndefined();
  expect(use("create", 10)).toBeUndefined();
  expect(workspaceQuota(store, defaults, null, december)).toMatchObject({
    source: "deployment",
    limits: defaults,
    used: { creates: 2, publishes: 0, uploadBytes: 60 },
  });
  expect(use("create", 0)?.message).toContain("creates");
  expect(use("publish", 0)).toBeUndefined();
  workspaceQuota(store, defaults, { ...defaults, creates: 3, publishes: 0 }, december);
  expect(use("create", 0)).toBeUndefined();
  expect(use("publish", 0)?.message).toContain("publishes");
  expect(workspaceQuota(store, defaults, undefined, january).limits.publishes).toBe(0);
});

test("invalid quotas and damaged usage never silently restore capacity", () => {
  const store = workspace();
  for (const bad of ["", "null", "{}", JSON.stringify({ ...defaults, creates: -1 })])
    expect(() => deploymentQuota(bad)).toThrow();
  store.kv.put("quota:usage", { month: "2026-12", used: {} });
  expect(() => charge(store.kv, defaults, { kind: "create", bytes: 0 }, december)).toThrow();
});
