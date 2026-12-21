import {
  AppliedMigration,
  FileRef,
  LogEntry,
  RowPage,
  TableInfo,
  type ArtifactId,
  type Binding,
  type Json,
  type LogPage,
} from "@bricole/protocol";
// Text, by wrangler.jsonc's rule: the wrapper as `build:wrapper` bundled it, not a module to run here.
// oxlint-disable-next-line import/default
import wrapperText from "../../dist/wrapper/wrapper.js";
import type { Limits } from "@bricole/protocol/limits";
import { limitsOf } from "../domain/limits";
import { loaderId, type CodeIdentity, type RuntimeConfig } from "../domain/loader-id";
import { scopedName } from "../hosting/scope";
import { selectLogs } from "../object/storage/log-read";
import { insertLogs } from "../object/storage/log-write";
import { listAllTools } from "./mcp";
import type {
  ArtifactRuntime,
  Candidate,
  MigrationOutcome,
  Receipt,
  ServeTarget,
  Served,
} from "./runtime";
import type {
  Applied,
  FacetIdentity,
  LogCapture,
  PendingFile,
  Rows,
  RunOutcome,
  ServeOutcome,
  StoredReceipt,
  Table,
} from "./wrapper/contract";

// ArtifactRuntime on Durable Object Facets loaded through the Worker Loader, a
// provisional choice. The artifact object stays the supervisor; the
// app runs as its facet "app", with a SQLite database of its own that the supervisor never reads.
// The supervisor keeps the log store, so readLogs reads its own table, not the facet.

/** The facet that holds the app's database, whichever code it runs. */
const facetName = "app";
const runnerDate = "2026-11-18";
/**
 * The wrapper keeps each call's log entries through AsyncLocalStorage, which loaded
 * code reaches only with this flag; the host's own Worker stays without Node compatibility.
 */
const wrapperFlags = ["nodejs_als"];
/**
 * A candidate's tools/list runs under these, beside no binding and no network: the installation's
 * throttles.probeCpuMs, which the candidate's loader ID carries too.
 */
const candidateLimits = (limits: Limits) =>
  ({ cpuMs: limits.throttles.probeCpuMs, subRequests: 0 }) as const;

const envNames: { readonly [B in Binding]: string } = {
  database: "DB",
  files: "FILES",
  live: "LIVE",
};

/**
 * The wrapper's RPC methods as the supervisor calls them (runtime/wrapper/index.ts). Workers RPC
 * types its stubs by deep transformation; the contract types are what actually crosses.
 */
type FacetRpc = {
  identity(): Promise<FacetIdentity>;
  serve(
    request: Request,
    expected: string,
    capture: LogCapture,
    tool?: string,
  ): Promise<ServeOutcome>;
  applied(): Promise<Applied[]>;
  epochs(from: number, count: number): Promise<number[]>;
  migrate(
    from: number,
    attempt: string,
    read: readonly number[],
    pending: readonly PendingFile[],
  ): Promise<RunOutcome>;
  receipt(position: number): Promise<StoredReceipt | null>;
  tables(): Promise<Table[]>;
  rows(table: string, page: { cursor?: string; limit: number }): Promise<Rows>;
};

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

let wrapperDigest: Promise<string> | undefined;

/** The SHA-256 of the wrapper text: a changed wrapper changes every loader ID. */
export function wrapperVersion(): Promise<string> {
  wrapperDigest ??= sha256(wrapperText);
  return wrapperDigest;
}

function configFor(
  instance: RuntimeConfig["instance"],
  bindings: readonly Binding[],
  limits: RuntimeConfig["limits"],
) {
  return {
    instance,
    env: instance === "candidate" ? [] : bindings.map((binding) => envNames[binding]),
    outbound: "none",
    limits,
  } as const satisfies RuntimeConfig;
}

/**
 * The loader ID of a revision's code as the head runs it, as a candidate runs it for the tool
 * probe, or of the runner alone when `code` is null.
 */
export async function facetLoaderId(
  artifact: ArtifactId,
  code: CodeIdentity | null,
  instance: RuntimeConfig["instance"],
  limits: RuntimeConfig["limits"] = {},
): Promise<string> {
  const bindings = code?.bindings ?? [];
  return loaderId(
    artifact,
    code,
    configFor(instance, bindings, limits),
    await wrapperVersion(),
    sha256,
  );
}

