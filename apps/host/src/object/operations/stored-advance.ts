import {
  Manifest,
  Revision,
  type AppliedMigration,
  type ArtifactId,
  type BaseRef,
  type Binding,
  type ReleaseChannel,
  type ErrorBody,
  type FileRef,
  type ManifestFile,
  type Result,
} from "@bricole/protocol";
import type { Limits } from "@bricole/protocol/limits";
import { channelStale } from "../../domain/base";
import { attemptNonce, compareHistory, declaredMigrations } from "../../domain/history";
import { canonicalJson } from "../../domain/manifest";
import { limitsOf } from "../../domain/limits";
import type { ObjectContext } from "../context";
import type { ActorCaller } from "../rpc";
import {
  insertBaseRevision,
  markFromBase,
  recordBaseMove,
  setBasePending,
} from "../storage/base-write";
import { selectDivergedPositions, selectProvisioned } from "../storage/history-read";
import { recordProvisioned } from "../storage/history-write";
import { insertLogs } from "../storage/log-write";
import { readBaseServing, readHeldBase, type BasePending } from "./stored-base";
import {
  appliedHistory,
  applyMigrations,
  asAttempt,
  fileRef,
  historyStop,
  readHistory,
  reconcile,
  type HistoryStop,
} from "./stored-history";
import {
  artifactRoom,
  bundleStore,
  readArtifactHead,
  readHeadRevision,
  scheduleCleanup,
  sha256,
  type StoredRevision,
} from "./stored-bundles";
import { recordFact, type Attribution } from "./stored-events";

// How an instance comes to serve a base revision: resolve it on the base's
// object, copy the bytes it lacks into its own store, provision, check the migration lists, then
// switch in one transaction. Publish runs these with a caller; serve runs the advance with none,
// and applies the base revision's pending migrations to this instance's own database first.

/** Each declared binding no earlier revision provisioned. Never deprovisions. */
export async function provision(
  context: ObjectContext,
  artifact: ArtifactId,
  bindings: readonly Binding[],
): Promise<void> {
  const { sql } = context.storage;
  const done = new Set(selectProvisioned(sql).map((row) => row["binding"]));
  for (const binding of bindings) {
    if (done.has(binding)) continue;
    await context.runtime.provision(artifact, binding);
    recordProvisioned(sql, binding, new Date().toISOString());
  }
}

/** The base's object, which answers for its releases and released revisions. */
function baseObject(env: Env, artifact: ArtifactId) {
  return env.ARTIFACTS.get(env.ARTIFACTS.idFromName(artifact));
}

/** A released base revision as resolved: its number, whole manifest and registry JSON. */
export type Offered = {
  readonly artifact: ArtifactId;
  readonly revision: Revision;
  readonly manifest: Manifest;
  readonly registry: string | undefined;
};

export type ResolveRefusal =
  | ErrorBody<"invalid-request" | "not-found">
  | { readonly error: "unavailable"; readonly message: string };

/**
 * Resolves a manifest's base on the base's object: with `caller`, who must hold artifact.base
 * there, or for the platform's own advance with none. An artifact cannot be its own base.
 */
export async function resolveBase(
  context: ObjectContext,
  self: ArtifactId,
  caller: ActorCaller | undefined,
  ref: BaseRef,
): Promise<Result<Offered, ResolveRefusal>> {
  if (ref.artifact === self)
    return {
      ok: false,
      error: {
        error: "invalid-request",
        message: "An artifact cannot be its own base. Name another artifact's release.",
        issues: [{ path: "manifest.base.artifact", message: "this artifact itself" }],
      },
    };
  let answer;
  try {
    answer = await baseObject(context.env, ref.artifact).offerBase(caller, ref);
  } catch (error) {
    console.error(`base ${ref.artifact} did not answer`, error);
    return {
      ok: false,
      error: {
        error: "unavailable",
        message: "The base did not answer. Try again shortly.",
      },
    };
  }
  if (!answer.ok) {
    const refusal = answer.error;
    if (refusal.error !== "invalid-request")
      return {
        ok: false,
        error: {
          error: "not-found",
          message: `No artifact ${ref.artifact} that you may build on. Check manifest.base.artifact, or ask its owner to share it with you.`,
        },
      };
    const at = "channel" in ref ? "manifest.base.channel" : "manifest.base.revision";
    return {
      ok: false,
      error: {
        error: "invalid-request",
        message: refusal.message ?? "The base cannot be used.",
        issues: [{ path: at, message: refusal.message ?? "not released" }],
      },
    };
  }
  const { revision, manifest, registry } = answer.value;
  return {
    ok: true,
    value: {
      artifact: ref.artifact,
      revision: Revision.parse(revision),
      manifest: Manifest.parse(JSON.parse(manifest)),
      registry,
    },
  };
}

