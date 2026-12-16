import {
  codePaths,
  type Action,
  type AppContext,
  type ArtifactId,
  type Binding,
  type Digest,
  type Manifest,
  Revision,
  type Role,
  type ToolRegistry,
} from "@bricole/protocol";
import { anonymousViewer } from "../../domain/share-link";
import { facetLoaderId } from "../../runtime/facets";
import type { ServeTarget } from "../../runtime/runtime";
import { limitsOf } from "../../domain/limits";
import type { ObjectContext } from "../context";
import type { Caller } from "../rpc";
import { insertLogs } from "../storage/log-write";
import {
  readArtifactHead,
  readBlobBytes,
  readHeadRevision,
  readServedManifest,
} from "./stored-bundles";
import { heldTools, readBaseServing } from "./stored-base";
import { registryOf } from "./stored-tools";

// What every path into app code shares (each operation may import a stored-<area>.ts):
// the head's code as the runtime needs it, the AppContext a caller is forwarded as, and the target
// the runtime runs. serve.ts, tools.ts and inspection read the head here; publish's candidate goes
// through ArtifactRuntime.probeTools instead.

/** A revision's server code and what it was published with, as the runtime loads it. */
export type Code = {
  readonly id: ArtifactId;
  /**
   * Whose loader ID the code runs under: the artifact's own, or for a based head its base's, so
   * every instance of one base revision's code shares one Dynamic Worker.
   */
  readonly loaderArtifact: ArtifactId;
  readonly revision: Revision;
  /**
   * For a based head, the base revision this code was read from, in the same read: the runtime's
   * fence compares it, never a later read of `base_serving`.
   */
  readonly baseRevision: Revision | undefined;
  readonly title: string;
  /** Absent for a static revision. */
  readonly server:
    | {
        readonly main: string;
        readonly modules: readonly string[];
        readonly compatibilityDate: string;
      }
    | undefined;
  readonly bindings: readonly Binding[];
  /** Each code file's digest, by its path in the manifest. */
  readonly digests: ReadonlyMap<string, Digest>;
  /** A code file's bytes from the bundle store, by its path in the manifest. */
  readonly module: (path: string) => Promise<Uint8Array>;
};

/** The head as the runtime and the tool gate need it. */
export type HeadCode = Code & {
  readonly mcp: boolean;
  /** The head's stored registry; empty without mcp. */
  readonly registry: ToolRegistry;
};

/** Code as the runtime loads it from a manifest, its bytes read from the bundle store. */
export function codeOf(
  sql: SqlStorage,
  identity: { readonly id: ArtifactId; readonly revision: Revision; readonly title: string },
  manifest: Manifest,
  base?: { readonly artifact: ArtifactId; readonly revision: Revision },
): Code {
  const code = codePaths(manifest);
  const digests = new Map(
    manifest.files.filter((file) => code.has(file.path)).map((file) => [file.path, file.digest]),
  );
  return {
    id: identity.id,
    revision: identity.revision,
    title: identity.title,
    loaderArtifact: base?.artifact ?? identity.id,
    baseRevision: base?.revision,
    server:
      manifest.server === undefined
        ? undefined
        : {
            main: manifest.server.main,
            modules: manifest.server.modules ?? [],
            compatibilityDate: manifest.server.compatibilityDate,
          },
    bindings: manifest.bindings ?? [],
    digests,
    module: async (path) => {
      const digest = digests.get(path);
      const bytes = digest === undefined ? undefined : readBlobBytes(sql, digest);
      if (bytes === undefined) throw new Error(`code file ${path} is not in the bundle store`);
      return bytes;
    },
  };
}

/** The head's code and registry, or undefined before any revision. */
export function readHeadCode(sql: SqlStorage): HeadCode | undefined {
  const head = readHeadRevision(sql);
  if (head === undefined) return undefined;
  // A based head runs its effective manifest and its base revision's registry; before its first
  // move it has only its own files, and no code.
  const served = readServedManifest(sql, head.revision);
  const manifest = served?.manifest ?? head.manifest;
  const tools = served?.base === undefined ? head.tools : heldTools(served.base.held);
  return {
    ...codeOf(sql, head, manifest, served?.base),
    mcp: manifest.mcp === true,
    registry: registryOf(tools ?? []),
  };
}

