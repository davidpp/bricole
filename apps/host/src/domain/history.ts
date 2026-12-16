import type { FileRef, Manifest } from "@bricole/protocol";

// What a revision's migration list M means against the applied history H. Both are
// compared entry by entry, by name and digest. Only a revision that declares database is compared:
// one that does not leaves the unbound database and its history as they are.

/**
 * A forward publish is any publish that is not a recognizable rollback of revision k. A move to a
 * base revision is `based`: every revision of one base carries a prefix of the same lineage, so
 * like a rollback it may run with the schema ahead.
 */
export type PublishKind = "forward" | "rollback" | "based";

export type HistoryVerdict =
  /** H is a prefix of M: apply M's entries from position `from`, none when they are equal. */
  | { readonly kind: "apply"; readonly from: number; readonly pending: readonly FileRef[] }
  /** A rollback whose M is a strict prefix of H: nothing runs, and the schema is ahead of its code. */
  | { readonly kind: "ahead"; readonly ahead: readonly FileRef[] }
  /**
   * Refused with 409 migration-conflict. `expected` is what H holds at `position`, `found` what M
   * lists there; null where one has nothing.
   */
  | {
      readonly kind: "conflict";
      readonly reason: "behind" | "differs";
      readonly position: number;
      readonly expected: FileRef | null;
      readonly found: FileRef | null;
    };

const same = (a: FileRef, b: FileRef) => a.name === b.name && a.digest === b.digest;

/** The first position where both lists hold an entry and those entries differ, or undefined. */
function firstDifference(h: readonly FileRef[], m: readonly FileRef[]): number | undefined {
  const shared = Math.min(h.length, m.length);
  for (let position = 0; position < shared; position++) {
    const applied = h[position];
    const listed = m[position];
    if (applied !== undefined && listed !== undefined && !same(applied, listed)) return position;
  }
  return undefined;
}

/** Decides one publish's list against the history, as section 2's rule states it. */
export function compareHistory(
  kind: PublishKind,
  applied: readonly FileRef[],
  declared: readonly FileRef[],
): HistoryVerdict {
  const differs = firstDifference(applied, declared);
  if (differs !== undefined)
    return {
      kind: "conflict",
      reason: "differs",
      position: differs,
      expected: applied[differs] ?? null,
      found: declared[differs] ?? null,
    };
  if (applied.length <= declared.length)
    return { kind: "apply", from: applied.length, pending: declared.slice(applied.length) };
  // M is a strict prefix of H. A rollback runs code that once ran against a prefix of today's
  // schema; a forward publish with a shorter list is a stale checkout and must list every file.
  if (kind !== "forward") return { kind: "ahead", ahead: applied.slice(declared.length) };
  return {
    kind: "conflict",
    reason: "behind",
    position: declared.length,
    expected: applied[declared.length] ?? null,
    found: null,
  };
}

/**
 * M: each migration as history compares it, its name and its file's digest. The manifest has
 * passed the validity table, so every migration names a listed file.
 */
export function declaredMigrations(manifest: Manifest): FileRef[] {
  const digests = new Map(manifest.files.map((file) => [file.path, file.digest] as const));
  return (manifest.migrations ?? []).map(({ name, path }) => {
    const digest = digests.get(path);
    if (digest === undefined)
      throw new Error(`migration ${name} names ${path}, which is not listed`);
    return { name, digest };
  });
}

/**
 * A fresh attempt nonce: `<ms since epoch>-<random>`. The runtime's fence orders attempts by the
 * claim time it carries, so a position freed after a null receipt admits only attempts claimed
 * after that answer.
 */
export function attemptNonce(now: number, random: string): string {
  return `${now}-${random}`;
}

/** When an attempt was claimed, or undefined for a nonce without a claim time. */
export function claimedAt(attempt: string): number | undefined {
  const match = /^(\d{13,})-[A-Za-z0-9-]+$/.exec(attempt);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** A pending claim, and the receipt the runtime holds at its position. */
type Claim = FileRef & { readonly attempt: string };

/**
 * What crash reconciliation does with an abandoned claim: its own receipt means the
 * file committed; none, final behind the fence, frees the position; anything else diverged.
 */
export function settleClaim(claim: Claim, receipt: Claim | null): "applied" | "free" | "diverged" {
  if (receipt === null) return "free";
  return receipt.name === claim.name &&
    receipt.digest === claim.digest &&
    receipt.attempt === claim.attempt
    ? "applied"
    : "diverged";
}

/**
 * A position another attempt took while this one meant to apply `file` there: the same file applied
 * is done, so it is skipped; another applied file differs; a pending one is still in progress.
 */
export function heldPosition(
  holder: FileRef & { readonly state: "pending" | "applied" },
  file: FileRef,
): "skip" | "differs" | "in-progress" {
  if (holder.state === "pending") return "in-progress";
  return holder.name === file.name && holder.digest === file.digest ? "skip" : "differs";
}

/** A claimed position as the protected history holds it. */
type HistoryEntry = Claim & {
  readonly position: number;
  readonly state: "pending" | "applied";
};

/**
 * The pending claims reconciliation should settle: those no running attempt owns, except at a
 * position already recorded as diverged. That one stays pending for the publish guard and waits
 * for an owner's repair; asking the runtime again would change nothing.
 */
export function claimsToSettle<E extends HistoryEntry>(
  history: readonly E[],
  diverged: ReadonlySet<number>,
  running: ReadonlySet<string>,
): E[] {
  return history.filter(
    (entry) =>
      entry.state === "pending" && !diverged.has(entry.position) && !running.has(entry.attempt),
  );
}

/** Whether a pending claim still waits to settle, so the alarm should ask again. */
export function historyDue(
  history: readonly HistoryEntry[],
  diverged: ReadonlySet<number>,
): boolean {
  return history.some((entry) => entry.state === "pending" && !diverged.has(entry.position));
}
