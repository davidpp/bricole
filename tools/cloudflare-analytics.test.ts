import { expect, test } from "bun:test";
import {
  anyRead,
  costRows,
  datasets,
  days,
  priceUse,
  readCloudflare,
  readObjects,
  rowsOf,
  useRows,
  type KnownObject,
  type ObjectUse,
  type Reading,
  type Scope,
} from "@bricole/cloudflare-usage";
import { costCard as card } from "@bricole/cloudflare-usage/cost-card";
import { printable, renderCost, renderUse } from "./cloudflare-analytics";
import { quietFetch, readKnownObjects } from "./usage";

// The pricing arithmetic and the parsing of GraphQL answers: business logic over
// fictional recorded answers, in the shapes the Cloudflare documentation shows. The live read against the
// account is a manual step.

const span = { start: Date.UTC(2026, 10, 20), end: Date.UTC(2026, 10, 22) };
const scope: Scope = {
  account: "0123456789abcdef0123456789abcdef",
  script: "fictional-host",
  namespaces: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],
  kv: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
};

function answer(name: string, rows: unknown[]): unknown {
  return { data: { viewer: { accounts: [{ [name]: rows }] } }, errors: null };
}

/** Fictional recorded answers, one per dataset. */
const recorded: Readonly<Record<string, unknown>> = {
  workersInvocationsAdaptive: answer("workersInvocationsAdaptive", [
    { sum: { requests: 7_000_000, cpuTimeUs: 40_000_000_000 } },
  ]),
  // The type strings are fictional: the schema snapshot does not list them.
  durableObjectsInvocationsAdaptiveGroups: answer("durableObjectsInvocationsAdaptiveGroups", [
    { sum: { requests: 6_000_000 }, dimensions: { type: "rpc" } },
    { sum: { requests: 10_000_000 }, dimensions: { type: "webSocketMessage" } },
  ]),
  durableObjectsPeriodicGroups: answer("durableObjectsPeriodicGroups", [
    { sum: { duration: 128_000, rowsRead: 9_000_000, rowsWritten: 2_500_000 } },
  ]),
  durableObjectsSqlStorageGroups: answer("durableObjectsSqlStorageGroups", [
    { max: { storedBytes: 2e9 }, dimensions: { date: "2026-11-20", namespaceId: "a" } },
    { max: { storedBytes: 1e9 }, dimensions: { date: "2026-11-20", namespaceId: "a" } },
    { max: { storedBytes: 5e8 }, dimensions: { date: "2026-11-20", namespaceId: "d" } },
    { max: { storedBytes: 4e9 }, dimensions: { date: "2026-11-21", namespaceId: "a" } },
  ]),
  kvOperationsAdaptiveGroups: answer("kvOperationsAdaptiveGroups", [
    { sum: { requests: 3_000 }, dimensions: { actionType: "read" } },
    { sum: { requests: 40 }, dimensions: { actionType: "write" } },
    { sum: { requests: 2 }, dimensions: { actionType: "delete" } },
  ]),
  workersInvocationsByOwnerAndScriptGroups: {
    data: null,
    errors: [{ message: "unknown field 'date' on type 'Dimensions'" }],
  },
};

