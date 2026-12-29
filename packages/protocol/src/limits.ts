// Every limit Bricole runs under, in one place: Cloudflare's ceilings, which no setting changes, and
// the policy limits an installation may set, each with its default and the bound it may not pass.
// This module imports nothing, not even Zod, so the facet wrapper, the SDK and the operator's
// generated copy (packages/operator/src/limits.generated.ts, written by tools/copies.ts) load it as is.

const kibibyte = 1024;
const mebibyte = 1024 * kibibyte;
const gibibyte = 1024 * mebibyte;
const minute = 60;
const hour = 60 * minute;
const day = 24 * hour;

export type LimitUnit = "bytes" | "seconds" | "milliseconds" | "count" | "characters";

/**
 * How a ceiling is known: stated on developers.cloudflare.com, applied from a documented neighbour,
 * or enforced in production without being documented.
 */
export type CeilingStatus = "documented" | "inferred" | "undocumented";

/**
 * What a ceiling depends on. Bricole requires Workers Paid, so `workers-paid` is the value it runs
 * under; `zone-free-pro` is the plan of the zone the host's domain is on, not the Workers plan.
 */
export type CeilingPlan = "any" | "workers-paid" | "zone-free-pro";

export type Ceiling = {
  readonly value: number;
  readonly unit: LimitUnit;
  /** The page that states it, or, for one that is not documented, where it is known from. */
  readonly source: string;
  readonly plan: CeilingPlan;
  readonly status: CeilingStatus;
  /** The day the source was last read, YYYY-MM-DD. */
  readonly checked: string;
};

const doLimits = "https://developers.cloudflare.com/durable-objects/platform/limits/";
const workersLimits = "https://developers.cloudflare.com/workers/platform/limits/";

/**
 * Cloudflare's limits, read-only. Sizes are decimal unless the source says MiB. When Cloudflare
 * changes one, change it here, with the day it was read; the operator's copy follows from the gate.
 */
