import {
  Revision,
  ToolList,
  toolRegistryOf,
  type AppliedMigration,
  type Digest,
  type ErrorBody,
  type FileRef,
  type Manifest,
  type PublishRequest,
  type Result,
  type ToolIssue,
} from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import { limitsOf } from "../../domain/limits";
import {
  attemptNonce,
  compareHistory,
  declaredMigrations,
  type PublishKind,
} from "../../domain/history";
import {
  canonicalJson,
  judgeManifest,
  listIssues,
  missingDigests,
  removedActions,
} from "../../domain/manifest";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { clearBaseServing, insertRevisionBase, recordBaseMove } from "../storage/base-write";
import { baseCollisions, effectiveManifest } from "../../domain/base";
import { copyBase, provision, resolveBase, type Offered } from "./stored-advance";
import {
  appliedHistory,
  applyMigrations,
  asAttempt,
  historyStop,
  reconcile,
} from "./stored-history";
import { readBaseServing, recordedManifest } from "./stored-base";
import { selectFirstWithManifest, selectRevisionTools } from "../storage/revision-read";
import { advanceHead, insertRevision } from "../storage/revision-write";
import {
  decodeInline,
  inlineBytes,
  headBindings,
  jsonRefusal,
  ownsDigest,
  readArtifactHead,
  readHeadRevision,
  readStoredRevision,
  scheduleCleanup,
  sha256,
  sizeRefusal,
  statementRefusal,
  storeInline,
  viewOf,
  type StoredRevision,
} from "./stored-bundles";
import { probeCandidate } from "./stored-runtime";
import { roleOf } from "./stored";
import { attributionOf, recordFact } from "./stored-events";
import { encode, publishRecord, type PublishRecord, type Wire } from "./stored-wire";

// Publish, in nine steps. Steps 1–4 run in supervisor transactions that write
// nothing but inline content, and inline bytes are decoded only once the gate has passed; steps
// 5–8 await the runtime, so other requests may interleave there; step 9, the final
// compare-and-swap, decides everything again and is the only step that activates anything. Every
// branch follows what the manifest declares, never which app published it.

export type PublishInput = {
  readonly expected: Revision;
  readonly request: PublishRequest;
};

/** The publish answer as the object releases it, its registry as stored; the edge adds `url`. */
type PublishView = PublishRecord;

type Refusal = ErrorBody<
  | "invalid-request"
  | "too-large"
  | "stale-revision"
  | "missing-content"
  | "migration-conflict"
  | "migration-failed"
  | "tools-invalid"
  | "unavailable"
>;

export type PublishResult = Result<Wire<PublishView>, Denied | Refusal>;

const decidePublish = (sql: SqlStorage, caller: ActorCaller) =>
  decideArtifact("artifact.publish", roleOf(sql, caller), caller.credential, headBindings(sql));

const refuse = (error: Refusal): { readonly ok: false; readonly error: Refusal } => ({
  ok: false,
  error,
});

function missingFiles(sql: SqlStorage, manifest: Manifest) {
  const missing = missingDigests(manifest, (digest) => ownsDigest(sql, digest));
  if (missing.length > 0)
    return refuse({
      error: "missing-content",
      message: `The host lacks ${missing.length} of this manifest's files. Upload them by digest, then send the same publish again.`,
      missing,
    });
  return undefined;
}

function stale(current: Revision, expected: Revision, applied: readonly AppliedMigration[]) {
  return refuse({
    error: "stale-revision",
    message: `Revision ${current} is the head now, not ${expected}. Read it, reapply your change and publish again naming revision ${current}.`,
    currentRevision: current,
    ...(applied.length > 0 ? { applied: [...applied] } : {}),
  });
}

/**
 * A retry after a lost answer: the head is `expected + 1`, and this caller, through the same
 * connection, published it with this manifest and title. A different connection must re-read.
 */
function replayed(
  sql: SqlStorage,
  caller: ActorCaller,
  expected: Revision,
  manifestDigest: Digest,
  title: string | undefined,
): StoredRevision | undefined {
  const head = readHeadRevision(sql);
  if (head === undefined || head.revision !== expected + 1) return undefined;
  const before = readStoredRevision(sql, expected);
  const same =
    head.author === caller.actor &&
    head.via === caller.via &&
    head.manifestDigest === manifestDigest &&
    head.title === (title ?? before?.title);
  return same ? head : undefined;
}

