import { retryMs } from "../wake";
import { FileRef, type AppliedMigration } from "@bricole/protocol";
import { claimsToSettle, heldPosition, historyDue, settleClaim } from "../../domain/history";
import { canonicalJson } from "../../domain/manifest";
import type { DueWork, ObjectContext } from "../context";
import { selectDivergedPositions, selectDivergence, selectHistory } from "../storage/history-read";
import {
  claimPosition,
  freePosition,
  markApplied,
  recordDivergence,
} from "../storage/history-write";
import { bundleStore, readArtifactHead } from "./stored-bundles";

// The protected migration history, as both of its writers use it: a publish, with a
// caller whose grant is asked again before each claim, and a based instance's advance at serve,
// whose authority is the head and the base revision it serves staying the ones it started from.
// Each answers its own refusals; this module only says what happened.

/** A migration_history row, decoded. */
export type HistoryRow = FileRef & {
  readonly position: number;
  readonly state: "pending" | "applied";
  readonly attempt: string;
};

export function readHistory(sql: SqlStorage): HistoryRow[] {
  return selectHistory(sql).map((row) => {
    const { position, state, attempt } = row;
    if (typeof position !== "number" || (state !== "pending" && state !== "applied"))
      throw new Error(`migration history row ${String(position)} is malformed`);
    if (typeof attempt !== "string") throw new Error(`position ${position} has no attempt`);
    return { ...FileRef.parse(row), position, state, attempt };
  });
}

/** H: the applied history, in order. */
export const appliedHistory = (sql: SqlStorage): FileRef[] =>
  readHistory(sql)
    .filter((row) => row.state === "applied")
    .map(({ name, digest }) => ({ name, digest }));

export const fileRef = ({ name, digest }: FileRef): FileRef => ({
  name,
  digest,
});

/**
 * The attempts running in this instance, by nonce, a publish's or an advance's. A pending history
 * row whose attempt is here is owned by one still awaiting the runtime; any other was abandoned by
 * a restart, which empties this set, so crash reconciliation can tell the two apart.
 */
const runningAttempts = new WeakMap<DurableObjectState, Set<string>>();

function running(context: ObjectContext): Set<string> {
  let attempts = runningAttempts.get(context.state);
  if (attempts === undefined) {
    attempts = new Set();
    runningAttempts.set(context.state, attempts);
  }
  return attempts;
}

/** Runs `work` as a registered attempt, so reconciliation leaves its claims alone meanwhile. */
export async function asAttempt<T>(
  context: ObjectContext,
  attempt: string,
  work: () => Promise<T>,
): Promise<T> {
  running(context).add(attempt);
  try {
    return await work();
  } finally {
    running(context).delete(attempt);
  }
}

/** The positions recorded as diverged, which wait for an owner rather than the alarm. */
function divergedPositions(sql: SqlStorage): Set<number> {
  return new Set(
    selectDivergedPositions(sql).map((row) => {
      const position = row["position"];
      if (typeof position !== "number") throw new Error("a diverged position is not a number");
      return position;
    }),
  );
}

/**
 * Whether the history has a claim still to settle: the supervisor's startup asks this, so a claim a
 * crash left pending is reconciled by the alarm even if no publish comes.
 */
export function hasPendingHistory(sql: SqlStorage): boolean {
  return historyDue(readHistory(sql), divergedPositions(sql));
}

/**
 * Settles every pending position no running attempt owns and no divergence holds, from the
 * runtime's receipt there: applied when the receipt is this claim's, freed when there is none
 * (final behind the adapter's fence), diverged when it is anything else. Each write holds only
 * while the claim still owns the position. False when the runtime could not answer, which is
 * indeterminate: the row stays pending and nothing runs on a guess.
 */
export async function reconcile(context: ObjectContext): Promise<boolean> {
  const { storage, runtime } = context;
  const { sql } = storage;
  const artifact = readArtifactHead(sql);
  if (artifact === undefined) return true;
  for (const claim of claimsToSettle(readHistory(sql), divergedPositions(sql), running(context))) {
    let receipt;
    try {
      receipt = await runtime.receipt(artifact.id, claim.position);
    } catch (error) {
      console.error(`the receipt at position ${claim.position} could not be read`, error);
      return false;
    }
    const now = new Date().toISOString();
    switch (settleClaim(claim, receipt)) {
      case "applied":
        markApplied(sql, claim.position, claim.attempt, now);
        break;
      case "free":
        freePosition(sql, claim.position, claim.attempt);
        break;
      case "diverged":
        recordDivergence(
          sql,
          claim.position,
          claim.attempt,
          canonicalJson(receipt && { name: receipt.name, digest: receipt.digest }),
          now,
        );
    }
  }
  return true;
}

/**
 * Due work: settles abandoned pending migration positions from the runtime's receipts after a
 * restart, so the next publish or advance starts from a reconciled history. While a
 * claim is still to settle it asks to run again; a diverged one waits for an owner instead.
 */
export const reconcileHistory: DueWork = async (context) => {
  const settled = await reconcile(context);
  return settled && !hasPendingHistory(context.storage.sql) ? undefined : Date.now() + retryMs;
};

/** What stops any migration from running, whatever is declared: a divergence or a held claim. */
export type HistoryStop = {
  readonly reason: "history-diverged" | "in-progress";
  readonly position: number;
  readonly held: FileRef | null;
  readonly found: FileRef | null;
};

/**
 * What every writer checks of the history before and after it runs: a recorded
 * divergence stops it, and so does a position another attempt holds pending. Run after
 * reconciliation.
 */