export const ceilings = {
  /** The length of one SQL statement in a SQLite-backed Durable Object. */
  doStatementBytes: {
    value: 100_000,
    unit: "bytes",
    source: doLimits,
    plan: "any",
    status: "documented",
    checked: "2026-12-09",
  },
  /** One string, BLOB or row in a Durable Object's SQLite. Was 2 MB. */
  doRowBytes: {
    value: 8_000_000,
    unit: "bytes",
    source: doLimits,
    plan: "any",
    status: "documented",
    checked: "2026-12-09",
  },
  /** What one Durable Object stores; 1 GB on Workers Free. */
  doStorageBytes: {
    value: 10_000_000_000,
    unit: "bytes",
    source: doLimits,
    plan: "workers-paid",
    status: "documented",
    checked: "2026-12-09",
  },
  /** A request body into a Worker; 200 MB on a Business zone, up to 5 GB on Enterprise. */
  requestBodyBytes: {
    value: 100_000_000,
    unit: "bytes",
    source: `${workersLimits}#request-and-response-limits`,
    plan: "zone-free-pro",
    status: "documented",
    checked: "2026-12-09",
  },
  /** One serialized RPC message, such as a call from the edge to an artifact's object. */
  rpcMessageBytes: {
    value: 32 * mebibyte,
    unit: "bytes",
    source: "https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations",
    plan: "any",
    status: "documented",
    checked: "2026-12-09",
  },
  /** A deployed Worker, uncompressed; there is no compressed limit. */
  workerBytes: {
    value: 64 * mebibyte,
    unit: "bytes",
    source: `${workersLimits}#worker-size`,
    plan: "any",
    status: "documented",
    checked: "2026-12-09",
  },
  /**
   * Code one Worker Loader isolate loads. The Dynamic Workers pages state none; this is the
   * Worker size applied by analogy.
   */
  loaderCodeBytes: {
    value: 64 * mebibyte,
    unit: "bytes",
    source: "https://developers.cloudflare.com/dynamic-workers/api-reference/",
    plan: "workers-paid",
    status: "inferred",
    checked: "2026-12-09",
  },
  /**
   * CPU a loaded Worker gets by default: it inherits the plan's limits, and custom `limits` can
   * only lower them. The host's Worker sets no `cpu_ms`, so this is what applies.
   */
  loaderCpuDefaultMs: {
    value: 30_000,
    unit: "milliseconds",
    source: "https://developers.cloudflare.com/dynamic-workers/usage/limits/",
    plan: "workers-paid",
    status: "documented",
    checked: "2026-12-09",
  },
  /** The most CPU a Worker may be configured for. */
  loaderCpuMaxMs: {
    value: 5 * 60_000,
    unit: "milliseconds",
    source: "https://developers.cloudflare.com/dynamic-workers/usage/limits/",
    plan: "workers-paid",
    status: "documented",
    checked: "2026-12-09",
  },
  /** Dynamic Workers in flight at once from one Durable Object (was 4); 4 per Worker request. */
  dynamicWorkersPerObject: {
    value: 10,
    unit: "count",
    source: "https://developers.cloudflare.com/dynamic-workers/platform/limits/",
    plan: "any",
    status: "documented",
    checked: "2026-12-09",
  },
  /** PBKDF2 iterations Web Crypto accepts in production; 210,000 is refused. */
  pbkdf2Iterations: {
    value: 100_000,
    unit: "count",
    source: "https://github.com/cloudflare/workerd/issues/1346",
    plan: "any",
    status: "undocumented",
    checked: "2026-12-09",
  },
  /** A WebSocket message a Durable Object receives. */
  webSocketMessageBytes: {
    value: 32 * mebibyte,
    unit: "bytes",
    source: doLimits,
    plan: "any",
    status: "documented",
    checked: "2026-12-09",
  },
  /** Subrequests per invocation by default, configurable to 10 million; 50 on Workers Free. */
  subrequests: {
    value: 10_000,
    unit: "count",
    source: `${workersLimits}#subrequests`,
    plan: "workers-paid",
    status: "documented",
    checked: "2026-12-09",
  },
  /** A Worker's name. 63 applies only with a workers.dev subdomain, which Bricole turns off. */
  workerNameChars: {
    value: 255,
    unit: "characters",
    source: "https://developers.cloudflare.com/workers/configuration/routing/workers-dev/",
    plan: "any",
    status: "documented",
    checked: "2026-12-09",
  },
  /**
   * The furthest a JavaScript Date reaches from the epoch either way, in milliseconds: a duration
   * added to now past it is an invalid Date. ECMAScript's, not Cloudflare's, and the same in workerd.
   */
  dateMs: {
    value: 8_640_000_000_000_000,
    unit: "milliseconds",
    source: "https://tc39.es/ecma262/#sec-time-values-and-time-range",
    plan: "any",
    status: "documented",
    checked: "2026-12-10",
  },
  /** One environment variable's value; 128 variables per Worker on Workers Paid. */
  workerVarBytes: {
    value: 5_000,
    unit: "bytes",
    source: `${workersLimits}#environment-variables`,
    plan: "workers-paid",
    status: "documented",
    checked: "2026-12-09",
  },
} as const satisfies Record<string, Ceiling>;

export type CeilingName = keyof typeof ceilings;

/**
 * What one RPC call takes beside its payload: its other arguments (the caller, a digest) and the
 * serializer's framing. Cloudflare documents no overhead, so this is an allowance, not a
 * measurement; a real upload at the bound against a deployed host proves it.
 */
export const rpcEnvelopeBytes = 64 * kibibyte;

/** Bounds that follow from a ceiling, named so a policy `max` can point at them. */
export const derived = {
  /** The payload one RPC message can carry: the message less its envelope. */
  rpcPayloadBytes: {
    value: ceilings.rpcMessageBytes.value - rpcEnvelopeBytes,
    unit: "bytes",
    from: "ceilings.rpcMessageBytes",
  },
  /**
   * The longest lifetime or age, in seconds: half the Date range, so that now plus or minus it is
   * a valid Date for the next hundred thousand years, and in milliseconds a safe integer.
   */
  durationSeconds: {
    value: ceilings.dateMs.value / 2 / 1000,
    unit: "seconds",
    from: "ceilings.dateMs",
  },
} as const;

export type DerivedName = keyof typeof derived;

/**
 * Bounds Bricole's own code fixes, named so a policy `max` can point at them and the code that
 * applies them reads the same number.
 */
export const fixed = {
  /** The most tools one registry holds (ToolList in tools.ts). */
  registryTools: { value: 100, unit: "count" },
  /**
   * How long the share-link password throttle remembers a failure: a client's row and the
   * artifact's count end an hour after they start, so no wait can outlast it.
   */
  passwordWindowSeconds: { value: hour, unit: "seconds" },
} as const;

export type FixedName = keyof typeof fixed;

/**
 * What a drained log entry carries beside its message in the facet's RPC answer: its time, level
 * and tool name, serialized, rounded up. An allowance, as rpcEnvelopeBytes is.
 */
export const logEntryEnvelopeBytes = kibibyte;