type Gated =
  | { readonly kind: "go"; readonly head: StoredRevision }
  | { readonly kind: "replay"; readonly stored: StoredRevision };

/**
 * Steps 1 and 2, decided again wherever the publish commits: the grant first, so a caller who
 * cannot publish never learns the head; then the head, or the original answer for a retry.
 */
function gateAndHead(
  sql: SqlStorage,
  caller: ActorCaller,
  input: PublishInput,
  manifestDigest: Digest,
  applied: readonly AppliedMigration[],
): Result<Gated, Denied | Refusal> {
  const allowed = decidePublish(sql, caller);
  // A revoked publisher learns no head and no migration list, and activates nothing.
  if (!allowed.ok) return allowed;
  const head = readHeadRevision(sql);
  if (head === undefined) return { ok: false, error: { error: "not-found" } };
  if (head.revision === input.expected) return { ok: true, value: { kind: "go", head } };
  const stored = replayed(sql, caller, input.expected, manifestDigest, input.request.title);
  if (stored !== undefined) return { ok: true, value: { kind: "replay", stored } };
  return stale(head.revision, input.expected, applied);
}

type Conflict = Extract<Refusal, { error: "migration-conflict" }>;

function conflict(
  reason: Conflict["reason"],
  position: number,
  expected: FileRef | null,
  found: FileRef | null,
  applied: readonly AppliedMigration[],
): { readonly ok: false; readonly error: Refusal } {
  const at = `position ${position}`;
  const messages: { readonly [R in Conflict["reason"]]: string } = {
    differs: `The migration list differs from the applied history at ${at}: it holds ${expected?.name ?? "nothing"}, and this list has ${found?.name ?? "nothing"}. Applied files never change: restore ${expected?.name ?? "the list"} there and put your change in a new file after it.`,
    behind: `The migration list is behind the applied history: it lacks ${expected?.name ?? "a file"} at ${at}. List every applied file, then your new ones.`,
    "in-progress": `Another publish is applying the migration at ${at}. Retry after it finishes.`,
    "history-diverged": `The migration history and the database's receipts disagree at ${at}, so nothing is published until an owner repairs it. The artifact keeps serving its head.`,
  };
  return refuse({
    error: "migration-conflict",
    message: messages[reason],
    conflict: { position, expected, found },
    reason,
    applied: [...applied],
  });
}

/**
 * What every publish checks of the history, whatever it declares: a recorded
 * divergence stops it, and so does a position another attempt holds pending. Run after
 * reconciliation and again at the final compare-and-swap.
 */
function historyGuard(
  sql: SqlStorage,
  declared: readonly FileRef[],
  applied: readonly AppliedMigration[],
): Result<void, Refusal> {
  const stop = historyStop(sql, declared);
  if (stop === undefined) return { ok: true, value: undefined };
  return conflict(stop.reason, stop.position, stop.held, stop.found, applied);
}

type Plan =
  | {
      readonly kind: "apply";
      readonly from: number;
      readonly pending: readonly FileRef[];
    }
  | { readonly kind: "ahead"; readonly ahead: readonly FileRef[] };

/** Step 5's comparison, for a revision that declares database: H against M. */
function planMigrations(
  sql: SqlStorage,
  kind: PublishKind,
  declared: readonly FileRef[],
  applied: readonly AppliedMigration[],
): Result<Plan, Refusal> {
  const verdict = compareHistory(kind, appliedHistory(sql), declared);
  if (verdict.kind === "conflict")
    return conflict(verdict.reason, verdict.position, verdict.expected, verdict.found, applied);
  return { ok: true, value: verdict };
}