/** What the running-version check remembers, for this supervisor instance's lifetime only. */
type Known = {
  running?: string;
  wrapper?: string;
  /**
   * The instance now running is the runner alone, started by this supervisor instance's own
   * startup callback: the one fact about the facet that app code cannot have told it.
   */
  runnerStarted?: boolean;
  /** Moves on at every replacement, so a runner call can tell whether its instance changed. */
  generation: number;
  /** Runner calls in flight: while any is, nothing replaces the runner and no app code runs. */
  runnerCalls: number;
  /** App calls dispatched and not yet answered in full, body included. */
  appCalls: number;
  /** Serializes selecting a revision and reserving a call, never the app handler itself. */
  admission: Promise<void>;
  /** A runner or another revision may be waiting for the current revision's response bodies. */
  drained: Set<() => void>;
};
const known = new WeakMap<DurableObjectState, Known>();

function knownFor(state: DurableObjectState): Known {
  let memory = known.get(state);
  if (memory === undefined) {
    memory = {
      generation: 0,
      runnerCalls: 0,
      appCalls: 0,
      admission: Promise.resolve(),
      drained: new Set(),
    };
    known.set(state, memory);
  }
  return memory;
}

function moduleOf(path: string, bytes: Uint8Array): WorkerLoaderModule {
  const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const text = () => new TextDecoder().decode(bytes);
  switch (extension) {
    case "js":
    case "mjs":
      return { js: text() };
    case "cjs":
      return { cjs: text() };
    case "json":
      return { json: JSON.parse(text()) };
    case "wasm":
      return { wasm: bytes };
    default:
      return { text: text() };
  }
}

async function appModules(
  paths: readonly string[],
  module: (path: string) => Promise<Uint8Array>,
): Promise<Record<string, WorkerLoaderModule>> {
  const loaded = await Promise.all(
    paths.map(async (path) => [path, moduleOf(path, await module(path))] as const),
  );
  return Object.fromEntries(loaded);
}

/**
 * The generated entry. For the head, the platform's module is imported first, so it is evaluated
 * before any app module and captures the console before app code can log; its class has no
 * migration or receipt method. For the runner, its class alone, with no app module loaded at all.
 */
function mainModule(main: string | null, config: object): string {
  const settings = JSON.stringify(config);
  return main === null
    ? [
        'import { runnerFacet } from "./wrapper.js";',
        `export const Facet = runnerFacet(${settings});`,
      ].join("\n")
    : [
        'import { appFacet } from "./wrapper.js";',
        `import app from ${JSON.stringify(`../${main}`)};`,
        `export const Facet = appFacet(app, ${settings});`,
      ].join("\n");
}

/** The name of the tool a forwarded request calls, for its log entries: an MCP tools/call's. */
async function toolOf(request: Request): Promise<string | undefined> {
  if (request.method !== "POST" || new URL(request.url).pathname !== "/mcp") return undefined;
  try {
    const message: unknown = await request.clone().json();
    if (typeof message !== "object" || message === null) return undefined;
    const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
    return method === "tools/call" && typeof params?.name === "string" ? params.name : undefined;
  } catch {
    return undefined;
  }
}

const republished: Served = {
  ran: false,
  message:
    "This artifact was republished during your call, and nothing ran. Read discovery and call again.",
};

/** The runner alone, under the facet's name, so it holds the app's database and kv. */
async function runnerCode(artifact: ArtifactId) {
  const wrapper = await wrapperVersion();
  const id = await facetLoaderId(artifact, null, "runner");
  const code = async (): Promise<WorkerLoaderWorkerCode> => ({
    compatibilityDate: runnerDate,
    compatibilityFlags: wrapperFlags,
    mainModule: "__bricole/main.js",
    modules: {
      "__bricole/main.js": mainModule(null, { loaderId: id, wrapper, bindings: ["database"] }),
      "__bricole/wrapper.js": wrapperText,
    },
    env: {},
    globalOutbound: null,
  });
  return { id, wrapper, code };
}

