// Cloudflare's own figures for one installation, priced.
// The host keeps no usage ledger: this reads the account's GraphQL Analytics API with a read-only
// Account Analytics token and prices each quantity with cost-card.ts. The host's Usage page and
// `bun run usage cost` share it. It holds no runtime globals: each caller passes its own fetch.
// Cloudflare's figures are sampled estimates; only the invoice is ground truth.

/** What this reads of the cost card. */
export type CostCard = {
  readonly conventions: { readonly bytesPerGB: number; readonly hoursPerMonth: number };
  readonly prices: Readonly<
    Record<string, { readonly unit: string; readonly usdPer: number; readonly per: number }>
  >;
};

const endpoint = "https://api.cloudflare.com/client/v4/graphql";

/** A half-open span of whole UTC days, in epoch milliseconds. */
export type Span = { readonly start: number; readonly end: number };

/** What the queries filter on. The account tag and IDs are identifiers, not credentials. */
export type Scope = {
  readonly account: string;
  /** The host's Worker script name. */
  readonly script: string;
  /** The host's Durable Object namespace IDs; none reads every namespace on the account. */
  readonly namespaces: readonly string[];
  /** The OAuth KV namespace ID. */
  readonly kv: string;
};

const dayMs = 86_400_000;

/** Incoming WebSocket messages bill as one DO request per 20 (DO pricing page). */
const messagesPerRequest = 20;

/**
 * An invocation type that is an incoming WebSocket message, which a hibernating object receives
 * as an invocation (DO metrics page). The type's strings are not in the schema snapshot.
 */
const messageType = /web ?socket ?message/i;

const limit = 10_000;

/** The first and last UTC day of `span`, as GraphQL Date strings. */
export function days(span: Span): { readonly first: string; readonly last: string } {
  if (span.start % dayMs !== 0 || span.end % dayMs !== 0 || span.end <= span.start)
    throw new Error("A reconcile span is whole UTC days.");
  return {
    first: new Date(span.start).toISOString().slice(0, 10),
    last: new Date(span.end - dayMs).toISOString().slice(0, 10),
  };
}

// ---- The datasets ---------------------------------------------------------------------------

type Rows = readonly Record<string, unknown>[];

/** One GraphQL request. One request per dataset, so a field the schema lacks fails only its own. */
export type Dataset = {
  readonly name: string;
  readonly query: (scope: Scope) => string;
  readonly variables: (scope: Scope, span: Span) => Record<string, unknown>;
  /** Quantities in each price's own unit, from the dataset's rows. */
  readonly read: (rows: Rows, card: CostCard) => Readonly<Record<string, number>>;
  /** What a reader should see of the rows besides the quantities, for one price. */
  readonly describe?: (rows: Rows) => { readonly price: string; readonly note: string };
  /**
   * Fields, filters and units no Cloudflare page shows for this dataset. Confirm each by
   * introspection before trusting a number.
   */
  readonly unconfirmed: readonly string[];
};

function number(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new Error(`Cloudflare answered no number at ${path}.`);
  return value;
}

function field(row: Record<string, unknown>, block: string, name: string): number {
  const values = row[block];
  if (typeof values !== "object" || values === null)
    throw new Error(`Cloudflare answered no ${block} block.`);
  return number((values as Record<string, unknown>)[name], `${block}.${name}`);
}

function dimension(row: Record<string, unknown>, name: string): string {
  const value = (row["dimensions"] as Record<string, unknown> | undefined)?.[name];
  if (typeof value !== "string") throw new Error(`Cloudflare answered no dimensions.${name}.`);
  return value;
}

function total(rows: Rows, block: string, name: string): number {
  return rows.reduce((sum, row) => sum + field(row, block, name), 0);
}

/**
 * The DO datasets' namespace filter, written into the query as a literal so no list input type
 * has to be named: every namespace on the account when none is named.
 */
function namespaceFilter(scope: Scope): string {
  if (scope.namespaces.length === 0) return "";
  if (!scope.namespaces.every((id) => /^[0-9a-f]{32}$/.test(id)))
    throw new Error("A Durable Object namespace ID is 32 lowercase hex characters.");
  return `, namespaceId_in: [${scope.namespaces.map((id) => `"${id}"`).join(", ")}]`;
}

