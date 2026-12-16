// What the supervisor and the facet wrapper say to each other over RPC. The wrapper runs in another
// isolate beside app code, so these are plain data: facets.ts imports the types, never the code.

/** What an instance runs, baked into its entry module by the supervisor. */
export type FacetIdentity = {
  /** The loader ID it was loaded under: the head's code, or the runner alone. */
  readonly loaderId: string;
  /** The SHA-256 of the wrapper text it carries, which holds the runner and inspection. */
  readonly wrapper: string;
  /** This run of the instance, drawn on its first identity answer. */
  readonly instance: string;
};

export type FileRef = { readonly name: string; readonly digest: string };
export type Applied = FileRef & { readonly appliedAt: string };
export type PendingFile = FileRef & { readonly sql: string };
export type StoredReceipt = FileRef & { readonly attempt: string };

/** The runner's answer, the same shape as ArtifactRuntime's MigrationOutcome. */
export type RunOutcome =
  | { readonly ok: true; readonly applied: readonly Applied[] }
  | {
      readonly ok: false;
      readonly applied: readonly Applied[];
      readonly failed: { readonly name: string; readonly message: string };
    }
  | {
      readonly ok: false;
      readonly applied: readonly Applied[];
      readonly conflict: {
        readonly position: number;
        readonly expected: FileRef | null;
        readonly found: FileRef | null;
      };
    };

export type LogLevel = "debug" | "info" | "log" | "warn" | "error";

/**
 * What a facet keeps of its logs between drains, sent with each call: the supervisor's retention,
 * the newest `entries` and each message long enough that the store's cut to `messageBytes` still
 * shows it was cut. The facet reads no limit of its own.
 */
export type LogCapture = { readonly entries: number; readonly messageBytes: number };

/** One console call or uncaught failure, as captured; the supervisor redacts, cuts and stores it. */
export type CapturedLog = {
  readonly at: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly tool?: string;
};

/** An event app code handed to env.LIVE during the request, for the stream holder to deliver. */
export type AppEvent = { readonly channel: string; readonly event: unknown };

/**
 * One request's outcome. `refused` means the instance no longer runs the code the supervisor
 * decided with, so no app code ran.
 */
export type ServeOutcome =
  | {
      readonly ran: true;
      readonly response: Response;
      readonly logs: readonly CapturedLog[];
      readonly events: readonly AppEvent[];
    }
  | { readonly ran: false; readonly running: string };

export type Column = {
  readonly name: string;
  readonly type: string;
  readonly notNull: boolean;
  readonly primaryKey: boolean;
};
export type Table = { readonly name: string; readonly columns: readonly Column[] };

export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [k: string]: Json };
export type Rows =
  | {
      readonly ok: true;
      readonly rows: readonly Record<string, Json>[];
      readonly nextCursor: string | null;
    }
  | { readonly ok: false; readonly error: "no-such-table" | "bad-cursor" };
