import type {
  AppContext,
  AppliedMigration,
  ArtifactId,
  Binding,
  Digest,
  FileRef,
  LogPage,
  Page,
  Revision,
  Result,
  RowPage,
  TableInfo,
  ToolIssue,
} from "@bricole/protocol";

// What the supervisor calls to run an artifact's code against its storage. Durable
// Object Facets loaded through the Worker Loader fill it, in facets.ts
// (provisional); a revision without server code never reaches
// it, since the supervisor serves its files from the bundle store.
// Only the artifact object calls it, after its grant check: the edge never imports runtime/.

export type Migration = { readonly name: string; readonly digest: Digest; readonly sql: string };

export type MigrationOutcome =
  | { readonly ok: true; readonly applied: readonly AppliedMigration[] }
  | {
      readonly ok: false;
      readonly applied: readonly AppliedMigration[];
      readonly failed: { readonly name: string; readonly message: string };
    }
  | {
      readonly ok: false;
      readonly applied: readonly AppliedMigration[];
      readonly conflict: {
        readonly position: number;
        readonly expected: FileRef | null;
        readonly found: FileRef | null;
      };
    };

export type Receipt = FileRef & { readonly attempt: string };

export type ServeTarget = {
  readonly artifact: ArtifactId;
  readonly revision: Revision;
  /** Names the loaded code by its content: `<art_id>:sha256(code ‖ runtime config ‖ wrapper)`. */
  readonly loaderId: string;
  readonly main: string;
  /** The other code files `main` imports, by their paths in the manifest: the loader takes all at once. */
  readonly modules: readonly string[];
  readonly compatibilityDate: string;
  /** Reads a module's bytes from the bundle store, by its path in the manifest. */
  readonly module: (path: string) => Promise<Uint8Array>;
  readonly bindings: readonly Binding[];
  /** Who is asking and what the app may act as. */
  readonly context: AppContext;
  /**
   * Asked immediately before dispatch, after every await: false when the head moved since the
   * decision, and then nothing runs.
   */
  readonly current: () => boolean;
};

/**
 * What serving did. `ran: false` means no app code ran, as the runtime itself knows it: never an
 * app's own answer, whatever its status or body.
 */
export type Served =
  | { readonly ran: true; readonly response: Response }
  | { readonly ran: false; readonly message: string };

/** A revision's server code before it is head, as publish step 8 probes it. */
export type Candidate = {
  readonly artifact: ArtifactId;
  readonly revision: Revision;
  readonly title: string;
  readonly main: string;
  /** Every code file the loader takes, `main` included, with its digest, which names the load. */
  readonly modules: readonly { readonly path: string; readonly digest: Digest }[];
  readonly compatibilityDate: string;
  /** Reads a module's bytes from the bundle store, by its path in the manifest. */
  readonly module: (path: string) => Promise<Uint8Array>;
};

export type ProbeRefusal =
  | { readonly error: "tools-invalid"; readonly issues: readonly ToolIssue[] }
  | { readonly error: "unavailable"; readonly message: string };

export interface ArtifactRuntime {
  /** The ledger beside the app's tables, in order. The host reconciles it; it is not the authority. */
  appliedMigrations(artifact: ArtifactId): Promise<readonly AppliedMigration[]>;

  /**
   * Applies `pending` in order, the first at position `from`, in the instance that holds the
   * database, running the platform's runner alone: no app code shares its realm. Each file runs under the runner's rule
   * and commits atomically with its ledger row and its receipt for `attempt`, only while no receipt
   * exists at its position and the fence has not shut `attempt` out. Stops at the first failure or
   * conflict and reports what it applied.
   */
  migrate(
    artifact: ArtifactId,
    from: number,
    attempt: string,
    pending: readonly Migration[],
  ): Promise<MigrationOutcome>;

  /**
   * The protected receipt at one position, written atomically with that file's DDL in storage app
   * code cannot reach; null if none, and final behind the adapter's fence. Throws when it cannot
   * answer, which the host treats as indeterminate.
   */
  receipt(artifact: ArtifactId, position: number): Promise<Receipt | null>;

  /** Provisions a binding the first time any revision declares it. Idempotent. Never deprovisions. */
  provision(artifact: ArtifactId, binding: Binding): Promise<void>;

  /**
   * Runs one request through the head's server module, with only its declared bindings, after the
   * running-version check. The request is the forwarded one domain/forward.ts builds.
   */
  serve(target: ServeTarget, request: Request): Promise<Served>;

  /**
   * The isolated probe at publish step 8: the candidate's whole tools/list, from its server
   * module loaded as an isolate of its own, with no bindings, no network and no caller, never the
   * instance serving the head. The entries still go through toolIssues; a list that is incomplete
   * answers its issues, and a runtime that cannot probe answers unavailable.
   */
  probeTools(
    candidate: Candidate,
  ): Promise<Result<readonly Record<string, unknown>[], ProbeRefusal>>;

  /** Read-only views for storage inspection. The platform composes every query. */
  readTables(artifact: ArtifactId): Promise<readonly TableInfo[]>;
  readRows(artifact: ArtifactId, table: string, page: Page): Promise<RowPage>;

  /** What the app's code logged, and its uncaught failures, newest first. */
  readLogs(artifact: ArtifactId, page: Page): Promise<LogPage>;
}