/** The variables every day-filtered query takes, in the KV page's documented shape. */
function dayVariables(scope: Scope, span: Span): Record<string, unknown> {
  const { first, last } = days(span);
  return { account: scope.account, start: first, end: last };
}

/** A query over one dataset, its filter on the account and the span's days, in the documented shape. */
function dayQuery(name: string, filter: string, selection: string): string {
  return `query ($account: string!, $start: Date, $end: Date) {
  viewer { accounts(filter: { accountTag: $account }) {
    ${name}(limit: ${limit}, filter: { date_geq: $start, date_leq: $end${filter} }) { ${selection} }
  } }
}`;
}

// Field names follow the public documentation and the schema snapshot at https://cfdata.lol/graphql (read
// 2026-11-30), which lists each type's fields with descriptions but not its filter fields.
export const datasets: readonly Dataset[] = [
  {
    name: "workersInvocationsAdaptive",
    // Documented: the dataset, its scriptName and datetime_geq/leq filters, string variables,
    // sum.requests (analytics/graphql-api/tutorials/querying-workers-metrics).
    query: () => `query ($account: string!, $script: string, $start: string, $end: string) {
  viewer { accounts(filter: { accountTag: $account }) {
    workersInvocationsAdaptive(limit: ${limit}, filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }) {
      sum { requests cpuTimeUs }
    }
  } }
}`,
    variables: (scope, span) => ({
      account: scope.account,
      script: scope.script,
      start: new Date(span.start).toISOString(),
      end: new Date(span.end - 1000).toISOString(),
    }),
    read: (rows) => ({
      "workers.requests": total(rows, "sum", "requests"),
      "workers.cpu": total(rows, "sum", "cpuTimeUs") / 1000,
    }),
    // sum.cpuTimeUs is "Sum of cpu time in us" in the schema snapshot.
    unconfirmed: [
      "whether the host script's requests and CPU include its Dynamic Workers' or its Durable Objects'",
    ],
  },
  {
    name: "durableObjectsInvocationsAdaptiveGroups",
    // Documented: the dataset, sum.requests, a date_* filter (durable-objects/observability/
    // metrics-and-analytics). Hibernated WebSocket messages arrive here at 1:1 (same page), so
    // they are grouped by dimensions.type (in the schema snapshot) and counted at 20:1.
    query: (scope) =>
      dayQuery(
        "durableObjectsInvocationsAdaptiveGroups",
        namespaceFilter(scope),
        "sum { requests } dimensions { type }",
      ),
    variables: dayVariables,
    read: (rows) => ({
      "do.requests": rows.reduce((sum, row) => {
        const requests = field(row, "sum", "requests");
        return (
          sum +
          (messageType.test(dimension(row, "type")) ? requests / messagesPerRequest : requests)
        );
      }, 0),
    }),
    describe: (rows) => {
      const byType = new Map<string, number>();
      for (const row of rows) {
        const type = dimension(row, "type");
        byType.set(type, (byType.get(type) ?? 0) + field(row, "sum", "requests"));
      }
      const types = [...byType]
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .map(([type, count]) => `${type} ${count}${messageType.test(type) ? " at 20:1" : ""}`);
      return {
        price: "do.requests",
        note: `invocation types: ${types.join(", ") || "none"}`,
      };
    },
    // date_geq and date_leq answered live with a namespaceId filter on November 30.
    unconfirmed: [
      "the namespaceId_in filter, used with --namespaces",
      "the dimensions.type string of a hibernated WebSocket message, matched as /web ?socket ?message/i",
    ],
  },
  {
    name: "durableObjectsPeriodicGroups",
    query: (scope) =>
      dayQuery(
        "durableObjectsPeriodicGroups",
        namespaceFilter(scope),
        "sum { duration rowsRead rowsWritten }",
      ),
    variables: dayVariables,
    // The schema snapshot: duration is "GB*s, weighted by the configured Durable Object memory
    // limit"; rowsRead and rowsWritten are "by sqlite backed DOs".
    read: (rows) => ({
      "do.duration": total(rows, "sum", "duration"),
      "do.rows-read": total(rows, "sum", "rowsRead"),
      "do.rows-written": total(rows, "sum", "rowsWritten"),
    }),
    unconfirmed: [
      "that sum.duration is the billed duration",
      "the namespaceId_in filter (date_geq and date_leq answered live)",
    ],
  },
  {
    // The host's objects are SQLite-backed, so storage is durableObjectsSqlStorageGroups, with
    // max.storedBytes and dimensions date and namespaceId in the schema snapshot.
    name: "durableObjectsSqlStorageGroups",
    query: (scope) =>
      dayQuery(
        "durableObjectsSqlStorageGroups",
        namespaceFilter(scope),
        "max { storedBytes } dimensions { date namespaceId }",
      ),
    variables: dayVariables,
    // Each namespace's daily maximum, summed over namespaces and held for all of that day: a
    // GB-month estimate from a gauge.
    read: (rows, card) => {
      const peaks = new Map<string, number>();
      for (const row of rows) {
        const key = `${dimension(row, "date")}\u0000${dimension(row, "namespaceId")}`;
        peaks.set(key, Math.max(peaks.get(key) ?? 0, field(row, "max", "storedBytes")));
      }
      const byteHours = [...peaks.values()].reduce((sum, bytes) => sum + bytes * 24, 0);
      return {
        "do.storage": byteHours / card.conventions.bytesPerGB / card.conventions.hoursPerMonth,
      };
    },
    unconfirmed: [
      "the date_geq, date_leq and namespaceId_in filters",
      "whether a namespace's daily max.storedBytes is its total or one object's peak",
    ],
  },
  {
    name: "kvOperationsAdaptiveGroups",
    // Documented in full: kv/observability/metrics-analytics, the KvOperationsSample query.
    query: () => `query ($account: string!, $namespaceId: string, $start: Date, $end: Date) {
  viewer { accounts(filter: { accountTag: $account }) {
    kvOperationsAdaptiveGroups(limit: ${limit}, filter: { namespaceId: $namespaceId, date_geq: $start, date_leq: $end }) {
      sum { requests } dimensions { actionType }
    }
  } }
}`,
    variables: (scope, span) => ({ ...dayVariables(scope, span), namespaceId: scope.kv }),
    read: (rows) => {
      const prices: Readonly<Record<string, string>> = {
        read: "kv.reads",
        write: "kv.writes",
        delete: "kv.deletes",
        list: "kv.lists",
      };
      const out: Record<string, number> = {
        "kv.reads": 0,
        "kv.writes": 0,
        "kv.deletes": 0,
        "kv.lists": 0,
      };
      for (const row of rows) {
        const action = dimension(row, "actionType");
        const price = prices[action];
        if (price === undefined) throw new Error(`Cloudflare answered KV action ${action}.`);
        out[price] = (out[price] ?? 0) + field(row, "sum", "requests");
      }
      return out;
    },
    unconfirmed: [
      "the actionType strings read, write, delete and list (the page names the operations)",
    ],
  },
  {
    name: "workersInvocationsByOwnerAndScriptGroups",
    // Documented: the dataset, uniq.distinctDynamicWorkerCount and date_geq/leq
    // (dynamic-workers/pricing). The count is distinct over the period, so it is grouped by day:
    // billing counts each Dynamic Worker once per day.
    query: () =>
      dayQuery(
        "workersInvocationsByOwnerAndScriptGroups",
        "",
        "uniq { distinctDynamicWorkerCount } dimensions { date }",
      ),
    variables: dayVariables,
    read: (rows) => ({
      "dynamic.worker-days": total(rows, "uniq", "distinctDynamicWorkerCount"),
    }),
    // dimensions.date is in the schema snapshot.
    unconfirmed: ["the account's count, not the host's: the query names no owner script"],
  },
];

