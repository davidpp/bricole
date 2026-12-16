import { expect, test } from "bun:test";
import { DatasetFailure, hostRows, readHostUse, type Fetcher, type HostScope } from "./index";
import { costCard as card } from "./cost-card";

// The host's read: both named namespaces are read whatever the traffic, objects join to
// every artifact the host has known, and a failed read is never a figure. Fictional recorded answers in the shapes Cloudflare gave
// live on November 30 and December 1; the live read itself is a manual step.

const artifacts = "cccccccccccccccccccccccccccccccc";
const directory = "dddddddddddddddddddddddddddddddd";
const host: HostScope = {
  account: "0123456789abcdef0123456789abcdef",
  script: "fictional-host",
  kv: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  artifacts,
  directory,
};
const span = { start: Date.UTC(2026, 10, 20), end: Date.UTC(2026, 10, 22) };
const objectA = "0".repeat(63) + "a";
const objectB = "0".repeat(63) + "b";
const stray = "0".repeat(63) + "f";
const directoryObject = "0".repeat(63) + "d";

const answer = (name: string, rows: unknown[]) => ({
  data: { viewer: { accounts: [{ [name]: rows }] } },
  errors: null,
});

const recorded: Readonly<Record<string, unknown>> = {
  workersInvocationsAdaptive: answer("workersInvocationsAdaptive", [
    { sum: { requests: 600_000, cpuTimeUs: 1_500_000_000 }, dimensions: { date: "2026-11-20" } },
    { sum: { requests: 400_000, cpuTimeUs: 500_000_000 }, dimensions: { date: "2026-11-21" } },
  ]),
  durableObjectsInvocationsAdaptiveGroups: answer("durableObjectsInvocationsAdaptiveGroups", [
    {
      sum: { requests: 400_000 },
      dimensions: { namespaceId: artifacts, objectId: objectA, type: "jsrpc" },
    },
    {
      sum: { requests: 200_000 },
      dimensions: { namespaceId: artifacts, objectId: objectA, type: "webSocketMessage" },
    },
    {
      sum: { requests: 100 },
      dimensions: { namespaceId: artifacts, objectId: objectB, type: "alarm" },
    },
    {
      sum: { requests: 7 },
      dimensions: { namespaceId: artifacts, objectId: stray, type: "jsrpc" },
    },
    {
      sum: { requests: 50_000 },
      dimensions: { namespaceId: directory, objectId: directoryObject, type: "jsrpc" },
    },
  ]),
  durableObjectsPeriodicGroups: answer("durableObjectsPeriodicGroups", [
    {
      sum: { cpuTime: 5_000_000, duration: 80_000, rowsRead: 1_000_000, rowsWritten: 300_000 },
      dimensions: { namespaceId: artifacts, objectId: objectA },
    },
    {
      sum: { cpuTime: 1_000, duration: 1, rowsRead: 10, rowsWritten: 2 },
      dimensions: { namespaceId: artifacts, objectId: objectB },
    },
    {
      sum: { cpuTime: 2_000_000, duration: 40_000, rowsRead: 500_000, rowsWritten: 100_000 },
      dimensions: { namespaceId: directory, objectId: directoryObject },
    },
  ]),
  durableObjectsSqlStorageGroups: answer("durableObjectsSqlStorageGroups", [
    { max: { storedBytes: 2e9 }, dimensions: { date: "2026-11-20", namespaceId: artifacts } },
  ]),
  kvOperationsAdaptiveGroups: answer("kvOperationsAdaptiveGroups", [
    { sum: { requests: 3_000 }, dimensions: { actionType: "read" } },
  ]),
  workersInvocationsByOwnerAndScriptGroups: answer("workersInvocationsByOwnerAndScriptGroups", [
    { uniq: { distinctDynamicWorkerCount: 4 }, dimensions: { date: "2026-11-20" } },
  ]),
};

/** Answers each request from `recorded`, with `override` in its place, keeping every body. */
function recorder(override: Readonly<Record<string, unknown>> = {}) {
  const bodies: string[] = [];
  const fetcher: Fetcher = async (_url, init) => {
    bodies.push((JSON.parse(init.body) as { query: string }).query);
    const name = Object.keys(recorded).find((key) => init.body.includes(`${key}(`))!;
    return { ok: true, status: 200, json: async () => override[name] ?? recorded[name] };
  };
  return { fetcher, bodies };
}