type CopyRefusal =
  | ErrorBody<"too-large">
  | { readonly error: "unavailable"; readonly message: string };

const unavailable = (message: string) =>
  ({ ok: false, error: { error: "unavailable", message } }) as const;

/**
 * Copies a base revision into this instance: the bytes it lacks, by digest, each checked
 * against its digest and marked as the base's, then the revision's manifest, registry and file
 * list. Idempotent and resumable: bytes already held are not asked for again. A based publish
 * passes its `publish` limits, and the bytes it adds count toward the artifact's; a base move, the
 * advance at serve, passes none and is not judged.
 */
export async function copyBase(
  context: ObjectContext,
  offered: Offered,
  publish: Limits["publish"] | undefined,
): Promise<Result<void, CopyRefusal>> {
  const { storage } = context;
  const { sql } = storage;
  if (readHeldBase(sql, offered.artifact, offered.revision) === undefined) {
    let lacking = [...new Set(offered.manifest.files.map((file) => file.digest))].filter(
      (digest) => !bundleStore(sql).has(digest),
    );
    let copied = 0;
    while (lacking.length > 0) {
      let batch;
      try {
        batch = await baseObject(context.env, offered.artifact).baseBytes(
          offered.revision,
          lacking,
        );
      } catch (error) {
        console.error(`base ${offered.artifact} did not send its bytes`, error);
        return unavailable("The base did not send its files. Try again shortly.");
      }
      if (batch.length === 0) return unavailable("The base no longer holds this revision's files.");
      for (const { digest, bytes } of batch)
        if ((await sha256(bytes)) !== digest)
          throw new Error(`the base sent bytes that are not ${digest}`);
      const stored = storage.transactionSync((): Result<void, CopyRefusal> => {
        const store = bundleStore(sql);
        const adding = batch.filter(({ digest }) => !store.has(digest));
        const refused =
          publish === undefined
            ? undefined
            : artifactRoom(
                sql,
                adding.reduce((sum, { bytes }) => sum + bytes.byteLength, 0),
                publish,
              );
        if (refused !== undefined) return { ok: false, error: refused };
        for (const { digest, bytes } of adding) {
          store.put(digest, bytes);
          markFromBase(sql, digest);
        }
        return { ok: true, value: undefined };
      });
      if (!stored.ok) return stored;
      copied += batch.length;
      const sent = new Set(batch.map(({ digest }) => digest));
      lacking = lacking.filter((digest) => !sent.has(digest));
    }
    storage.transactionSync(() =>
      insertBaseRevision(
        sql,
        offered.artifact,
        offered.revision,
        canonicalJson({ ...offered.manifest, files: undefined }),
        offered.registry,
        offered.manifest.files,
        new Date().toISOString(),
      ),
    );
    // A copy interrupted before its file list was held leaves bytes for the cleanup.
    if (copied > 0) await scheduleCleanup(storage);
  }
  return { ok: true, value: undefined };
}

/** A base revision's preview file and its bytes, checked against its digest. */
export type BasePreview = { readonly file: ManifestFile; readonly bytes: Uint8Array };

/**
 * The preview a based create shows until its first serve: the offered base revision's preview
 * file and bytes, or undefined when the instance names its own, the base names none, or the base
 * did not send them intact. A cover never refuses a create: without one, the first serve copies it.
 * The base sends them as it sends an advance's copy, so no viewer needs a grant on the base.
 */
export async function fetchBasePreview(
  context: ObjectContext,
  own: Manifest,
  offered: Offered,
): Promise<BasePreview | undefined> {
  const path = own.preview === undefined ? offered.manifest.preview : undefined;
  const file =
    path === undefined ? undefined : offered.manifest.files.find((listed) => listed.path === path);
  if (file === undefined) return undefined;
  try {
    const batch = await baseObject(context.env, offered.artifact).baseBytes(offered.revision, [
      file.digest,
    ]);
    const sent = batch.find(({ digest }) => digest === file.digest);
    if (sent !== undefined && (await sha256(sent.bytes)) === file.digest)
      return { file, bytes: sent.bytes };
    console.error(`base ${offered.artifact} did not send its preview ${file.digest} intact`);
  } catch (error) {
    console.error(`base ${offered.artifact} did not send its preview`, error);
  }
  return undefined;
}