// ---- Reading --------------------------------------------------------------------------------

/** A dataset's quantities, or why it was not read. Never zero for "not read". */
export type Reading =
  | {
      readonly ok: true;
      readonly quantities: Readonly<Record<string, number>>;
      readonly note?: { readonly price: string; readonly note: string };
    }
  | { readonly ok: false; readonly reason: string };

/**
 * The rows of one dataset from a GraphQL answer. An `errors` array, a null `data` or a page as
 * long as the limit is refused, so a failed or truncated read is never a number.
 */
export function rowsOf(body: unknown, name: string): Rows {
  const answer = body as {
    data?: { viewer?: { accounts?: Record<string, unknown>[] } } | null;
    errors?: { message?: unknown }[] | null;
  } | null;
  if (answer?.errors && answer.errors.length > 0)
    throw new Error(
      answer.errors
        .map((error) => (typeof error.message === "string" ? error.message : "an error"))
        .join("; "),
    );
  const accounts = answer?.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || accounts.length !== 1)
    throw new Error("Cloudflare answered no account.");
  const rows = accounts[0]![name];
  if (!Array.isArray(rows)) throw new Error(`Cloudflare answered no ${name}.`);
  if (rows.length >= limit) throw new Error(`${name} reached its limit of ${limit} rows.`);
  return rows as Rows;
}

