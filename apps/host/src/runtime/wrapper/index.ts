import { DurableObject } from "cloudflare:workers";
import { eventBytes, platformChannel } from "@bricole/protocol/constants";
import type {
  AppEvent,
  CapturedLog,
  FacetIdentity,
  LogCapture,
  PendingFile,
  Rows,
  RunOutcome,
  ServeOutcome,
  StoredReceipt,
  Table,
} from "./contract";
import { rows, tables } from "./inspect";
import { captureConsole, drain, record, within } from "./logs";
import { epochs, ledger, receipt, run } from "./runner";

// The platform's entry module around an app's server code. The
// supervisor loads it beside the app's modules and a generated main that calls `wrap`, so the app
// keeps a Worker's fetch shape and never sees a Durable Object. It holds the runner, inspection,
// log capture and the version answer, and gives app code only the bindings its revision declares:
// `DB` narrowed to sql and transactionSync, so alarms, deleteAll and the kv that holds receipts
// stay out of reach, and `LIVE`, whose events the supervisor's stream holder delivers.

/** An app's server shape: a default export with fetch(request, env, ctx). */
export type App = {
  fetch(request: Request, env: object, ctx: object): Response | Promise<Response>;
};

export type WrapConfig = Omit<FacetIdentity, "instance"> & { readonly bindings: readonly string[] };

/** Names this isolate's run of the class, so a log shows whether an idle spell replaced it. */
let instance: string | undefined;

captureConsole();

/** An event is JSON of at most 16 KiB on an app channel of 1 to 64 characters. */
function checkedEvent(channel: unknown, event: unknown): AppEvent {
  if (typeof channel !== "string" || channel.length < 1 || channel.length > 64)
    throw new TypeError("A channel is a name of 1 to 64 characters.");
  if (channel === platformChannel)
    throw new TypeError(`Only the platform publishes on ${platformChannel}.`);
  const text = JSON.stringify(event);
  if (text === undefined || new TextEncoder().encode(text).byteLength > eventBytes)
    throw new TypeError("An event is at most 16 KiB of JSON.");
  return { channel, event: JSON.parse(text) };
}

/**
 * Takes the storage and the waitUntil a facet was constructed with, and leaves neither on the
 * instance: `ctx` and `env` are replaced with undefined, so a method patched onto a class later,
 * from app code in the same isolate, cannot reach storage or its kv through `this`. Each class
 * keeps them in a private field, which only its own body can read. Code that intercepts the
 * construction itself is not stopped: that needs a locked-down realm.
 */
function seal(facet: object, ctx: DurableObjectState) {
  const kept = { storage: ctx.storage, waitUntil: ctx.waitUntil.bind(ctx) };
  for (const name of ["ctx", "env"])
    Object.defineProperty(facet, name, { value: undefined, writable: false });
  return kept;
}

function identityOf(config: WrapConfig): FacetIdentity {
  // Random values are refused at module scope, so the mark is drawn on first ask.
  instance ??= crypto.randomUUID();
  return { loaderId: config.loaderId, wrapper: config.wrapper, instance };
}

/**
 * The facet class an app's head runs as: it serves the app and answers inspection, and has no
 * migration, epoch or receipt method at all. Those belong to the runner's class alone, in a
 * worker that loads no app module.
 */
export function appFacet(app: App, config: WrapConfig) {
  return class Facet extends DurableObject {
    readonly #kept: ReturnType<typeof seal>;
    /** This facet's log entries since its last answer; other facets in the isolate keep their own. */
    readonly #logs: CapturedLog[] = [];

    constructor(ctx: DurableObjectState, env: never) {
      super(ctx, env);
      this.#kept = seal(this, ctx);
    }

    identity(): FacetIdentity {
      return identityOf(config);
    }

    #env(events: AppEvent[]): object {
      const { storage } = this.#kept;
      const env: Record<string, unknown> = {};
      if (config.bindings.includes("database"))
        env["DB"] = Object.freeze({
          sql: storage.sql,
          transactionSync: <T>(closure: () => T): T => storage.transactionSync(closure),
        });
      if (config.bindings.includes("live"))
        env["LIVE"] = Object.freeze({
          publish: async (channel: unknown, event: unknown): Promise<void> => {
            events.push(checkedEvent(channel, event));
          },
        });
      return Object.freeze(env);
    }

    /**
     * One forwarded request through the app, only while this instance still runs `expected`.
     * `tool` names the call its log entries belong to, and `capture` is how many it keeps.
     */
    async serve(
      request: Request,
      expected: string,
      capture: LogCapture,
      tool?: string,
    ): Promise<ServeOutcome> {
      if (config.loaderId !== expected) return { ran: false, running: config.loaderId };
      const events: AppEvent[] = [];
      const response = await within(tool, this.#logs, capture, async () => {
        try {
          const answer = await app.fetch(request, this.#env(events), {
            waitUntil: (promise: Promise<unknown>) => this.#kept.waitUntil(promise),
            passThroughOnException: () => undefined,
          });
          if (!(answer instanceof Response)) throw new TypeError("fetch must answer a Response.");
          return answer;
        } catch (error) {
          record("error", ["Uncaught failure:", error]);
          return new Response(null, { status: 500 });
        }
      });
      return { ran: true, response, logs: drain(this.#logs), events };
    }

    tables(): Table[] {
      return tables(this.#kept.storage.sql);
    }

    rows(table: string, page: { readonly cursor?: string; readonly limit: number }): Rows {
      return rows(this.#kept.storage.sql, table, page);
    }
  };
}

/** The runner's facet class: migrations, their fence and receipts, the ledger and inspection. */
export function runnerFacet(config: WrapConfig) {
  return class Facet extends DurableObject {
    readonly #kept: ReturnType<typeof seal>;

    constructor(ctx: DurableObjectState, env: never) {
      super(ctx, env);
      this.#kept = seal(this, ctx);
    }

    identity(): FacetIdentity {
      return identityOf(config);
    }

    applied() {
      return ledger(this.#kept.storage.sql);
    }

    epochs(from: number, count: number): number[] {
      return epochs(this.#kept.storage, from, count);
    }

    migrate(
      from: number,
      attempt: string,
      read: readonly number[],
      pending: readonly PendingFile[],
    ): RunOutcome {
      return run(this.#kept.storage, from, attempt, read, pending);
    }

    receipt(position: number): StoredReceipt | null {
      return receipt(this.#kept.storage, position);
    }

    tables(): Table[] {
      return tables(this.#kept.storage.sql);
    }

    rows(table: string, page: { readonly cursor?: string; readonly limit: number }): Rows {
      return rows(this.#kept.storage.sql, table, page);
    }
  };
}