/** What this supervisor instance remembers of its channel, for its own lifetime only. */
type ChannelMemory = {
  revision?: Revision;
  checkedAt?: number;
  target?: Revision | undefined;
  missing: boolean;
};
const channels = new WeakMap<DurableObjectState, ChannelMemory>();
const advancing = new WeakMap<DurableObjectState, Promise<void>>();

function channelMemory(state: DurableObjectState): ChannelMemory {
  let memory = channels.get(state);
  if (memory === undefined) {
    memory = { missing: false };
    channels.set(state, memory);
  }
  return memory;
}

/**
 * Whether the channel head revision `head` follows, or its base, did not answer at the last
 * resolution. A resolution made for another head says nothing of this one: a publish that pins
 * clears it.
 */
export function channelMissing(state: DurableObjectState, head: Revision): boolean {
  const memory = channels.get(state);
  return memory?.revision === head && memory.missing;
}

/** Asks the base's object where `channel` points now, and remembers the answer for `head`. */
async function resolveChannel(
  context: ObjectContext,
  memory: ChannelMemory,
  head: Revision,
  base: ArtifactId,
  channel: ReleaseChannel,
): Promise<Revision | undefined> {
  memory.revision = head;
  memory.checkedAt = Date.now();
  try {
    memory.target = await baseObject(context.env, base).releaseTarget(channel);
  } catch (error) {
    console.error(`base ${base} did not answer for channel ${channel}`, error);
    memory.target = undefined;
  }
  memory.missing = memory.target === undefined;
  return memory.target;
}

/**
 * Moves a based head to the base revision it should serve before a request on its origin is
 * answered: the one revision 1 recorded at the first serve after a create, or a followed channel's
 * target, asked of the base at most once a minute. Every request waits behind the one advance in
 * flight, so each is served by one base revision. A failure leaves the instance on what it had.
 */
export function settleBase(context: ObjectContext): Promise<void> {
  const running = advancing.get(context.state);
  if (running !== undefined) return running;
  const started = advance(context).finally(() => advancing.delete(context.state));
  advancing.set(context.state, started);
  return started;
}

