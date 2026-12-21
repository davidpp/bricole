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

const defaults = { creates: 1, publishes: 2, uploadBytes: 10, appRuns: 2 };
const december = new Date("2026-12-31T23:59:59.999Z");
const january = new Date("2027-01-01T00:00:00.000Z");

test("a refusal spends nothing, and a new UTC month starts with fresh allowances", () => {
  const store = workspace();
  const use = (kind: "create" | "publish" | "upload" | "run", bytes: number) =>
    charge(store.kv, defaults, { kind, bytes }, december);
  expect(use("run", 0)).toBeUndefined();
  expect(use("run", 0)).toBeUndefined();
  expect(use("run", 0)?.message).toContain("appRuns");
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
    used: { creates: 0, publishes: 0, uploadBytes: 0, appRuns: 0 },
    month: "2027-01",
  });
  expect(charge(store.kv, defaults, { kind: "run", bytes: 0 }, january)).toBeUndefined();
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

test("a policy and a ledger saved before app runs existed read as uncapped and unused", () => {
  const store = workspace();
  const old = { creates: 5, publishes: 5, uploadBytes: 5 };
  store.kv.put("quota:override", old);
  store.kv.put("quota:usage", {
    month: "2026-12",
    used: { creates: 1, publishes: 0, uploadBytes: 2 },
  });
  expect(deploymentQuota(JSON.stringify(old)).appRuns).toBeNull();
  expect(workspaceQuota(store, defaults, undefined, december)).toMatchObject({
    source: "workspace",
    limits: { ...old, appRuns: null },
    used: { creates: 1, publishes: 0, uploadBytes: 2, appRuns: 0 },
  });
  expect(charge(store.kv, defaults, { kind: "run", bytes: 0 }, december)).toBeUndefined();
  expect(workspaceQuota(store, defaults, undefined, december).used).toEqual({
    creates: 1,
    publishes: 0,
    uploadBytes: 2,
    appRuns: 1,
  });
  workspaceQuota(store, defaults, { ...old, appRuns: 1 }, december);
  expect(charge(store.kv, defaults, { kind: "run", bytes: 0 }, december)?.message).toContain(
    "appRuns limit is 1",
  );
  for (const appRuns of [-1, 0.5, "1"])
    expect(() => workspaceQuota(store, defaults, { ...old, appRuns } as never, december)).toThrow();
});

test("older operator updates cannot clear a deployment or workspace run limit", () => {
  const store = workspace();
  const limits = { ...defaults, appRuns: 3 };
  const old = { creates: null, publishes: 7, uploadBytes: 0 };
  expect(workspaceQuota(store, limits, old).limits.appRuns).toBe(3);
  workspaceQuota(store, limits, { ...old, appRuns: 0 });
  expect(workspaceQuota(store, limits, old).limits.appRuns).toBe(0);
  expect(workspaceQuota(store, limits, { ...old, appRuns: null }).limits.appRuns).toBeNull();
});