/** What one character of a JavaScript string takes when serialized for RPC: UTF-16, two bytes. */
const utf16Bytes = 2;

/**
 * One configurable limit. `max` names the ceiling (`ceilings.<name>`), the bound derived from one
 * (`derived.<name>`), a bound the code fixes (`fixed.<name>`) or the other policy key
 * (`<group>.<key>`) the value may not exceed, and nothing else bounds it. `min` is 1 unless set.
 */
export type PolicyLimit = {
  readonly default: number;
  readonly unit: LimitUnit;
  readonly max?:
    | `ceilings.${CeilingName}`
    | `derived.${DerivedName}`
    | `fixed.${FixedName}`
    | `${string}.${string}`;
  readonly min?: number;
};

/** Where every lifetime or age with no tighter bound stops. */
const duration = "derived.durationSeconds";

/** The OAuth library refuses a token lifetime under a minute, Cloudflare KV's shortest expiry. */
const oauthMinSeconds = minute;

/**
 * The limits an installation may set, with today's values as defaults. Lowering one refuses new
 * writes only: nothing stored is deleted for it, except that lowered log retention drops older
 * entries at the next prune, which is what retention means. Stamped expiries keep their end.
 */
export const policy = {
  publish: {
    /** One file, at upload or inline: it crosses to the artifact's object in one RPC message. */
    fileBytes: { default: 25 * mebibyte, unit: "bytes", max: "derived.rpcPayloadBytes" },
    /**
     * One file uploaded in parts, each part at most fileBytes; 0 takes no file over fileBytes. A key
     * of its own, since a published CLI refuses a host whose fileBytes passes one RPC message.
     */
    largeFileBytes: { default: 0, unit: "bytes", max: "ceilings.doStorageBytes", min: 0 },
    filesPerRevision: { default: 5000, unit: "count" },
    revisionBytes: { default: 100 * mebibyte, unit: "bytes", max: "publish.artifactBytes" },
    /** Every stored file of every revision of one artifact, in its Durable Object. */
    artifactBytes: { default: gibibyte, unit: "bytes", max: "ceilings.doStorageBytes" },
    /** A create or publish carries its files in the request below this total. */
    inlineBytes: { default: 4 * mebibyte, unit: "bytes" },
  },
  retention: {
    logEntries: { default: 1000, unit: "count" },
    logAgeSeconds: { default: 7 * day, unit: "seconds", max: duration },
    /**
     * Each log message is cut to this when stored, in one row, with room for the cut's marker.
     * logEntries of them must also cross from the app's facet in one RPC message.
     */
    logMessageBytes: { default: 2 * kibibyte, unit: "bytes", max: "ceilings.doRowBytes", min: 64 },
    /** Entries pages reported, kept apart from what the server logged. */
    pageLogEntries: { default: 100, unit: "count" },
  },
  lifetimes: {
    /** A browser session after sign-in, shortened to the provider's own bound when it has one. */
    sessionSeconds: { default: day, unit: "seconds", max: duration },
    /** A share-link visit; it never outlives the link. */
    visitSeconds: { default: 30 * day, unit: "seconds", max: duration },
    /** A visit behind the link's password. */
    protectedVisitSeconds: { default: day, unit: "seconds", max: duration },
    /**
     * How far ahead a share link may expire: a leap year's 366 days. At least a day, since the Share
     * card picks a day.
     */
    maxLinkSeconds: { default: 366 * day, unit: "seconds", max: duration, min: day },
    invitationSeconds: { default: 7 * day, unit: "seconds", max: duration },
    oauthAccessSeconds: { default: hour, unit: "seconds", max: duration, min: oauthMinSeconds },
    /** A connection's refresh token ends this long after its last use. */
    oauthRefreshIdleSeconds: {
      default: 30 * day,
      unit: "seconds",
      max: duration,
      min: oauthMinSeconds,
    },
    publishCredentialSeconds: { default: 15 * minute, unit: "seconds", max: duration },
  },
  throttles: {
    /** Wrong share-link passwords a client may enter before it waits. */
    passwordFreeFailures: { default: 5, unit: "count", min: 0 },
    /** The first wait, doubling with each failure up to the longest; no wait outlasts the hour. */
    passwordFirstWaitSeconds: { default: 30, unit: "seconds", max: "fixed.passwordWindowSeconds" },
    passwordLongestWaitSeconds: {
      default: 15 * minute,
      unit: "seconds",
      max: "fixed.passwordWindowSeconds",
    },
    /** Failed attempts across every client in one hour, past which every attempt waits. */
    passwordFailuresPerHour: { default: 30, unit: "count" },
    /** Live visits per share link: starting one past it ends the oldest. */
    liveVisitsPerLink: { default: 1000, unit: "count" },
    /** An emailed sign-in code; a code sent again takes the value current then. */
    codeExpirySeconds: { default: 5 * minute, unit: "seconds", max: duration },
    codeAttempts: { default: 3, unit: "count" },
    /**
     * Requests one client address may make to each email-code step, asking for a code and
     * confirming one, in each window. Counted by address and step, not by email address.
     */
    codeRequests: { default: 3, unit: "count" },
    codeWindowSeconds: { default: minute, unit: "seconds", max: duration },
    /** Pages of a candidate's tools/list the publish probe reads. */
    probePages: { default: 10, unit: "count" },
    probeTools: { default: 100, unit: "count", max: "fixed.registryTools" },
    probeCpuMs: { default: 2000, unit: "milliseconds", max: "ceilings.loaderCpuDefaultMs" },
  },
} as const satisfies Record<string, Record<string, PolicyLimit>>;