/** The longest the runner waits for dispatched app calls before replacing the head regardless. */
const drainMs = 30_000;

/**
 * `response` with `done` called once its body has been read to the end or cancelled, so a call
 * counts as in flight until the app has answered in full.
 */
function untilDone(response: Response, done: () => void): Response {
  if (response.body === null) {
    done();
    return response;
  }
  let called = false;
  const once = () => {
    if (!called) {
      called = true;
      done();
    }
  };
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: ended, value } = await reader.read();
        if (ended) {
          once();
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        once();
        controller.error(error);
      }
    },
    cancel(reason) {
      once();
      return reader.cancel(reason);
    },
  });
  return new Response(body, response);
}

const migrating: Served = {
  ran: false,
  message: "This artifact is applying migrations, and nothing ran. Call again shortly.",
};

/** The tail of a loader ID, enough to tell two apart in a log line. */
const short = (id: string) => id.slice(-12);

/**
 * The facet runtime for one supervisor instance. `publish` hands an app's env.LIVE events to the
 * supervisor's stream holder, which checks and stamps each.
 */
export function facetRuntime(
  state: DurableObjectState,
  env: Env,
  publish: (channel: string, event: Json) => Promise<unknown>,
): ArtifactRuntime {
  const memory = knownFor(state);
  const limits = limitsOf(env);
  const { retention } = limits;
  const { probePages, probeTools } = limits.throttles;
  /** What the facet holds between drains, and how long a message it keeps, the store's retention. */
  const capture: LogCapture = {
    entries: retention.logEntries,
    messageBytes: retention.logMessageBytes,
  };

  const load = (id: string, code: () => Promise<WorkerLoaderWorkerCode>) =>
    env.LOADER.get(scopedName(env, id), code);

  const facet = (id: string, code: () => Promise<WorkerLoaderWorkerCode>, asRunner: boolean) =>
    state.facets.get(facetName, async () => {
      memory.running = id;
      memory.wrapper = await wrapperVersion();
      memory.runnerStarted = asRunner;
      return { class: load(id, code).getDurableObjectClass("Facet") };
    }) as unknown as FacetRpc;

  const replace = (running: string, wanted: string) => {
    state.facets.abort(facetName, new Error(`replacing ${running} with ${wanted}`));
    delete memory.running;
    delete memory.wrapper;
    delete memory.runnerStarted;
    memory.generation += 1;
  };

  /**
   * The instance migrations and receipts run in: the runner alone, which loads no app module, so
   * no app code shares the realm whose answers advance the protected history.
   * Whatever else runs is replaced first, without asking it anything: only an instance this
   * supervisor started as the runner is trusted to be one. The head's code comes back on the
   * next request that serves it.
   */
  async function runnerAlone(artifact: ArtifactId) {
    const { id, code } = await runnerCode(artifact);
    if (memory.runnerStarted !== true || memory.running !== id) await drain();
    if (memory.runnerStarted !== true || memory.running !== id) {
      console.log(
        `runner: replacing ${memory.running === undefined ? "an instance this supervisor did not start" : short(memory.running)} with the runner alone`,
      );
      replace(memory.running ?? "an unknown instance", id);
    }
    return facet(id, code, true);
  }

  /**
   * Waits for every dispatched app call to finish, so the swap to the runner aborts none of them.
   * New app calls are already held: the caller counts as a runner call before it gets here.
   */
  async function drain() {
    if (memory.appCalls === 0) return;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        memory.drained.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, drainMs);
      memory.drained.add(finish);
    });
  }

  const finishedApp = () => {
    memory.appCalls -= 1;
    if (memory.appCalls === 0) for (const resolve of memory.drained) resolve();
  };

  /**
   * One call in the runner alone. Requests that would serve app code wait it out as unavailable
   * rather than swap the head back in underneath it, and an answer is trusted only if no
   * replacement happened while it was asked, so it came from the runner it was sent to.
   */
  async function inRunner<T>(artifact: ArtifactId, call: (stub: FacetRpc) => Promise<T>) {
    memory.runnerCalls += 1;
    try {
      const stub = await runnerAlone(artifact);
      const generation = memory.generation;
      const answer = await call(stub);
      if (memory.generation !== generation)
        throw new Error(
          "the facet was replaced during a runner call, so its answer is not trusted",
        );
      return answer;
    } finally {
      memory.runnerCalls -= 1;
    }
  }

  /**
   * The instance inspection reads: whatever runs now, if it carries this host's wrapper, or the
   * runner alone. App code sharing that realm could only misreport its own artifact's rows to
   * whoever may publish it, who can read them anyway.
   */
  async function inspector(artifact: ArtifactId) {
    const { id, wrapper, code } = await runnerCode(artifact);
    let stub = facet(id, code, true);
    if (memory.wrapper !== wrapper) {
      const running = await stub.identity();
      console.log(
        `version check: facet run ${running.instance} has wrapper ${short(running.wrapper)}, host has ${short(wrapper)}`,
      );
      if (running.wrapper !== wrapper) {
        replace(running.loaderId, id);
        stub = facet(id, code, true);
      } else {
        memory.running = running.loaderId;
        memory.wrapper = wrapper;
      }
    }
    return stub;
  }

  /**
   * The instance running the head's code, replaced first when it runs anything else, or undefined
   * while a runner call holds the facet.
   */
  async function head(target: ServeTarget) {
    const wrapper = await wrapperVersion();
    const config = { loaderId: target.loaderId, wrapper, bindings: target.bindings };
    const code = async (): Promise<WorkerLoaderWorkerCode> => ({
      compatibilityDate: target.compatibilityDate,
      compatibilityFlags: wrapperFlags,
      mainModule: "__bricole/main.js",
      modules: {
        ...(await appModules([target.main, ...target.modules], target.module)),
        "__bricole/main.js": mainModule(target.main, config),
        "__bricole/wrapper.js": wrapperText,
      },
      env: {},
      globalOutbound: null,
    });
    let stub = facet(target.loaderId, code, false);
    if (memory.running !== target.loaderId) {
      const running = await stub.identity();
      console.log(
        `version check: head wants ${short(target.loaderId)}, facet run ${running.instance} runs ${short(running.loaderId)}`,
      );
      if (running.loaderId !== target.loaderId) {
        // A public release and the private head share persisted data. Finish the active code's
        // responses before loading the other version into that facet.
        if (memory.appCalls > 0) await drain();
        if (memory.runnerCalls > 0 || memory.appCalls > 0) return undefined;
        replace(running.loaderId, target.loaderId);
        stub = facet(target.loaderId, code, false);
      }
      memory.running = target.loaderId;
      memory.wrapper = wrapper;
      memory.runnerStarted = false;
    }
    return stub;
  }

  /** A candidate, loaded stateless under its own ID: no bindings, no network, no caller. */
  async function probe(candidate: Candidate) {
    const run = candidateLimits(limits);
    const id = await facetLoaderId(
      candidate.artifact,
      {
        main: candidate.main,
        modules: candidate.modules,
        compatibilityDate: candidate.compatibilityDate,
        bindings: [],
      },
      "candidate",
      run,
    );
    const worker = load(id, async () => ({
      compatibilityDate: candidate.compatibilityDate,
      mainModule: candidate.main,
      modules: await appModules(
        candidate.modules.map((module) => module.path),
        candidate.module,
      ),
      env: {},
      globalOutbound: null,
    }));
    const entrypoint = worker.getEntrypoint(undefined, { limits: run });
    return listAllTools(
      (request) => entrypoint.fetch(request),
      {
        artifact: { id: candidate.artifact, title: candidate.title, revision: candidate.revision },
      },
      { pages: probePages, tools: probeTools },
    );
  }

  return {
    async appliedMigrations(artifact) {
      return AppliedMigration.array().parse(await inRunner(artifact, (stub) => stub.applied()));
    },

    async migrate(artifact, from, attempt, pending) {
      const files: PendingFile[] = pending.map(({ name, digest, sql }) => ({ name, digest, sql }));
      const outcome = await inRunner(artifact, async (stub) => {
        // The fence: each file commits only under the epoch read here, before it is sent.
        const read = await stub.epochs(from, files.length);
        return stub.migrate(from, attempt, read, files);
      });
      return parseOutcome(outcome);
    },

    async receipt(artifact, position) {
      const found = await inRunner(artifact, (stub) => stub.receipt(position));
      return found === null ? null : (Receipted.parse(found) as Receipt);
    },

    // Nothing to create: a facet's database exists on first use, and live streams are the
    // supervisor's.
    async provision() {},

    async serve(target, request) {
      if (memory.runnerCalls > 0) return migrating;
      const tool = await toolOf(request);
      const previous = memory.admission;
      const admission = Promise.withResolvers<void>();
      memory.admission = admission.promise;
      await previous;
      let stub: FacetRpc | undefined;
      try {
        if (memory.runnerCalls > 0) return migrating;
        stub = await head(target);
        if (memory.runnerCalls > 0) return migrating;
        if (!stub)
          return { ran: false, message: "The other revision is still running. Try again shortly." };
        if (!target.current()) return republished;
        memory.appCalls += 1;
      } finally {
        admission.resolve();
      }
      let outcome: ServeOutcome;
      try {
        outcome = await stub.serve(request, target.loaderId, capture, tool);
      } catch (error) {
        finishedApp();
        throw error;
      }
      if (!outcome.ran) {
        finishedApp();
        delete memory.running;
        return republished;
      }
      if (outcome.logs.length > 0)
        insertLogs(state.storage.sql, outcome.logs, Date.now(), retention);
      for (const { channel, event } of outcome.events)
        try {
          await publish(channel, event as Json);
        } catch (error) {
          // The app's answer stands; an event that could not be delivered is the stream's loss.
          console.error(`an event on ${channel} was not delivered`, error);
        }
      return { ran: true, response: untilDone(outcome.response, finishedApp) };
    },

    async probeTools(candidate) {
      const listed = await probe(candidate);
      return listed.ok
        ? listed
        : { ok: false, error: { error: "tools-invalid", issues: listed.error } };
    },

    async readTables(artifact) {
      return TableInfo.array().parse(await (await inspector(artifact)).tables());
    },

    async readRows(artifact, table, page) {
      const read = await (
        await inspector(artifact)
      ).rows(table, {
        ...(page.cursor === undefined ? {} : { cursor: page.cursor }),
        limit: page.limit,
      });
      // RangeError is how inspection tells a caller's mistake from a failure (operations/inspect.ts).
      if (!read.ok) throw new RangeError(read.error);
      return RowPage.parse({ rows: read.rows, nextCursor: read.nextCursor });
    },

    async readLogs(_artifact, page): Promise<LogPage> {
      const before = page.cursor === undefined ? undefined : Number(page.cursor);
      if (before !== undefined && !(Number.isSafeInteger(before) && before > 0))
        throw new RangeError("bad-cursor");
      const found = selectLogs(state.storage.sql, before, page.limit + 1, Date.now(), retention);
      const entries = found.slice(0, page.limit).map((row) =>
        LogEntry.parse({
          seq: row["seq"],
          at: row["at"],
          level: row["level"],
          message: row["message"],
          ...(row["tool"] === null ? {} : { tool: row["tool"] }),
          ...(row["source"] === null ? {} : { source: row["source"], revision: row["revision"] }),
        }),
      );
      const last = entries.at(-1);
      return {
        entries,
        nextCursor: found.length > page.limit && last !== undefined ? String(last.seq) : null,
      };
    },
  };
}

const Receipted = FileRef.extend({ attempt: FileRef.shape.name });

/** The wrapper's answer, parsed before the supervisor trusts it: app code shares its isolate. */
function parseOutcome(outcome: RunOutcome): MigrationOutcome {
  const applied = AppliedMigration.array().parse(outcome.applied);
  if (outcome.ok) return { ok: true, applied };
  if ("failed" in outcome)
    return {
      ok: false,
      applied,
      failed: { name: String(outcome.failed.name), message: String(outcome.failed.message) },
    };
  return {
    ok: false,
    applied,
    conflict: {
      position: outcome.conflict.position,
      expected: FileRef.nullable().parse(outcome.conflict.expected),
      found: FileRef.nullable().parse(outcome.conflict.found),
    },
  };
}