/** `text` with every occurrence of `secret` removed, for an error a server might have echoed. */
export function scrub(text: string, secret: string): string {
  return secret === "" ? text : text.split(secret).join("[token]");
}

/**
 * The one request this module makes, as the caller's fetch: the caller adds what its runtime needs,
 * such as Bun's `verbose: false` or a Worker's timeout.
 */
export type Fetcher = (
  url: string,
  init: {
    readonly method: "POST";
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
  },
) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>;

/** One GraphQL request's JSON answer, the token only in the Authorization header. */
async function graphql(
  query: string,
  variables: Record<string, unknown>,
  token: string,
  fetcher: Fetcher,
): Promise<unknown> {
  const response = await fetcher(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`the GraphQL API answered ${response.status}`);
  return response.json();
}

/** Each dataset read separately. The token goes only in the Authorization header. */
export async function readCloudflare(
  scope: Scope,
  span: Span,
  card: CostCard,
  token: string,
  fetcher: Fetcher,
): Promise<Map<string, Reading>> {
  const readings = new Map<string, Reading>();
  for (const dataset of datasets) {
    try {
      const rows = rowsOf(
        await graphql(dataset.query(scope), dataset.variables(scope, span), token, fetcher),
        dataset.name,
      );
      const note = dataset.describe?.(rows);
      readings.set(dataset.name, {
        ok: true,
        quantities: dataset.read(rows, card),
        ...(note === undefined ? {} : { note }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      readings.set(dataset.name, { ok: false, reason: scrub(message, token) });
    }
  }
  return readings;
}

// ---- Pricing -------------------------------------------------------------------------------

/** The prices Cloudflare's datasets measure, in table order, and the dataset each comes from. */
const measured: readonly (readonly [string, string])[] = [
  ["workers.requests", "workersInvocationsAdaptive"],
  ["workers.cpu", "workersInvocationsAdaptive"],
  ["do.requests", "durableObjectsInvocationsAdaptiveGroups"],
  ["do.duration", "durableObjectsPeriodicGroups"],
  ["do.rows-read", "durableObjectsPeriodicGroups"],
  ["do.rows-written", "durableObjectsPeriodicGroups"],
  ["do.storage", "durableObjectsSqlStorageGroups"],
  ["dynamic.worker-days", "workersInvocationsByOwnerAndScriptGroups"],
  ["kv.reads", "kvOperationsAdaptiveGroups"],
  ["kv.writes", "kvOperationsAdaptiveGroups"],
  ["kv.deletes", "kvOperationsAdaptiveGroups"],
  ["kv.lists", "kvOperationsAdaptiveGroups"],
];

/** What a price's quantity may leave out or hold besides the host, where that is known. */
const caveats: Readonly<Record<string, string>> = {
  "workers.requests":
    "the host script's requests; whether they hold Dynamic Worker requests is unconfirmed",
  "workers.cpu":
    "the host script's CPU; whether it holds Dynamic Worker CPU, billed as Workers CPU, is unconfirmed",
  "do.requests":
    "hibernated WebSocket messages, which Cloudflare counts 1:1, are taken at 20:1 by their invocation type",
  "do.storage": "each namespace's daily maximum held all day: an estimate",
  "dynamic.worker-days": "Cloudflare's count is the account's, not filtered to the host",
};

export type CostRow = {
  readonly price: string;
  readonly unit: string;
  /** Cloudflare's quantity, or undefined when its dataset was not read. */
  readonly quantity: number | undefined;
  /** The quantity at the overage rate, with no allowance subtracted. */
  readonly usd: number | undefined;
  /** Why it was not read, or what the quantity may leave out. */
  readonly note?: string;
};

/** One row per measured price, at overage rates with no allowance subtracted. */
export function costRows(readings: ReadonlyMap<string, Reading>, card: CostCard): CostRow[] {
  return measured.map(([price, dataset]) => {
    const reading = readings.get(dataset);
    const rate = card.prices[price];
    if (rate === undefined) throw new Error(`The cost card has no price ${price}.`);
    if (reading === undefined || !reading.ok) {
      const reason = reading === undefined ? "not queried" : reading.reason;
      return {
        price,
        unit: rate.unit,
        quantity: undefined,
        usd: undefined,
        note: `${dataset} not read: ${reason}`,
      };
    }
    const quantity = reading.quantities[price];
    if (quantity === undefined) throw new Error(`${dataset} gave no ${price}.`);
    const notes = [
      caveats[price],
      reading.note?.price === price ? reading.note.note : undefined,
    ].filter((note) => note !== undefined);
    return {
      price,
      unit: rate.unit,
      quantity,
      usd: (quantity * rate.usdPer) / rate.per,
      ...(notes.length === 0 ? {} : { note: notes.join("; ") }),
    };
  });
}

/** Whether Cloudflare answered for at least one price: with none, there is no total to show. */
export function anyRead(rows: readonly CostRow[]): boolean {
  return rows.some((row) => row.quantity !== undefined);
}

// ---- Per artifact ----------------------------------------------------------------

/** What one Durable Object, or a set of them, used over a span. */
export type ObjectUse = {
  /** Billed requests: hibernated WebSocket messages taken at 20:1, as the table above does. */
  readonly requests: number;
  readonly cpuMs: number;
  /** GB-s, memory-weighted. */
  readonly duration: number;
  readonly rowsRead: number;
  readonly rowsWritten: number;
};

const noUse: ObjectUse = { requests: 0, cpuMs: 0, duration: 0, rowsRead: 0, rowsWritten: 0 };

function add(a: ObjectUse, b: ObjectUse): ObjectUse {
  return {
    requests: a.requests + b.requests,
    cpuMs: a.cpuMs + b.cpuMs,
    duration: a.duration + b.duration,
    rowsRead: a.rowsRead + b.rowsRead,
    rowsWritten: a.rowsWritten + b.rowsWritten,
  };
}

/** The two per-object datasets, grouped by dimensions.objectId within one namespace. */
export const objectDatasets = {
  invocations: {
    name: "durableObjectsInvocationsAdaptiveGroups",
    selection: "sum { requests } dimensions { objectId type }",
  },
  periodic: {
    name: "durableObjectsPeriodicGroups",
    selection: "sum { cpuTime duration rowsRead rowsWritten } dimensions { objectId }",
  },
} as const;

/** One namespace's per-object query: the `namespaceId` equality filter, confirmed live. */
function objectQuery(name: string, selection: string): string {
  return `query ($account: string!, $namespace: string, $start: Date, $end: Date) {
  viewer { accounts(filter: { accountTag: $account }) {
    ${name}(limit: ${limit}, filter: { date_geq: $start, date_leq: $end, namespaceId: $namespace }) { ${selection} }
  } }
}`;
}

/** Fields of the per-object read that no live answer has shown yet, printed with every run. */
export const objectUnconfirmed: readonly string[] = [
  "dimensions.type grouped with dimensions.objectId (each was answered live, not both at once)",
  "sum.rowsRead per object (the live per-object query read cpuTime, duration and rowsWritten)",
  "sum.cpuTime in microseconds, inferred from the Workers dataset's cpuTimeUs",
];

/**
 * Each object's use in one Durable Object namespace over `span`. Unlike the product table, a
 * failed read fails the whole run: an artifact's share of a partial read is not a figure.
 */
export async function readObjects(
  account: string,
  namespace: string,
  span: Span,
  token: string,
  fetcher: Fetcher,
): Promise<Map<string, ObjectUse>> {
  const { first, last } = days(span);
  const variables = { account, namespace, start: first, end: last };
  const read = async (dataset: { readonly name: string; readonly selection: string }) => {
    let reason: string;
    try {
      return rowsOf(
        await graphql(objectQuery(dataset.name, dataset.selection), variables, token, fetcher),
        dataset.name,
      );
    } catch (error) {
      reason = scrub(error instanceof Error ? error.message : String(error), token);
    }
    // Thrown outside the catch, so the original error, which may echo the token, is not its cause.
    throw new Error(`${dataset.name} for namespace ${namespace}: ${reason}`);
  };
  const objects = new Map<string, ObjectUse>();
  const update = (id: string, use: Partial<ObjectUse>) =>
    objects.set(id, add(objects.get(id) ?? noUse, { ...noUse, ...use }));
  for (const row of await read(objectDatasets.invocations)) {
    const requests = field(row, "sum", "requests");
    update(dimension(row, "objectId"), {
      requests: messageType.test(dimension(row, "type")) ? requests / messagesPerRequest : requests,
    });
  }
  for (const row of await read(objectDatasets.periodic))
    update(dimension(row, "objectId"), {
      cpuMs: field(row, "sum", "cpuTime") / 1000,
      duration: field(row, "sum", "duration"),
      rowsRead: field(row, "sum", "rowsRead"),
      rowsWritten: field(row, "sum", "rowsWritten"),
    });
  return objects;
}

/** An artifact as the host's listArtifactObjects answers it. */
export type KnownObject = {
  readonly artifact: string;
  readonly objectId: string;
  readonly title: string | null;
  readonly deleted: boolean;
};

export type UseRow = {
  readonly kind: "artifact" | "unknown" | "overhead";
  /** The art_ ID, or the namespace ID for an unknown or overhead row. */
  readonly id: string;
  readonly title: string | null;
  readonly deleted: boolean;
  readonly objects: number;
  readonly use: ObjectUse;
  /** Requests, duration and rows at overage rates. CPU is not billed for Durable Objects. */
  readonly usd: number;
};

/** The use priced at overage rates, no allowance subtracted. */
export function priceUse(use: ObjectUse, card: CostCard): number {
  const at = (price: string, quantity: number) => {
    const rate = card.prices[price];
    if (rate === undefined) throw new Error(`The cost card has no price ${price}.`);
    return (quantity * rate.usdPer) / rate.per;
  };
  return (
    at("do.requests", use.requests) +
    at("do.duration", use.duration) +
    at("do.rows-read", use.rowsRead) +
    at("do.rows-written", use.rowsWritten)
  );
}

/**
 * The artifact namespace's objects joined to the host's artifacts by object ID, most expensive
 * first; the objects no artifact maps to as one row; then one row per host-overhead namespace.
 */
export function useRows(
  known: readonly KnownObject[],
  artifactNamespace: string,
  artifactObjects: ReadonlyMap<string, ObjectUse>,
  overhead: ReadonlyMap<string, ReadonlyMap<string, ObjectUse>>,
  card: CostCard,
): UseRow[] {
  const byObject = new Map(known.map((entry) => [entry.objectId, entry]));
  const rows: UseRow[] = [];
  let unknown = { objects: 0, use: noUse };
  for (const [objectId, use] of artifactObjects) {
    const entry = byObject.get(objectId);
    if (entry === undefined) {
      unknown = { objects: unknown.objects + 1, use: add(unknown.use, use) };
      continue;
    }
    rows.push({
      kind: "artifact",
      id: entry.artifact,
      title: entry.title,
      deleted: entry.deleted,
      objects: 1,
      use,
      usd: priceUse(use, card),
    });
  }
  rows.sort((a, b) => b.usd - a.usd || (a.id < b.id ? -1 : 1));
  if (unknown.objects > 0)
    rows.push({
      kind: "unknown",
      id: artifactNamespace,
      title: null,
      deleted: false,
      ...unknown,
      usd: priceUse(unknown.use, card),
    });
  for (const [namespace, objects] of overhead) {
    const use = [...objects.values()].reduce(add, noUse);
    rows.push({
      kind: "overhead",
      id: namespace,
      title: null,
      deleted: false,
      objects: objects.size,
      use,
      usd: priceUse(use, card),
    });
  }
  return rows;
}

/** A title as one printable line: control characters and line separators as \u escapes. */

// ---- One host, as its Usage page reads it ----------------------------------------

/**
 * What a host reads of itself: the account, its Worker script, its OAuth KV namespace and its two
 * Durable Object namespaces, all from the operator's file. The namespaces are named rather than
 * found from traffic, so a quiet span still reads both, storage included.
 */
export type HostScope = {
  readonly account: string;
  readonly script: string;
  readonly kv: string;
  /** The Artifact class's namespace: one object per artifact. */
  readonly artifacts: string;
  /** The Directory class's namespace: the host's own object. */
  readonly directory: string;
};

export type HostUse = {
  /**
   * One row per price the host's own use is measured in, every one read. Dynamic Worker days are
   * left out: Cloudflare counts them for the whole account, which other hosts may share.
   */
  readonly prices: readonly CostRow[];
  /** Each object's use in the Artifact namespace, by object ID. */
  readonly artifactObjects: ReadonlyMap<string, ObjectUse>;
  /** The Directory namespace's objects' use together. */
  readonly directory: UseTotal;
  /** The script's requests on each UTC day of the span that had any. */
  readonly requestsByDay: ReadonlyMap<string, number>;
};

/** A dataset that could not be read or decoded; its name is fixed, never Cloudflare's words. */
export class DatasetFailure extends Error {
  override name = "DatasetFailure";
  readonly dataset: string;
  constructor(dataset: string, reason: string) {
    super(`${dataset}: ${reason}`);
    this.dataset = dataset;
  }
}

/** The Worker dataset by UTC day, so one read gives both its totals and the trend. */
const scriptByDay = `query ($account: string!, $script: string, $start: string, $end: string) {
  viewer { accounts(filter: { accountTag: $account }) {
    workersInvocationsAdaptive(limit: ${limit}, filter: { scriptName: $script, datetime_geq: $start, datetime_leq: $end }) {
      sum { requests cpuTimeUs } dimensions { date }
    }
  } }
}`;

function datasetNamed(name: string): Dataset {
  const dataset = datasets.find((candidate) => candidate.name === name);
  if (dataset === undefined) throw new Error(`No dataset ${name}.`);
  return dataset;
}

const read = (quantities: Readonly<Record<string, number>>): Reading => ({ ok: true, quantities });

/**
 * Everything the host's Usage shows over `span`, in one round of parallel requests: the Worker by
 * day, KV, and the two namespaces' per-object invocations and periodic figures and storage. The
 * Durable Object totals are the per-object figures summed, so the products and the artifacts
 * always agree. Every request is read by namespace, not by script: some invocations answer
 * scriptName `__unknown__` and are billed to the namespace all the same. Any read or decode that
 * fails throws a DatasetFailure naming the dataset, its reason scrubbed of the token: a partial
 * total is never a figure.
 */
export async function readHostUse(
  host: HostScope,
  span: Span,
  card: CostCard,
  token: string,
  fetcher: Fetcher,
): Promise<HostUse> {
  for (const id of [host.account, host.kv, host.artifacts, host.directory])
    if (!/^[0-9a-f]{32}$/.test(id))
      throw new Error("An account, KV or namespace ID is 32 lowercase hex characters.");
  /** Fetches and decodes one dataset; anything that fails becomes a DatasetFailure. */
  const guarded = async <T>(
    name: string,
    query: string,
    variables: Record<string, unknown>,
    decode: (rows: Rows) => T,
  ): Promise<T> => {
    let reason: string;
    try {
      return decode(rowsOf(await graphql(query, variables, token, fetcher), name));
    } catch (error) {
      reason = scrub(error instanceof Error ? error.message : String(error), token);
    }
    // Thrown outside the catch, so the original error, which may echo the token, is not its cause.
    throw new DatasetFailure(name, reason);
  };
  const scope: Scope = { ...host, namespaces: [host.artifacts, host.directory].toSorted() };
  const viaDataset = (name: string) => {
    const dataset = datasetNamed(name);
    return guarded(name, dataset.query(scope), dataset.variables(scope, span), (rows) =>
      dataset.read(rows, card),
    );
  };
  const workerDataset = datasetNamed("workersInvocationsAdaptive");
  const perObject = (name: string, selection: string) =>
    guarded(
      name,
      dayQuery(name, namespaceFilter(scope), selection),
      dayVariables(scope, span),
      (rows) =>
        rows.map((row) => ({
          namespace: dimension(row, "namespaceId"),
          object: dimension(row, "objectId"),
          row,
        })),
    );

  const [worker, kv, storage, invocations, periodic] = await Promise.all([
    guarded(workerDataset.name, scriptByDay, workerDataset.variables(scope, span), (rows) => {
      const byDay = new Map<string, number>();
      for (const row of rows) {
        const day = dimension(row, "date");
        byDay.set(day, (byDay.get(day) ?? 0) + field(row, "sum", "requests"));
      }
      return { quantities: workerDataset.read(rows, card), byDay };
    }),
    viaDataset("kvOperationsAdaptiveGroups"),
    viaDataset("durableObjectsSqlStorageGroups"),
    perObject(
      objectDatasets.invocations.name,
      "sum { requests } dimensions { namespaceId objectId type }",
    ).then((rows) =>
      rows.map(({ namespace, object, row }) => {
        const requests = field(row, "sum", "requests");
        const use: Partial<ObjectUse> = {
          requests: messageType.test(dimension(row, "type"))
            ? requests / messagesPerRequest
            : requests,
        };
        return { namespace, object, use };
      }),
    ),
    perObject(
      objectDatasets.periodic.name,
      "sum { cpuTime duration rowsRead rowsWritten } dimensions { namespaceId objectId }",
    ).then((rows) =>
      rows.map(({ namespace, object, row }) => {
        const use: Partial<ObjectUse> = {
          cpuMs: field(row, "sum", "cpuTime") / 1000,
          duration: field(row, "sum", "duration"),
          rowsRead: field(row, "sum", "rowsRead"),
          rowsWritten: field(row, "sum", "rowsWritten"),
        };
        return { namespace, object, use };
      }),
    ),
  ]);

  const artifactObjects = new Map<string, ObjectUse>();
  const directoryObjects = new Map<string, ObjectUse>();
  for (const { namespace, object, use } of [...invocations, ...periodic]) {
    const objects = namespace === host.artifacts ? artifactObjects : directoryObjects;
    objects.set(object, add(objects.get(object) ?? noUse, { ...noUse, ...use }));
  }
  const all = [...artifactObjects.values(), ...directoryObjects.values()].reduce(add, noUse);
  const readings = new Map<string, Reading>([
    ["workersInvocationsAdaptive", read(worker.quantities)],
    ["durableObjectsInvocationsAdaptiveGroups", read({ "do.requests": all.requests })],
    [
      "durableObjectsPeriodicGroups",
      read({
        "do.duration": all.duration,
        "do.rows-read": all.rowsRead,
        "do.rows-written": all.rowsWritten,
      }),
    ],
    ["durableObjectsSqlStorageGroups", read(storage)],
    ["kvOperationsAdaptiveGroups", read(kv)],
  ]);
  const prices = costRows(readings, card).filter((row) => !row.price.startsWith("dynamic."));
  const directoryUse = [...directoryObjects.values()].reduce(add, noUse);
  return {
    prices,
    artifactObjects,
    directory: {
      objects: directoryObjects.size,
      use: directoryUse,
      usd: priceUse(directoryUse, card),
    },
    requestsByDay: worker.byDay,
  };
}

/** Some objects' use together, and its price. */
export type UseTotal = { readonly objects: number; readonly use: ObjectUse; readonly usd: number };

export type HostRows = {
  /**
   * Every artifact the host has known, most expensive first: those whose object did not run in
   * the span have zero use, so an idle or deleted artifact keeps its name and flag.
   */
  readonly artifacts: readonly UseRow[];
  /** Objects in the Artifact namespace that no artifact the host has known maps to. */
  readonly unmapped: UseTotal;
};

/** The Artifact namespace's objects joined to every artifact the host has known, by object ID. */
export function hostRows(
  known: readonly KnownObject[],
  artifactObjects: ReadonlyMap<string, ObjectUse>,
  card: CostCard,
): HostRows {
  const knownIds = new Set(known.map((entry) => entry.objectId));
  const artifacts: UseRow[] = known.map((entry) => {
    const use = artifactObjects.get(entry.objectId) ?? noUse;
    return {
      kind: "artifact",
      id: entry.artifact,
      title: entry.title,
      deleted: entry.deleted,
      objects: 1,
      use,
      usd: priceUse(use, card),
    };
  });
  artifacts.sort((a, b) => b.usd - a.usd || (a.id < b.id ? -1 : 1));
  const unmapped = [...artifactObjects]
    .filter(([objectId]) => !knownIds.has(objectId))
    .map(([, use]) => use);
  const use = unmapped.reduce(add, noUse);
  return { artifacts, unmapped: { objects: unmapped.length, use, usd: priceUse(use, card) } };
}