export type PolicyGroup = keyof typeof policy;

/** The effective policy values, grouped as in `policy`. */
export type Limits = {
  readonly [G in PolicyGroup]: { readonly [K in keyof (typeof policy)[G]]: number };
};

/** What an installation sets: any subset of `policy`'s keys. */
export type LimitOverrides = {
  readonly [G in PolicyGroup]?: { readonly [K in keyof (typeof policy)[G]]?: number };
};

export type LimitIssue = { readonly path: readonly string[]; readonly message: string };

export type ResolvedLimits =
  | { readonly ok: true; readonly limits: Limits }
  | { readonly ok: false; readonly issues: readonly LimitIssue[] };

/**
 * The most one manifest file entry takes in a publish request: its path (512 UTF-8 bytes), digest
 * (71) and media type (255), each at most two bytes per character once serialized, plus the size and
 * the field names, rounded up.
 */
export const manifestEntryBytes = 2 * kibibyte;

/**
 * What one inline byte may take in a publish request, at worst: the CLI sends valid UTF-8 as a
 * string, which V8 serializes as UTF-16 once it holds a character past Latin-1, so two bytes for
 * each byte of ASCII. Base64, for anything else, takes 4/3.
 */
export const inlineByteCost = 2;

/** Freezes `object` and every object inside it. */
function frozen<T extends object>(object: T): T {
  for (const value of Object.values(object))
    if (typeof value === "object" && value !== null) frozen(value);
  return Object.freeze(object);
}

const entries = <T extends object>(object: T) =>
  Object.entries(object) as [keyof T & string, T[keyof T]][];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const groupNames = Object.keys(policy).join(", ");

/** Today's values, before any override. */
export const defaultLimits: Limits = frozen(
  Object.fromEntries(
    entries(policy).map(([group, keys]) => [
      group,
      Object.fromEntries(
        entries<Record<string, PolicyLimit>>(keys).map(([key, limit]) => [key, limit.default]),
      ),
    ]),
  ) as Limits,
);

/**
 * The effective limits for `overrides` (an installation's `limits` block, as parsed JSON), or every
 * issue by path. Refuses unknown groups and keys, any value that is not a safe integer at or above
 * its minimum, and any value over its `max` or over one publish request's RPC message. Never clamps.
 */