async function advance(context: ObjectContext): Promise<void> {
  const { storage } = context;
  const { sql } = storage;
  const head = readHeadRevision(sql);
  const base = head?.base;
  if (head === undefined || base === undefined) return;
  const { serving, pending } = readBaseServing(sql);
  const now = Date.now();
  let target: Revision;
  let cause: "create" | "release";
  const channel = base.channel;
  if (serving === undefined && (pending === undefined || channel === undefined)) {
    target = base.revision;
    cause = "create";
  } else {
    if (channel === undefined) return;
    const memory = channelMemory(context.state);
    if (memory.revision !== head.revision || channelStale(memory.checkedAt, now))
      await resolveChannel(context, memory, head.revision, base.artifact, channel);
    if (serving === undefined) {
      // A first advance that did not complete asks the channel again, so a revision released
      // after the one revision 1 recorded is tried in its place. A channel that did not
      // answer leaves the move pending where it is.
      target = memory.target ?? pending?.revision ?? base.revision;
      cause = target === base.revision ? "create" : "release";
    } else {
      if (memory.target === undefined) return;
      if (memory.target === serving) {
        // The channel came back to what the head serves: a move it no longer asks for is not
        // pending, so releasing the blocked revision again is tried again.
        if (pending !== undefined) clearPending(context, head.revision, serving);
        return;
      }
      target = memory.target;
      cause = "release";
    }
  }
  // A move that would fail the same way again waits for another target or a publish.
  if (pending?.revision === target) {
    if (pending.reason !== "retrying") return;
    if (!channelStale(Date.parse(pending.at), now)) return;
  }

  const block = (
    reason: BasePending["reason"],
    message: string,
    failed?: BasePending["failed"],
  ) => {
    const at = new Date().toISOString();
    storage.transactionSync(() => {
      if (readArtifactHead(sql)?.head !== head.revision) return;
      setBasePending(
        sql,
        JSON.stringify({
          revision: target,
          at,
          ...(failed === undefined ? {} : { failed }),
          reason,
        }),
      );
      insertLogs(
        sql,
        [{ at, level: "error", message: `Platform: ${message}` }],
        now,
        limitsOf(context.env).retention,
      );
      if (reason !== "retrying")
        recordFact(sql, standing(head), {
          type: "base.blocked",
          refs: { revision: head.revision, to: target, reason },
        });
    });
  };

  const resolved = await resolveBase(context, head.id, undefined, {
    artifact: base.artifact,
    revision: target,
  });
  if (!resolved.ok) {
    block("retrying", `base revision ${target} could not be resolved; retrying.`);
    return;
  }
  const copied = await copyBase(context, resolved.value, undefined);
  if (!copied.ok) {
    block("retrying", `base revision ${target} could not be copied: ${copied.error.message ?? ""}`);
    return;
  }
  const manifest = resolved.value.manifest;
  const declaresDatabase = (manifest.bindings ?? []).includes("database");
  // The authority at serve is recorded acts, not a grant: the head that asked, and the base
  // revision it serves, are still the ones this advance started from.
  const unchanged = () =>
    readArtifactHead(sql)?.head === head.revision && readBaseServing(sql).serving === serving;
  const migrated = await migrateTo(context, head.id, target, manifest, unchanged);
  if (migrated !== "done") {
    if (migrated !== "stopped") block(migrated.reason, migrated.message, migrated.failed);
    return;
  }
  // The channel's target lives on the base's object, which no transaction here can read, so it is
  // asked again after the migrations, as the last await before the switch. A release can still
  // move the channel between this answer and the switch: the instance then serves a target the
  // channel has left until its next resolution, at most a minute later, advances it again. A channel
  // that moved elsewhere already leaves the next request to start over from where it points now.
  if (cause === "release" && channel !== undefined) {
    const still = await resolveChannel(
      context,
      channelMemory(context.state),
      head.revision,
      base.artifact,
      channel,
    );
    // Abandoned: the next request starts over from the target just remembered.
    if (still !== target) return;
  }

  const switched = storage.transactionSync((): boolean => {
    // The authority is recorded acts: the head that asked, and the target still being the one.
    const current = readHeadRevision(sql);
    if (current?.revision !== head.revision) return false;
    if (readBaseServing(sql).serving !== serving) return false;
    // A publish may have claimed a position, or a divergence been recorded, while the channel was
    // asked: the next request settles it first.
    const declared = declaredMigrations(manifest);
    if (heldBy(sql, declared, declaresDatabase) !== undefined) return false;
    if (declaresDatabase) {
      const verdict = compareHistory("based", appliedHistory(sql), declared);
      if (verdict.kind === "conflict" || (verdict.kind === "apply" && verdict.pending.length > 0))
        return false;
    }
    const at = new Date().toISOString();
    recordBaseMove(sql, {
      revision: head.revision,
      artifact: base.artifact,
      baseRevision: target,
      cause,
      at,
    });
    recordFact(sql, standing(head), {
      type: "base.moved",
      refs: {
        revision: head.revision,
        ...(serving === undefined ? {} : { from: serving }),
        to: target,
        cause,
      },
    });
    return true;
  });
  if (!switched) return;
  // What the head serves moved, its preview and listing request with it: the listing delivery
  // re-sends its display row, after a first serve too.
  await context.wake();
  if (serving === undefined) return;
  try {
    await context.notify({
      type: "published",
      revision: head.revision,
      base: { artifact: base.artifact, revision: target },
    });
  } catch (error) {
    console.error(`the published notice after base move to ${target} was not delivered`, error);
  }
}

/** Clears a pending move while the head and the base revision it serves are still these. */
function clearPending(context: ObjectContext, head: Revision, serving: Revision): void {
  const { sql } = context.storage;
  context.storage.transactionSync(() => {
    if (readArtifactHead(sql)?.head !== head || readBaseServing(sql).serving !== serving) return;
    setBasePending(sql, null);
  });
}

type Blocked = {
  readonly reason: BasePending["reason"];
  readonly message: string;
  readonly failed?: BasePending["failed"];
};

const retrying = (message: string): Blocked => ({
  reason: "retrying",
  message,
});

/**
 * Steps 2 and 3 of an advance with no caller: provision what the base revision declares, then
 * apply its pending migrations to this instance's database, each recorded with the base revision
 * that supplied it. "stopped" when the authority lapsed, which records nothing: the next request
 * starts over.
 */