/** Step 7: each pending file at its position, one at a time, under this attempt's claim. */
async function applyPending(
  context: ObjectContext,
  caller: ActorCaller,
  attempt: string,
  plan: Extract<Plan, { kind: "apply" }>,
  baseRevision: Revision | undefined,
  applied: AppliedMigration[],
): Promise<Result<void, Refusal | Denied>> {
  const { sql } = context.storage;
  const stop = await applyMigrations(
    context,
    {
      attempt,
      from: plan.from,
      pending: plan.pending,
      baseRevision,
      authority: () => {
        const allowed = decidePublish(sql, caller);
        return allowed.ok ? undefined : allowed.error;
      },
    },
    applied,
  );
  if (stop === undefined) return { ok: true, value: undefined };
  switch (stop.kind) {
    case "refused":
      return { ok: false, error: stop.refusal };
    case "missing":
      // An unlisted upload may have been cleaned up since step 4; the client uploads it again.
      return refuse({
        error: "missing-content",
        message: `The host no longer holds the migration ${stop.file.name}. Upload it again, then send the same publish.`,
        missing: [stop.file.digest],
      });
    case "held":
      return conflict(stop.reason, stop.position, stop.holder, stop.file, applied);
    case "unanswered":
      return refuse({
        error: "unavailable",
        message: `The runtime did not say whether ${stop.file.name} was applied. Nothing more ran; publish again later, and the host will settle it first.`,
      });
    case "failed":
      return refuse({
        error: "migration-failed",
        message: `Migration ${stop.failed.name} failed: ${stop.failed.message} The head did not move. Files applied before it stay applied: list them unchanged in the next publish.`,
        applied: [...applied],
        failed: stop.failed,
      });
    case "fenced":
      return refuse({
        error: "unavailable",
        message: `The host settled position ${stop.position} while ${stop.file.name} was sent, so it did not run. Publish again; the host settles it first.`,
      });
    case "conflict":
      return conflict("differs", stop.position, stop.expected, stop.found, applied);
  }
}

/**
 * Step 8: the registry this revision stores, as its JSON text. A rollback copies revision k's; a
 * forward publish takes the build-time list while the probe is off.
 */
async function produceRegistry(
  context: ObjectContext,
  manifest: Manifest,
  rollbackOf: Revision | undefined,
  applied: readonly AppliedMigration[],
): Promise<Result<string | undefined, Refusal>> {
  if (manifest.mcp !== true) return { ok: true, value: undefined };
  const invalid = (issues: readonly ToolIssue[]) =>
    refuse({
      error: "tools-invalid",
      message: `The tool list is not a registry this host can serve. ${issues.map((issue) => issue.message).join(" ")}`,
      issues: [...issues],
      applied: [...applied],
    });
  if (rollbackOf !== undefined) {
    const stored = selectRevisionTools(context.storage.sql, rollbackOf)?.["registry"];
    if (typeof stored !== "string")
      throw new Error(`revision ${rollbackOf} sets mcp without a registry`);
    const issues = removedActions(ToolList.parse(JSON.parse(stored)));
    return issues.length > 0 ? invalid(issues) : { ok: true, value: stored };
  }
  let tools: readonly unknown[] | undefined = manifest.tools;
  if (context.env.TOOL_PROBE === "on") {
    // The isolated probe of the candidate's tools/list, through the runtime.
    const probed = await probeCandidate(context, manifest);
    if (!probed.ok)
      return probed.error.error === "unavailable"
        ? refuse(probed.error)
        : invalid(probed.error.issues);
    tools = probed.value;
  }
  if (tools === undefined)
    return invalid([
      {
        rule: "list",
        message:
          "While this host does not probe server code, a revision that sets mcp lists its tools in the manifest: what its tools/list answers.",
      },
    ]);
  const registry = toolRegistryOf(tools);
  return registry.ok
    ? { ok: true, value: JSON.stringify(registry.value) }
    : invalid(registry.error);
}

/** What a rollback's or a based list leaves ahead of it, for its answer: the applied files it lacks. */
function aheadOf(sql: SqlStorage, manifest: Manifest, kind: PublishKind): FileRef[] {
  if (kind === "forward" || !(manifest.bindings ?? []).includes("database")) return [];
  const verdict = compareHistory(kind, appliedHistory(sql), declaredMigrations(manifest));
  return verdict.kind === "ahead" ? [...verdict.ahead] : [];
}

async function answer(
  context: ObjectContext,
  stored: StoredRevision,
  applied: readonly AppliedMigration[],
  ahead: readonly FileRef[],
): Promise<PublishResult> {
  const view: PublishView = {
    ...(await viewOf(context, stored)),
    migrations: { applied: [...applied], ahead: [...ahead] },
    ...(stored.rollbackOf === undefined ? {} : { rollbackOf: stored.rollbackOf }),
  };
  return { ok: true, value: encode(publishRecord, view) };
}