/**
 * Who is asking, as app code receives it: the caller's actor, role and effective actions, or for a
 * share-link visit the anonymous viewer, which names no one.
 */
export async function viewerContext(
  context: ObjectContext,
  caller: Caller,
  code: Code,
  role: Role,
  actions: ReadonlySet<Action>,
): Promise<AppContext | undefined> {
  const artifact = { id: code.id, title: code.title, revision: code.revision };
  if ("visit" in caller) return { artifact, viewer: anonymousViewer(actions) };
  const [named] = await context.directory.named([caller.actor]);
  if (named === undefined) return undefined;
  return {
    artifact,
    // The viewer names the person, never the connection a delegated caller came through.
    viewer: { id: named.id, label: named.label, kind: named.kind, role, actions: [...actions] },
  };
}

/**
 * What the runtime runs for the head's `code`, as the caller `context` names. Its `current` reads
 * the head again, so the runtime can refuse at dispatch if a publish moved it since the decision.
 */
export async function serveTarget(
  sql: SqlStorage,
  code: Code & { readonly server: NonNullable<Code["server"]> },
  context: AppContext,
): Promise<ServeTarget> {
  const { bindings, baseRevision } = code;
  const digest = (path: string) => {
    const found = code.digests.get(path);
    if (found === undefined) throw new Error(`no digest for code file ${path}`);
    return found;
  };
  const loaderId = await facetLoaderId(
    code.loaderArtifact,
    {
      main: code.server.main,
      modules: [code.server.main, ...code.server.modules].map((path) => ({
        path,
        digest: digest(path),
      })),
      compatibilityDate: code.server.compatibilityDate,
      bindings,
    },
    "head",
  );
  return {
    artifact: code.id,
    revision: code.revision,
    loaderId,
    main: code.server.main,
    modules: code.server.modules,
    compatibilityDate: code.server.compatibilityDate,
    module: code.module,
    bindings,
    context,
    // A follower's head stays while its base revision moves, so the base revision the code was read
    // from is checked too.
    current: () =>
      readArtifactHead(sql)?.head === code.revision &&
      (baseRevision === undefined || readBaseServing(sql).serving === baseRevision),
  };
}

/**
 * Records, in the artifact's own log, why the platform could not use an answer of its code, so
 * whoever may publish it can see why a call failed.
 */
export function logPlatformFailure(
  context: ObjectContext,
  tool: string | undefined,
  message: string,
): void {
  insertLogs(
    context.storage.sql,
    [{ at: new Date().toISOString(), level: "error", message: `Platform: ${message}`, tool }],
    Date.now(),
    limitsOf(context.env).retention,
  );
}

/**
 * Publish step 8's probe: the candidate `manifest`'s whole tools/list, read by the
 * runtime from an isolate of its own, never the instance serving the head. Named as the revision
 * it would become, under the head's title.
 */
export async function probeCandidate(
  context: ObjectContext,
  manifest: Manifest,
): ReturnType<ObjectContext["runtime"]["probeTools"]> {
  const { sql } = context.storage;
  const head = readHeadRevision(sql);
  if (head === undefined || manifest.server === undefined)
    return { ok: false, error: { error: "unavailable", message: "There is no code to probe." } };
  const code = codeOf(sql, { ...head, revision: Revision.parse(head.revision + 1) }, manifest);
  const main = manifest.server.main;
  return context.runtime.probeTools({
    artifact: code.id,
    revision: code.revision,
    title: code.title,
    main,
    modules: [main, ...(manifest.server.modules ?? [])].map((path) => {
      const digest = code.digests.get(path);
      if (digest === undefined) throw new Error(`code file ${path} is not in the manifest`);
      return { path, digest };
    }),
    compatibilityDate: manifest.server.compatibilityDate,
    module: code.module,
  });
}