async function migrateTo(
  context: ObjectContext,
  artifact: ArtifactId,
  target: Revision,
  manifest: Manifest,
  unchanged: () => boolean,
): Promise<"done" | "stopped" | Blocked> {
  const { sql } = context.storage;
  const declaresDatabase = (manifest.bindings ?? []).includes("database");
  // Abandoned claims are settled first, whatever the target declares, as publish does.
  const declared = declaredMigrations(manifest);
  if (!(await reconcile(context)))
    return retrying(
      `the migration receipts could not be read before base revision ${target}; retrying.`,
    );
  const held = heldBy(sql, declared, declaresDatabase);
  if (held !== undefined)
    return retrying(
      held.reason === "in-progress"
        ? `another migration is running at position ${held.position}; base revision ${target} waits for it.`
        : `the migration history and the database's receipts disagree at position ${held.position}, so base revision ${target} waits until an owner repairs it.`,
    );
  if (!declaresDatabase) {
    await provision(context, artifact, manifest.bindings ?? []);
    return "done";
  }
  const verdict = compareHistory("based", appliedHistory(sql), declared);
  if (verdict.kind === "conflict")
    return {
      reason: "differs",
      message: `base revision ${target}'s migrations are of another lineage than this database's at position ${verdict.position}; it stays on what it serves.`,
    };
  await provision(context, artifact, manifest.bindings ?? []);
  if (verdict.kind !== "apply" || verdict.pending.length === 0) return "done";
  if (!unchanged()) return "stopped";
  const attempt = attemptNonce(Date.now(), crypto.randomUUID());
  const applied: AppliedMigration[] = [];
  const stop = await asAttempt(context, attempt, () =>
    applyMigrations(
      context,
      {
        attempt,
        from: verdict.from,
        pending: verdict.pending,
        baseRevision: target,
        authority: () => (unchanged() ? undefined : "stopped"),
      },
      applied,
    ),
  );
  if (stop === undefined) return "done";
  switch (stop.kind) {
    case "refused":
      return "stopped";
    case "failed":
      return {
        reason: "migration-failed",
        message: `migration ${stop.failed.name} of base revision ${target} failed: ${stop.failed.message} It is not tried again until the base releases another revision or this artifact is published.`,
        failed: stop.failed,
      };
    case "conflict":
      return {
        reason: "differs",
        message: `the database holds another migration than base revision ${target}'s at position ${stop.position}; it stays on what it serves.`,
      };
    case "fenced":
      return retrying(
        `the receipt at position ${stop.position} was settled while ${stop.file.name} was sent; retrying.`,
      );
    case "held":
      return stop.reason === "differs"
        ? {
            reason: "differs",
            message: `another migration was applied at position ${stop.position} than base revision ${target}'s; it stays on what it serves.`,
          }
        : retrying(
            `another migration is running at position ${stop.position}; base revision ${target} waits for it.`,
          );
    case "missing":
      return retrying(
        `base revision ${target}'s migration ${stop.file.name} is not held; retrying.`,
      );
    case "unanswered":
      return retrying(`the runtime did not say whether ${stop.file.name} was applied; retrying.`);
  }
}

/**
 * What holds a move to a target. A claim still running holds any target. A recorded divergence
 * holds only a target that declares database: one without applies nothing, and nothing but an
 * owner's repair clears a divergence, so it would otherwise wedge the instance on what it serves.
 */
function heldBy(
  sql: SqlStorage,
  declared: readonly FileRef[],
  declaresDatabase: boolean,
): HistoryStop | undefined {
  const stop = historyStop(sql, declared);
  if (stop === undefined || declaresDatabase || stop.reason === "in-progress") return stop;
  // The claim at a diverged position stays pending until that repair; it is not running.
  const diverged = new Set(selectDivergedPositions(sql).map(({ position }) => Number(position)));
  const running = readHistory(sql).find(
    (row) => row.state === "pending" && !diverged.has(row.position),
  );
  return running === undefined
    ? undefined
    : { reason: "in-progress", position: running.position, held: fileRef(running), found: null };
}

/** No caller was present: the platform acted on what the head revision recorded. */
function standing(head: StoredRevision): Attribution {
  return {
    actor: head.author,
    ...(head.via === undefined ? {} : { via: head.via }),
    credential: { kind: "standing", revision: head.revision },
  };
}