function read(name: string): Reading {
  const dataset = datasets.find((candidate) => candidate.name === name)!;
  try {
    const rows = rowsOf(recorded[name], name);
    const note = dataset.describe?.(rows);
    return { ok: true, quantities: dataset.read(rows, card), ...(note ? { note } : {}) };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

const readings = new Map(datasets.map((dataset) => [dataset.name, read(dataset.name)]));

test("a span is whole UTC days and names its first and last", () => {
  expect(days(span)).toEqual({ first: "2026-11-20", last: "2026-11-21" });
  expect(() => days({ start: span.start + 3_600_000, end: span.end })).toThrow("whole UTC days");
});

function quantities(name: string): Readonly<Record<string, number>> {
  const reading = readings.get(name)!;
  if (!reading.ok) throw new Error(reading.reason);
  return reading.quantities;
}

test("each dataset's answer becomes quantities in its price's unit", () => {
  // 40e9 µs is 40e6 CPU ms.
  expect(quantities("workersInvocationsAdaptive")).toEqual({
    "workers.requests": 7_000_000,
    "workers.cpu": 40_000_000,
  });
  // sum.duration is already memory-weighted GB-s.
  expect(quantities("durableObjectsPeriodicGroups")["do.duration"]).toBe(128_000);
  // 6M RPC invocations, and 10M hibernated WebSocket messages at 20:1.
  expect(quantities("durableObjectsInvocationsAdaptiveGroups")["do.requests"]).toBe(6_500_000);
  // Each namespace's daily max, summed and held all day: (2 + 0.5) GB and then 4 GB, 24 hours each.
  expect(quantities("durableObjectsSqlStorageGroups")["do.storage"]).toBeCloseTo(156 / 730, 12);
  expect(quantities("kvOperationsAdaptiveGroups")).toEqual({
    "kv.reads": 3_000,
    "kv.writes": 40,
    "kv.deletes": 2,
    "kv.lists": 0,
  });
});

test("an errors array, a missing account or a full page is refused, never zero", () => {
  expect(() => rowsOf(recorded["workersInvocationsByOwnerAndScriptGroups"], "x")).toThrow(
    "unknown field 'date'",
  );
  expect(() => rowsOf({ data: null }, "x")).toThrow("no account");
  const full = Array.from({ length: 10_000 }, () => ({ sum: { requests: 1 } }));
  expect(() => rowsOf(answer("x", full), "x")).toThrow("limit");
  expect(() =>
    datasets[0]!.read(rowsOf(answer("x", [{ sum: { requests: null } }]), "x"), card),
  ).toThrow("no number");
});

test("each measured price is priced at its overage rate, with its caveats", () => {
  const rows = costRows(readings, card);
  const row = (price: string) => rows.find((candidate) => candidate.price === price)!;
  expect(row("workers.requests")).toMatchObject({ quantity: 7_000_000, unit: "request" });
  expect(row("workers.requests").usd).toBeCloseTo(2.1, 12);
  expect(row("workers.cpu")).toMatchObject({ quantity: 40_000_000 });
  expect(row("workers.cpu").usd).toBeCloseTo(0.8, 12);
  // 6M RPC requests and 10M WebSocket messages at 20:1.
  expect(row("do.requests").quantity).toBe(6_500_000);
  // The invocation types seen are shown, so a live run shows which strings were taken at 20:1.
  expect(row("do.requests").note).toContain("webSocketMessage 10000000 at 20:1");
  expect(row("kv.reads").quantity).toBe(3_000);
});

test("a dataset not read shows as not read, never zero", () => {
  const rows = costRows(readings, card);
  const workerDays = rows.find((row) => row.price === "dynamic.worker-days")!;
  expect(workerDays).toMatchObject({ quantity: undefined, usd: undefined });
  expect(workerDays.note).toContain("unknown field 'date'");
  const text = renderCost(rows, span, scope);
  expect(text).toContain("not read");
  expect(text).toContain("Total: partial");
  expect(text).toContain("sampled estimates");
  expect(text).toContain("only the invoice is ground truth");
});

test("with no dataset read the total is unavailable, never $0", () => {
  const failed = new Map(
    datasets.map((dataset): [string, Reading] => [dataset.name, { ok: false, reason: "403" }]),
  );
  const rows = costRows(failed, card);
  expect(anyRead(rows)).toBe(false);
  const text = renderCost(rows, span, scope);
  expect(text).toContain("Total: unavailable");
  expect(text).not.toContain("$0.000000");
  expect(anyRead(costRows(readings, card))).toBe(true);
});

test("the token goes only in the Authorization header, and one failing dataset leaves the rest", async () => {
  const token = "cfat_FICTIONALTOKEN0000";
  const seen: { url: string; body: string; authorization: string | null; verbose: unknown }[] = [];
  const fetcher = (async (url: string, init: RequestInit & { verbose?: boolean }) => {
    const body = String(init.body);
    seen.push({
      url,
      body,
      authorization: new Headers(init.headers).get("Authorization"),
      verbose: init.verbose,
    });
    const name = datasets.find((dataset) => body.includes(`${dataset.name}(`))!.name;
    if (name === "kvOperationsAdaptiveGroups")
      return Response.json({ data: null, errors: [{ message: `bad token ${token}` }] });
    return Response.json(recorded[name]);
  }) as typeof fetch;
  const result = await readCloudflare(scope, span, card, token, fetcher);
  expect(seen).toHaveLength(datasets.length);
  for (const request of seen) {
    expect(request.url).not.toContain(token);
    expect(request.body).not.toContain(token);
    expect(request.authorization).toBe(`Bearer ${token}`);
  }
  expect(result.get("workersInvocationsAdaptive")!.ok).toBe(true);
  const kv = result.get("kvOperationsAdaptiveGroups")!;
  expect(kv.ok).toBe(false);
  expect(JSON.stringify(kv)).not.toContain(token);
  // The namespace filter is written into the DO queries.
  expect(seen[1]!.body).toContain("namespaceId_in");
});

// ---- Per artifact ----------------------------------------------------------------

const artifactNamespace = "cccccccccccccccccccccccccccccccc";
const directoryNamespace = "dddddddddddddddddddddddddddddddd";
const objectA = "0".repeat(63) + "a";
const objectB = "0".repeat(63) + "b";
const objectStray = "0".repeat(63) + "f";
const objectDirectory = "0".repeat(63) + "d";

/**
 * Fictional per-object answers, in the shape the live query of November 30 answered, plus the
 * two fields it did not read: dimensions.type beside objectId, and sum.rowsRead.
 */
const perObject: Readonly<Record<string, Record<string, unknown>>> = {
  [artifactNamespace]: {
    durableObjectsInvocationsAdaptiveGroups: answer("durableObjectsInvocationsAdaptiveGroups", [
      { sum: { requests: 2_000 }, dimensions: { objectId: objectA, type: "rpc" } },
      { sum: { requests: 400 }, dimensions: { objectId: objectA, type: "webSocketMessage" } },
      { sum: { requests: 50 }, dimensions: { objectId: objectB, type: "fetch" } },
      { sum: { requests: 7 }, dimensions: { objectId: objectStray, type: "rpc" } },
    ]),
    durableObjectsPeriodicGroups: answer("durableObjectsPeriodicGroups", [
      {
        sum: { cpuTime: 3_800_000, duration: 17.4, rowsRead: 5_000, rowsWritten: 945 },
        dimensions: { objectId: objectA },
      },
      {
        sum: { cpuTime: 120_000, duration: 1.5, rowsRead: 80, rowsWritten: 0 },
        dimensions: { objectId: objectB },
      },
      {
        sum: { cpuTime: 9_000, duration: 0.25, rowsRead: 3, rowsWritten: 1 },
        dimensions: { objectId: objectStray },
      },
    ]),
  },
  [directoryNamespace]: {
    durableObjectsInvocationsAdaptiveGroups: answer("durableObjectsInvocationsAdaptiveGroups", [
      { sum: { requests: 900 }, dimensions: { objectId: objectDirectory, type: "rpc" } },
    ]),
    durableObjectsPeriodicGroups: answer("durableObjectsPeriodicGroups", [
      {
        sum: { cpuTime: 500_000, duration: 4, rowsRead: 20_000, rowsWritten: 300 },
        dimensions: { objectId: objectDirectory },
      },
    ]),
  },
};

function sumUse(uses: Iterable<ObjectUse>): ObjectUse {
  let total: ObjectUse = { requests: 0, cpuMs: 0, duration: 0, rowsRead: 0, rowsWritten: 0 };
  for (const use of uses)
    total = {
      requests: total.requests + use.requests,
      cpuMs: total.cpuMs + use.cpuMs,
      duration: total.duration + use.duration,
      rowsRead: total.rowsRead + use.rowsRead,
      rowsWritten: total.rowsWritten + use.rowsWritten,
    };
  return total;
}

function knownEntry(n: string): KnownObject {
  return { artifact: `art_${n.repeat(26)}`, objectId: n.repeat(64), title: n, deleted: false };
}

const known: KnownObject[] = [
  { artifact: "art_fictionalA", objectId: objectA, title: "Ada's garden plan", deleted: false },
  { artifact: "art_fictionalB", objectId: objectB, title: null, deleted: true },
  { artifact: "art_fictionalC", objectId: "0".repeat(63) + "c", title: "Unused", deleted: false },
];

function objectFetcher(
  seen: { body: string; authorization: string | null; verbose: unknown }[] = [],
) {
  return (async (_url: string, init: RequestInit & { verbose?: boolean }) => {
    const body = String(init.body);
    seen.push({
      body,
      authorization: new Headers(init.headers).get("Authorization"),
      verbose: init.verbose,
    });
    const { variables } = JSON.parse(body) as { variables: { namespace: string } };
    const name = Object.keys(perObject[variables.namespace]!).find((n) => body.includes(`${n}(`))!;
    return Response.json(perObject[variables.namespace]![name]);
  }) as typeof fetch;
}

test("each object's use is read per namespace, WebSocket messages at 20:1 and CPU from microseconds", async () => {
  const token = "cfat_FICTIONALTOKEN0000";
  const seen: { body: string; authorization: string | null; verbose: unknown }[] = [];
  const objects = await readObjects(
    scope.account,
    artifactNamespace,
    span,
    token,
    objectFetcher(seen),
  );
  expect(objects.get(objectA)).toEqual({
    requests: 2_000 + 400 / 20,
    cpuMs: 3_800,
    duration: 17.4,
    rowsRead: 5_000,
    rowsWritten: 945,
  });
  expect(objects.size).toBe(3);
  expect(seen).toHaveLength(2);
  for (const request of seen) {
    expect(request.body).not.toContain(token);
    expect(request.authorization).toBe(`Bearer ${token}`);
    expect(request.body).toContain("namespaceId: $namespace");
    expect(request.body).toContain("objectId");
    expect(JSON.parse(request.body).variables).toEqual({
      account: scope.account,
      namespace: artifactNamespace,
      start: "2026-11-20",
      end: "2026-11-21",
    });
  }
});

test("a failed per-object read fails the run, the token scrubbed", async () => {
  const token = "cfat_FICTIONALTOKEN0000";
  const failing = (async () =>
    Response.json({
      data: null,
      errors: [{ message: `bad token ${token}` }],
    })) as unknown as typeof fetch;
  const failure = readObjects(scope.account, artifactNamespace, span, token, failing);
  await expect(failure).rejects.toThrow("durableObjectsInvocationsAdaptiveGroups for namespace");
  await expect(failure).rejects.not.toThrow(token);
});

test("objects join to artifacts by object ID, and every object's use lands in exactly one row", async () => {
  const token = "cfat_FICTIONALTOKEN0000";
  const objects = await readObjects(scope.account, artifactNamespace, span, token, objectFetcher());
  const directory = await readObjects(
    scope.account,
    directoryNamespace,
    span,
    token,
    objectFetcher(),
  );
  const rows = useRows(
    known,
    artifactNamespace,
    objects,
    new Map([[directoryNamespace, directory]]),
    card,
  );
  expect(rows.map((row) => [row.kind, row.id, row.objects])).toEqual([
    ["artifact", "art_fictionalA", 1],
    ["artifact", "art_fictionalB", 1],
    ["unknown", artifactNamespace, 1],
    ["overhead", directoryNamespace, 1],
  ]);
  expect(rows[1]!.deleted).toBe(true);
  // Ada's: 2,020 requests, 17.4 GB-s, 5,000 rows read and 945 written, at overage rates.
  expect(rows[0]!.usd).toBeCloseTo(
    (2_020 * 0.15 + 17.4 * 12.5 + 5_000 * 0.001 + 945 * 1) / 1e6,
    12,
  );
  // The rows add up to the namespaces' totals: nothing dropped or counted twice.
  const inRows = sumUse(rows.map((row) => row.use));
  const inNamespaces = sumUse([...objects.values(), ...directory.values()]);
  for (const key of Object.keys(inRows) as (keyof ObjectUse)[])
    expect(inRows[key]).toBeCloseTo(inNamespaces[key], 9);
  const total = rows.reduce((t, row) => t + row.usd, 0);
  expect(total).toBeCloseTo(
    [...objects.values(), ...directory.values()].reduce((t, use) => t + priceUse(use, card), 0),
    12,
  );
  const output = renderUse(rows, span, scope.account, artifactNamespace, known.length);
  expect(output).toContain("Ada's garden plan");
  expect(output).toContain("(deleted)");
  expect(output).toContain("1 objects no artifact maps to");
  expect(output).toContain("host overhead, 1 objects");
  expect(output).toContain("2 of the host's 3 artifacts");
  expect(output).toContain("inferred from the Workers dataset's cpuTimeUs");
});

test("the host's artifacts are read page by page, the token only in the header", async () => {
  const token = "pat_FICTIONALHOSTTOKEN";
  const urls: string[] = [];
  const fetcher = (async (url: URL, init: RequestInit & { verbose?: boolean }) => {
    urls.push(String(url));
    expect(new Headers(init.headers).get("Authorization")).toBe(`Bearer ${token}`);
    expect(init.verbose).toBe(false);
    return url.searchParams.has("cursor")
      ? Response.json({ artifacts: [knownEntry("b")], nextCursor: null })
      : Response.json({ artifacts: [knownEntry("a")], nextCursor: knownEntry("a").artifact });
  }) as unknown as typeof fetch;
  const pages = await readKnownObjects(new URL("http://localhost:8787"), token, fetcher);
  expect(pages.map((each) => each.title)).toEqual(["a", "b"]);
  expect(urls).toHaveLength(2);
  for (const url of urls) expect(url).not.toContain(token);
  const refused = (async () =>
    Response.json(
      { error: "forbidden", message: `no ${token}` },
      { status: 403 },
    )) as unknown as typeof fetch;
  const failed = readKnownObjects(new URL("http://localhost:8787"), token, refused);
  await expect(failed).rejects.toThrow("403");
  await expect(failed).rejects.not.toThrow(token);
});

test("a title prints as one line, its control characters escaped", () => {
  expect(printable("Plan\n\u001b[31mred\u2028x")).toBe("Plan\\u000a\\u001b[31mred\\u2028x");
  expect(printable("Ada's garden plan")).toBe("Ada's garden plan");
});

test("the host read refuses plain HTTP off this machine, and a cursor that does not advance", async () => {
  const token = "pat_FICTIONALHOSTTOKEN";
  let calls = 0;
  const never = (async () => {
    calls += 1;
    return Response.json({ artifacts: [], nextCursor: null });
  }) as unknown as typeof fetch;
  await expect(readKnownObjects(new URL("http://pew.example"), token, never)).rejects.toThrow(
    "https://",
  );
  expect(calls).toBe(0);
  await readKnownObjects(new URL("http://127.0.0.1:8787"), token, never);
  expect(calls).toBe(1);
  const stuck = (async () =>
    Response.json({
      artifacts: [knownEntry("a")],
      nextCursor: knownEntry("a").artifact,
    })) as unknown as typeof fetch;
  await expect(readKnownObjects(new URL("https://pew.example"), token, stuck)).rejects.toThrow(
    "does not advance",
  );
});

test("the command's fetch turns Bun's verbose logging off, so BUN_CONFIG_VERBOSE_FETCH cannot print the token", async () => {
  const original = globalThis.fetch;
  let verbose: unknown;
  globalThis.fetch = (async (_url: string, init: RequestInit & { verbose?: boolean }) => {
    verbose = init.verbose;
    return Response.json({});
  }) as typeof fetch;
  try {
    await quietFetch("https://api.example.com/graphql", {
      method: "POST",
      headers: {},
      body: "{}",
    });
  } finally {
    globalThis.fetch = original;
  }
  expect(verbose).toBe(false);
});