export function historyStop(
  sql: SqlStorage,
  declared: readonly FileRef[],
): HistoryStop | undefined {
  const history = readHistory(sql);
  const diverged = selectDivergence(sql);
  if (diverged !== undefined) {
    const position = Number(diverged["position"]);
    const found = FileRef.nullable().parse(JSON.parse(String(diverged["found"])));
    const held = history.find((row) => row.position === position);
    return {
      reason: "history-diverged",
      position,
      held: held === undefined ? null : fileRef(held),
      found,
    };
  }
  const pending = history.find((row) => row.state === "pending");
  if (pending !== undefined)
    return {
      reason: "in-progress",
      position: pending.position,
      held: fileRef(pending),
      found: declared[pending.position] ?? null,
    };
  return undefined;
}

/** Why applying stopped, for the writer to answer in its own terms. */
export type ApplyStop<Refused> =
  /** The writer's authority no longer holds. */
  | { readonly kind: "refused"; readonly refusal: Refused }
  /** The file's bytes are gone from the store. */
  | { readonly kind: "missing"; readonly file: FileRef }
  /** Another attempt holds the position, or applied another file there. */
  | {
      readonly kind: "held";
      readonly reason: "in-progress" | "differs";
      readonly position: number;
      readonly holder: FileRef | null;
      readonly file: FileRef;
    }
  /** The runtime did not say whether the file was applied; reconciliation settles it later. */
  | { readonly kind: "unanswered"; readonly file: FileRef }
  /** The file ran and rolled back with its receipt. */
  | {
      readonly kind: "failed";
      readonly failed: { readonly name: string; readonly message: string };
    }
  /**
   * The runtime's fence shut this attempt out: a receipt answer moved the position's epoch on while
   * the file was sent. Nothing committed; reconciliation settles the position and the writer tries
   * again.
   */
  | { readonly kind: "fenced"; readonly position: number; readonly file: FileRef }
  /** The runtime's ledger holds another file at a position. */
  | {
      readonly kind: "conflict";
      readonly position: number;
      readonly expected: FileRef | null;
      readonly found: FileRef | null;
    };

/** One run of pending files: from where, under which attempt and authority. */
export type ApplyRun<Refused> = {
  readonly attempt: string;
  readonly from: number;
  readonly pending: readonly FileRef[];
  /** The base revision whose list supplied the files, for a based instance. */
  readonly baseRevision: number | undefined;
  /** Asked before each claim and again once it is armed: undefined while the writer may go on. */
  readonly authority: () => Refused | undefined;
};

/**
 * Applies each pending file at its position, one at a time, under the attempt's claim. Every file
 * the runtime applied is pushed to `applied`, whether or not a later one stops the run.
 */
export async function applyMigrations<Refused>(
  context: ObjectContext,
  run: ApplyRun<Refused>,
  applied: AppliedMigration[],
): Promise<ApplyStop<Refused> | undefined> {
  const { storage, runtime } = context;
  const { sql } = storage;
  const { attempt, from, pending, baseRevision, authority } = run;
  const artifact = readArtifactHead(sql);
  if (artifact === undefined) throw new Error("migrations reached an artifact that is gone");
  for (const [index, file] of pending.entries()) {
    const position = from + index;
    const bytes = bundleStore(sql).get(file.digest);
    if (bytes === undefined) return { kind: "missing", file };
    // 1. Commit the claim with its wakeup. An insert, never an upsert: a second attempt cannot
    // take the position. Nothing is awaited between the claim and the alarm write, so the two are
    // coalesced into one atomic write: a crash cannot leave the claim without the alarm that
    // reconciles it.
    const current = await storage.getAlarm();
    const refused = authority();
    if (refused !== undefined) return { kind: "refused", refusal: refused };
    const claimed = claimPosition(
      sql,
      position,
      file.name,
      file.digest,
      attempt,
      new Date().toISOString(),
      baseRevision,
    );
    const wake = Date.now() + retryMs;
    const woken = claimed
      ? storage.setAlarm(current === null ? wake : Math.min(current, wake))
      : undefined;
    if (!claimed) {
      const holder = readHistory(sql).find((row) => row.position === position);
      const verdict = holder === undefined ? "in-progress" : heldPosition(holder, file);
      // Another attempt applied this same file here: nothing is left to do at this position.
      if (verdict === "skip") continue;
      return {
        kind: "held",
        reason: verdict,
        position,
        holder: holder === undefined ? null : fileRef(holder),
        file,
      };
    }
    await woken;
    // A deletion, a role change or a new head while arming the alarm can still stop this file.
    const stillRefused = authority();
    if (stillRefused !== undefined) {
      freePosition(sql, position, attempt);
      return { kind: "refused", refusal: stillRefused };
    }
    // 2. The runtime applies it with its ledger row and receipt, in one transaction of its own.
    let outcome;
    try {
      outcome = await runtime.migrate(artifact.id, position, attempt, [
        {
          name: file.name,
          digest: file.digest,
          sql: new TextDecoder().decode(bytes),
        },
      ]);
    } catch (error) {
      // Indeterminate: the row stays pending, and reconciliation asks for the receipt later.
      console.error(`migration ${file.name} at position ${position} gave no answer`, error);
      return { kind: "unanswered", file };
    }
    // 3. Mark it applied, only while the claim is still this attempt's.
    for (const done of outcome.applied)
      if (markApplied(sql, position, attempt, new Date().toISOString())) applied.push(done);
    if (outcome.ok) continue;
    // The file rolled back with its receipt, so nothing under this claim can commit.
    freePosition(sql, position, attempt);
    if ("failed" in outcome) return { kind: "failed", failed: outcome.failed };
    // Only the fence answers a conflict with no receipt found (runner.ts): it is not a lineage.
    if (outcome.conflict.found === null) return { kind: "fenced", position, file };
    return { kind: "conflict", ...outcome.conflict };
  }
  return undefined;
}