export function resolveLimits(overrides: unknown): ResolvedLimits {
  if (overrides === undefined) return { ok: true, limits: defaultLimits };
  if (!isRecord(overrides))
    return { ok: false, issues: [{ path: [], message: "must be an object of limit groups" }] };

  const issues: LimitIssue[] = [];
  const values: Record<string, Record<string, number>> = Object.fromEntries(
    entries(defaultLimits).map(([group, keys]) => [group, { ...keys }]),
  );
  for (const [group, given] of Object.entries(overrides)) {
    const keys: Record<string, PolicyLimit> | undefined = Object.hasOwn(policy, group)
      ? policy[group as PolicyGroup]
      : undefined;
    if (keys === undefined) {
      issues.push({ path: [group], message: `is not a limit group: ${groupNames}` });
      continue;
    }
    if (!isRecord(given)) {
      issues.push({ path: [group], message: "must be an object of limits" });
      continue;
    }
    for (const [key, value] of Object.entries(given)) {
      const limit = Object.hasOwn(keys, key) ? keys[key] : undefined;
      if (limit === undefined) {
        issues.push({
          path: [group, key],
          message: `is not a ${group} limit: ${Object.keys(keys).join(", ")}`,
        });
        continue;
      }
      const min = limit.min ?? 1;
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) {
        issues.push({
          path: [group, key],
          message: `must be a whole number${limit.unit === "count" ? "" : ` of ${limit.unit}`}, at least ${min}`,
        });
        continue;
      }
      values[group]![key] = value;
    }
  }
  if (issues.length > 0) return { ok: false, issues };

  for (const [group, keys] of entries(policy))
    for (const [key, limit] of entries<Record<string, PolicyLimit>>(keys)) {
      if (limit.max === undefined) continue;
      const value = values[group]![key]!;
      const bound = boundOf(limit.max, values);
      if (value > bound)
        issues.push({
          path: [group, key],
          message: `is ${formatLimit(value, limit.unit)}, more than ${limit.max}, ${formatLimit(bound, limit.unit)}`,
        });
    }

  const { logEntries, logMessageBytes } = values["retention"]!;
  const drain = logEntries! * (utf16Bytes * logMessageBytes! + logEntryEnvelopeBytes);
  if (drain > derived.rpcPayloadBytes.value)
    issues.push({
      path: ["retention"],
      message: `logEntries × (logMessageBytes × ${utf16Bytes}, a message serialized as UTF-16, plus ${formatBytes(logEntryEnvelopeBytes)} per entry) is ${formatBytes(drain)}, more than one RPC message's payload, derived.rpcPayloadBytes, ${formatBytes(derived.rpcPayloadBytes.value)}: a facet hands its held entries to the supervisor in one`,
    });

  const { filesPerRevision, inlineBytes } = values["publish"]!;
  const request = filesPerRevision! * manifestEntryBytes + inlineByteCost * inlineBytes!;
  const payload = derived.rpcPayloadBytes.value;
  if (request > payload)
    issues.push({
      path: ["publish"],
      message: `filesPerRevision × ${formatBytes(manifestEntryBytes)} per manifest entry plus inlineBytes × ${inlineByteCost}, inline text serialized as UTF-16, is ${formatBytes(request)}, more than one RPC message's payload, derived.rpcPayloadBytes, ${formatBytes(payload)}`,
    });

  return issues.length > 0
    ? { ok: false, issues }
    : { ok: true, limits: frozen(values as unknown as Limits) };
}

function boundOf(max: string, values: Record<string, Record<string, number>>): number {
  const [group, key] = max.split(".") as [string, string];
  if (group === "ceilings") return ceilings[key as CeilingName].value;
  if (group === "derived") return derived[key as DerivedName].value;
  if (group === "fixed") return fixed[key as FixedName].value;
  return values[group]![key]!;
}

const grouped = new Intl.NumberFormat("en-US");

/** Largest first, so binary and decimal interleave. */
const byteUnits = [
  [gibibyte, "GiB"],
  [1_000_000_000, "GB"],
  [mebibyte, "MiB"],
  [1_000_000, "MB"],
  [kibibyte, "KiB"],
  [1_000, "KB"],
] as const;

/**
 * A byte count in the largest unit, binary or decimal, it is a whole number of, else in bytes, so a
 * stated bound is never rounded: "25 MiB", "10 GB", "100 KB", "1,500 bytes".
 */
export function formatBytes(bytes: number): string {
  for (const [size, name] of byteUnits)
    if (bytes >= size && bytes % size === 0) return `${grouped.format(bytes / size)} ${name}`;
  return `${grouped.format(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;
}

const durationUnits = [
  [day, "day"],
  [hour, "hour"],
  [minute, "minute"],
  [1, "second"],
] as const;

/** A number of seconds in the largest unit it is a whole number of: "7 days", "90 seconds". */
export function formatDuration(seconds: number): string {
  for (const [size, name] of durationUnits)
    if (seconds >= size && seconds % size === 0) {
      const count = seconds / size;
      return `${grouped.format(count)} ${name}${count === 1 ? "" : "s"}`;
    }
  return `${grouped.format(seconds)} seconds`;
}

/** Any limit's value in its unit, as a refusal or a description states it. */
export function formatLimit(value: number, unit: LimitUnit): string {
  switch (unit) {
    case "bytes":
      return formatBytes(value);
    case "seconds":
      return formatDuration(value);
    case "milliseconds":
      return value % 1000 === 0 ? formatDuration(value / 1000) : `${grouped.format(value)} ms`;
    case "count":
      return grouped.format(value);
    case "characters":
      return `${grouped.format(value)} ${value === 1 ? "character" : "characters"}`;
  }
}