test("both namespaces are read by ID, and the DO totals are their objects summed", async () => {
  const { fetcher, bodies } = recorder();
  const use = await readHostUse(host, span, card, "cfat_FICTIONAL", fetcher);
  expect(bodies).toHaveLength(5);
  // Every object read is by namespace, not script: some calls carry scriptName __unknown__.
  for (const name of [
    "durableObjectsInvocationsAdaptiveGroups(",
    "durableObjectsPeriodicGroups(",
    "durableObjectsSqlStorageGroups(",
  ]) {
    const body = bodies.find((each) => each.includes(name))!;
    expect(body).toContain(`namespaceId_in: ["${artifacts}", "${directory}"]`);
    expect(body).not.toContain("scriptName");
  }
  const quantity = (price: string) => use.prices.find((row) => row.price === price)!.quantity;
  // 400,000 + 200,000 messages at 20:1 + 100 + 7 + 50,000.
  expect(quantity("do.requests")).toBe(460_107);
  expect(quantity("do.duration")).toBe(120_001);
  expect(quantity("do.rows-written")).toBe(400_002);
  expect(quantity("workers.requests")).toBe(1_000_000);
  expect(quantity("workers.cpu")).toBe(2_000_000);
  expect([...use.requestsByDay]).toEqual([
    ["2026-11-20", 600_000],
    ["2026-11-21", 400_000],
  ]);
  // Dynamic Workers are counted for the whole account, so they are not the host's to total.
  expect(bodies.some((body) => body.includes("workersInvocationsByOwnerAndScriptGroups("))).toBe(
    false,
  );
  expect(use.prices.some((row) => row.price.startsWith("dynamic."))).toBe(false);
  expect(use.directory).toMatchObject({ objects: 1, use: { requests: 50_000, duration: 40_000 } });
});

test("a quiet span still reads both namespaces' storage", async () => {
  const { fetcher, bodies } = recorder({
    workersInvocationsAdaptive: answer("workersInvocationsAdaptive", []),
    durableObjectsInvocationsAdaptiveGroups: answer("durableObjectsInvocationsAdaptiveGroups", []),
    durableObjectsPeriodicGroups: answer("durableObjectsPeriodicGroups", []),
  });
  const use = await readHostUse(host, span, card, "cfat_FICTIONAL", fetcher);
  expect(bodies.find((body) => body.includes("durableObjectsSqlStorageGroups("))).toContain(
    `namespaceId_in: ["${artifacts}", "${directory}"]`,
  );
  expect(use.prices.find((row) => row.price === "do.storage")!.quantity).toBeGreaterThan(0);
  expect(use.artifactObjects.size).toBe(0);
});

test("every artifact the host has known is a row, used or not, and the rest is unmapped", async () => {
  const { fetcher } = recorder();
  const use = await readHostUse(host, span, card, "cfat_FICTIONAL", fetcher);
  const rows = hostRows(
    [
      {
        artifact: "art_aaaaaaaaaaaaaaaaaaaaaaaaaa",
        objectId: objectA,
        title: "Busy",
        deleted: false,
      },
      { artifact: "art_bbbbbbbbbbbbbbbbbbbbbbbbbb", objectId: objectB, title: null, deleted: true },
      {
        artifact: "art_cccccccccccccccccccccccccc",
        objectId: "e".repeat(64),
        title: "Idle",
        deleted: true,
      },
    ],
    use.artifactObjects,
    card,
  );
  expect(rows.artifacts.map((row) => [row.id, row.title, row.deleted, row.usd > 0])).toEqual([
    ["art_aaaaaaaaaaaaaaaaaaaaaaaaaa", "Busy", false, true],
    ["art_bbbbbbbbbbbbbbbbbbbbbbbbbb", null, true, true],
    ["art_cccccccccccccccccccccccccc", "Idle", true, false],
  ]);
  expect(rows.artifacts[0]!.use).toEqual({
    requests: 410_000,
    cpuMs: 5_000,
    duration: 80_000,
    rowsRead: 1_000_000,
    rowsWritten: 300_000,
  });
  expect(rows.unmapped).toMatchObject({ objects: 1, use: { requests: 7 } });
  // Every object lands in exactly one place, so the rows add up to the Durable Object prices.
  const priced = ["do.requests", "do.duration", "do.rows-read", "do.rows-written"]
    .map((price) => use.prices.find((row) => row.price === price)!.usd!)
    .reduce((sum, usd) => sum + usd, 0);
  const shown =
    rows.artifacts.reduce((sum, row) => sum + row.usd, 0) + rows.unmapped.usd + use.directory.usd;
  expect(shown).toBeCloseTo(priced, 12);
});

test("one dataset refused fails the whole read, its message without the token", async () => {
  const token = "cfat_FICTIONALTOKEN0000";
  for (const failing of Object.keys(recorded).filter(
    (name) => name !== "workersInvocationsByOwnerAndScriptGroups",
  )) {
    const { fetcher } = recorder({
      [failing]: { data: null, errors: [{ message: `refused ${token}` }] },
    });
    const failure = await readHostUse(host, span, card, token, fetcher).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(DatasetFailure);
    expect((failure as DatasetFailure).dataset).toBe(failing);
    expect((failure as DatasetFailure).message).not.toContain(token);
  }
});

test("an answer that fails to decode names its dataset alone, whatever Cloudflare put in it", async () => {
  const marker = "cfat_UPSTREAM:MARKER";
  const { fetcher } = recorder({
    kvOperationsAdaptiveGroups: answer("kvOperationsAdaptiveGroups", [
      { sum: { requests: 1 }, dimensions: { actionType: marker } },
    ]),
  });
  const failure = (await readHostUse(host, span, card, "cfat_FICTIONAL", fetcher).catch(
    (error: unknown) => error,
  )) as DatasetFailure;
  expect(failure.dataset).toBe("kvOperationsAdaptiveGroups");
});