async function replay(context: ObjectContext, stored: StoredRevision): Promise<PublishResult> {
  const { sql } = context.storage;
  if (stored.base === undefined) {
    const kind = stored.rollbackOf === undefined ? "forward" : "rollback";
    return answer(context, stored, [], aheadOf(sql, stored.manifest, kind));
  }
  // A based revision's list is its effective manifest's, over the base revision it recorded, which
  // its first attempt copied: never the one a follower serves now.
  const effective = recordedManifest(sql, stored.revision, stored.manifest)?.manifest;
  return answer(
    context,
    stored,
    [],
    effective === undefined ? [] : aheadOf(sql, effective, "based"),
  );
}

/** Publish, steps 1–9, ending in the final compare-and-swap. */
export async function publish(
  context: ObjectContext,
  caller: ActorCaller,
  input: PublishInput,
): Promise<PublishResult> {
  const { storage } = context;
  const { sql } = storage;
  const { expected, request } = input;
  const { manifest } = request;
  const { publish: limits } = limitsOf(context.env);
  // The manifest's own digest is taken first, over JSON that has exactly one written form.
  const inexact = jsonRefusal(manifest);
  if (inexact !== undefined) return refuse(inexact);
  const manifestDigest = await sha256(canonicalJson(manifest));

  // A based manifest's base is resolved on the base's object, as this caller, who must hold
  // artifact.base there; only after this artifact's own gate, so a caller who cannot publish here
  // learns nothing of the base.
  let offered: Offered | undefined;
  if (manifest.base !== undefined) {
    // A replay answers the revision its first attempt committed before the base is asked, so a
    // channel removed since cannot break it.
    const gated = gateAndHead(sql, caller, input, manifestDigest, []);
    if (!gated.ok) return gated;
    if (gated.value.kind === "replay") return replay(context, gated.value.stored);
    const self = readArtifactHead(sql);
    if (self === undefined) return { ok: false, error: { error: "not-found" } };
    const resolved = await resolveBase(context, self.id, caller, manifest.base);
    if (!resolved.ok) return resolved;
    offered = resolved.value;
  }

  // 1–3, before any inline byte is decoded: the grant, the head or a replay, the manifest, and
  // the sizes of the files already stored.
  type Checked = {
    readonly title: string;
    readonly rollbackOf: Revision | undefined;
  };
  const checked = storage.transactionSync(
    (): Result<Checked | { readonly replay: StoredRevision }, Denied | Refusal> => {
      const gated = gateAndHead(sql, caller, input, manifestDigest, []);
      if (!gated.ok) return gated;
      if (gated.value.kind === "replay") return { ok: true, value: { replay: gated.value.stored } };
      const first = selectFirstWithManifest(sql, manifestDigest)?.["revision"];
      const rollbackOf = first === undefined ? undefined : Revision.parse(first);
      const verdict = judgeManifest(manifest, "publish", {
        publish: limits,
        rollback: rollbackOf !== undefined,
        held: (digest) => ownsDigest(sql, digest),
      });
      if (!verdict.ok)
        return refuse(
          verdict.error === "too-large"
            ? { error: "too-large", message: verdict.message }
            : {
                error: "invalid-request",
                message: `The manifest is not valid. ${listIssues(verdict.issues)}`,
                issues: [...verdict.issues],
              },
        );
      if (offered !== undefined) {
        const taken = baseCollisions(manifest, offered.manifest);
        if (taken.length > 0)
          return refuse({
            error: "invalid-request",
            message: `The base defines these paths, and its files win. ${listIssues(taken)}`,
            issues: taken,
          });
      }
      // Once the probe runs, a forward publish's tools come from it alone; a rollback keeps k's.
      if (
        rollbackOf === undefined &&
        manifest.tools !== undefined &&
        context.env.TOOL_PROBE === "on"
      )
        return refuse({
          error: "invalid-request",
          message:
            "This host lists an app's tools by probing its server. Remove tools from the manifest.",
          issues: [
            {
              path: "manifest.tools",
              message: "the probe lists tools on this host",
            },
          ],
        });
      const wrongSize = sizeRefusal(sql, manifest);
      if (wrongSize !== undefined) return refuse(wrongSize);
      // A publisher first asks which files to upload. This read-only negotiation
      // must not spend its last publish before it can send the actual revision.
      if (
        context.env.MANAGED_HOST_ID !== undefined &&
        Object.keys(request.content ?? {}).length === 0
      ) {
        const absent = missingFiles(sql, manifest);
        if (absent) return absent;
      }
      return {
        ok: true,
        value: { title: request.title ?? gated.value.head.title, rollbackOf },
      };
    },
  );
  if (!checked.ok) return checked;
  if ("replay" in checked.value) return replay(context, checked.value.replay);
  const { title, rollbackOf } = checked.value;

  // 3–4. Inline bytes, decoded within their budget, then stored; then every listed file must be
  // stored, and every migration's statements within the runner's limit.
  const inline = await decodeInline(request.content, limits);
  if (inline.ok && context.env.MANAGED_HOST_ID !== undefined) {
    const refused = await context.directory.admitWrite({
      kind: "publish",
      bytes: inlineBytes(inline.value),
    });
    if (refused) return refuse(refused);
  }
  let storedInline = 0;
  const prepared = storage.transactionSync((): Result<"go" | StoredRevision, Denied | Refusal> => {
    // Decoding awaited, so the grant and the head are decided again where bytes are written.
    const gated = gateAndHead(sql, caller, input, manifestDigest, []);
    if (!gated.ok) return gated;
    if (gated.value.kind === "replay") return { ok: true, value: gated.value.stored };
    if (!inline.ok) return inline;
    const wrongSize = sizeRefusal(sql, manifest, inline.value);
    if (wrongSize !== undefined) return refuse(wrongSize);
    const stored = storeInline(sql, inline.value, limits);
    if (!stored.ok) return refuse(stored.error);
    // Committed even when bytes are missing, so a retry sends less.
    storedInline = stored.value;
    const absent = missingFiles(sql, manifest);
    if (absent) return absent;
    const overlong = statementRefusal(sql, manifest);
    if (overlong !== undefined) return refuse(overlong);
    return { ok: true, value: "go" };
  });
  // Inline bytes stay even when this publish goes no further, so they are cleaned up if unlisted.
  if (storedInline > 0) await scheduleCleanup(storage);
  if (!prepared.ok) return prepared;
  if (prepared.value !== "go") return replay(context, prepared.value);

  // A based revision copies its base revision's bytes in, then runs as its effective manifest: the
  // base's bindings and migrations, under the rule that either list may be a prefix.
  if (offered !== undefined) {
    const copied = await copyBase(context, offered, limits);
    if (!copied.ok) return refuse(copied.error);
  }
  const effective =
    offered === undefined ? manifest : effectiveManifest(manifest, offered.manifest).manifest;
  const kind: PublishKind =
    offered !== undefined ? "based" : rollbackOf === undefined ? "forward" : "rollback";
  const bindings = effective.bindings ?? [];
  const declaresDatabase = bindings.includes("database");
  const declared = declaredMigrations(effective);
  const applied: AppliedMigration[] = [];
  let ahead: readonly FileRef[] = [];
  const artifact = readArtifactHead(sql);
  if (artifact === undefined) throw new Error("the artifact is gone after step 4");

  // 5. Every publish settles abandoned claims and stops on divergence or a running claim, whatever
  // it declares; one that declares database also compares its list with the history.
  if (!(await reconcile(context)))
    return refuse({
      error: "unavailable",
      message:
        "The host could not read the database's migration receipts, so nothing ran. Publish again later.",
    });
  const guarded = historyGuard(sql, declared, applied);
  if (!guarded.ok) return guarded;
  let plan: Plan | undefined;
  if (declaresDatabase) {
    const planned = planMigrations(sql, kind, declared, applied);
    if (!planned.ok) return planned;
    plan = planned.value;
    if (plan.kind === "ahead") ahead = plan.ahead;
  }

  const attempt = attemptNonce(Date.now(), crypto.randomUUID());
  const ran = await asAttempt(
    context,
    attempt,
    async (): Promise<Result<string | undefined, Denied | Refusal>> => {
      // 6. Newly declared bindings are provisioned before anything is applied to them.
      const mayProvision = decidePublish(sql, caller);
      if (!mayProvision.ok) return mayProvision;
      await provision(context, artifact.id, bindings);
      // 7. Pending migrations, one file at a time.
      if (plan?.kind === "apply") {
        const done = await applyPending(context, caller, attempt, plan, offered?.revision, applied);
        if (!done.ok) return done;
      }
      // 8. Tools.
      const mayProbe = decidePublish(sql, caller);
      if (!mayProbe.ok) return mayProbe;
      return produceRegistry(context, manifest, rollbackOf, applied);
    },
  );
  if (!ran.ok) return ran;
  const registry = ran.value;

  // The base grant is asked again just before the final compare-and-swap, and the
  // base revision must still be the one copied and checked.
  if (offered !== undefined && manifest.base !== undefined) {
    const again = await resolveBase(context, artifact.id, caller, manifest.base);
    if (!again.ok || again.value.revision !== offered.revision) {
      // Another attempt of this same publish may have committed while the base was asked.
      const raced = gateAndHead(sql, caller, input, manifestDigest, applied);
      if (raced.ok && raced.value.kind === "replay") return replay(context, raced.value.stored);
    }
    if (!again.ok) return again;
    if (again.value.revision !== offered.revision)
      return refuse({
        error: "unavailable",
        message: `The base's ${"channel" in manifest.base ? `channel ${manifest.base.channel}` : "release"} moved during this publish. Send the same publish again.`,
      });
  }

  // 9. The final compare-and-swap: one transaction re-decides everything before it activates.
  const next = Revision.parse(expected + 1);
  const committed = storage.transactionSync(
    (): Result<
      {
        readonly kind: "published" | "replay";
        readonly stored: StoredRevision;
      },
      Denied | Refusal
    > => {
      const gated = gateAndHead(sql, caller, input, manifestDigest, applied);
      if (!gated.ok) return gated;
      if (gated.value.kind === "replay")
        return {
          ok: true,
          value: { kind: "replay", stored: gated.value.stored },
        };
      const still = historyGuard(sql, declared, applied);
      if (!still.ok) return still;
      if (declaresDatabase) {
        const verdict = compareHistory(kind, appliedHistory(sql), declared);
        if (verdict.kind === "conflict")
          // A forward publish another attempt overtook is behind.
          return conflict(
            verdict.reason,
            verdict.position,
            verdict.expected,
            verdict.found,
            applied,
          );
        if (verdict.kind === "apply" && verdict.pending.length > 0)
          throw new Error("publish reached the final compare-and-swap with files unapplied");
        if (verdict.kind === "ahead") ahead = verdict.ahead;
      }
      // An unlisted upload may have been cleaned up while the runtime was awaited.
      const missing = missingDigests(manifest, (digest) => ownsDigest(sql, digest));
      if (missing.length > 0)
        return refuse({
          error: "missing-content",
          message: `The host no longer holds ${missing.length} of this manifest's files. Upload them again, then send the same publish.`,
          missing,
        });
      insertRevision(sql, {
        revision: next,
        title,
        author: caller.actor,
        via: caller.via,
        manifest: canonicalJson({ ...manifest, files: undefined }),
        manifestDigest,
        rollbackOf,
        createdAt: new Date().toISOString(),
        files: manifest.files,
        registry,
      });
      // Throwing rolls the inserted revision back with the transaction.
      if (!advanceHead(sql, expected, next))
        throw new Error("the head moved inside the transaction");
      const from = readBaseServing(sql).serving;
      if (offered !== undefined && manifest.base !== undefined) {
        const recorded = {
          artifact: offered.artifact,
          ...("channel" in manifest.base ? { channel: manifest.base.channel } : {}),
          revision: offered.revision,
        };
        insertRevisionBase(sql, next, recorded);
        recordBaseMove(sql, {
          revision: next,
          artifact: offered.artifact,
          baseRevision: offered.revision,
          cause: "publish",
          at: new Date().toISOString(),
        });
        recordFact(sql, attributionOf(caller), {
          type: "base.moved",
          refs: {
            revision: next,
            ...(from === undefined ? {} : { from }),
            to: offered.revision,
            cause: "publish",
          },
        });
      } else if (from !== undefined) clearBaseServing(sql);
      recordFact(
        sql,
        attributionOf(caller),
        rollbackOf === undefined
          ? { type: "revision.published", refs: { revision: next } }
          : {
              type: "revision.rolled-back",
              refs: { revision: next, rollbackOf },
            },
      );
      const stored = readStoredRevision(sql, next);
      if (stored === undefined) throw new Error(`revision ${next} is missing after its insert`);
      return { ok: true, value: { kind: "published", stored } };
    },
  );
  if (!committed.ok) return committed;
  if (committed.value.kind === "replay") return replay(context, committed.value.stored);
  // The listing index and subscribers learn of the head after it committed; neither can undo it.
  await context.wake();
  try {
    await context.notify({ type: "published", revision: next });
  } catch (error) {
    console.error(`the published notice for revision ${next} was not delivered`, error);
  }
  return answer(context, committed.value.stored, applied, ahead);
}
