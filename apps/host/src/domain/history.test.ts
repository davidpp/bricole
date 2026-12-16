import { Digest, Manifest, type FileRef } from "@bricole/protocol";
import { expect, test } from "bun:test";
import {
  attemptNonce,
  claimsToSettle,
  historyDue,
  claimedAt,
  compareHistory,
  declaredMigrations,
  heldPosition,
  settleClaim,
} from "./history";

const ref = (name: string, n: number): FileRef => ({
  name,
  digest: Digest.parse(`sha256:${n.toString(16).padStart(2, "0").repeat(32)}`),
});
const init = ref("0000_init", 1);
const notes = ref("0001_notes", 2);
const tags = ref("0002_tags", 3);
const editedNotes = ref("0001_notes", 9);
const sql = (path: string, n: number) => ({
  path,
  digest: ref("", n).digest,
  size: 10,
  type: "application/sql",
});

test("forward: a list that extends the history applies its new entries from the end of it", () => {
  expect(compareHistory("forward", [], [init, notes])).toEqual({
    kind: "apply",
    from: 0,
    pending: [init, notes],
  });
  expect(compareHistory("forward", [init], [init, notes, tags])).toEqual({
    kind: "apply",
    from: 1,
    pending: [notes, tags],
  });
});

test("forward: the same list as the history applies nothing", () => {
  expect(compareHistory("forward", [init, notes], [init, notes])).toEqual({
    kind: "apply",
    from: 2,
    pending: [],
  });
});

test("forward: a shorter list is behind, naming the first applied file it lacks", () => {
  expect(compareHistory("forward", [init, notes, tags], [init])).toEqual({
    kind: "conflict",
    reason: "behind",
    position: 1,
    expected: notes,
    found: null,
  });
  expect(compareHistory("forward", [init], [])).toEqual({
    kind: "conflict",
    reason: "behind",
    position: 0,
    expected: init,
    found: null,
  });
});

test("forward: an applied file edited in place differs at its position", () => {
  expect(compareHistory("forward", [init, notes], [init, editedNotes, tags])).toEqual({
    kind: "conflict",
    reason: "differs",
    position: 1,
    expected: notes,
    found: editedNotes,
  });
  // A rename with the same bytes is a different entry too.
  const renamed = { ...notes, name: "0001_renamed" };
  expect(compareHistory("forward", [init, notes], [init, renamed])).toMatchObject({
    reason: "differs",
    position: 1,
  });
});

test("forward: a difference decides before a short list, so the edit is what is reported", () => {
  expect(compareHistory("forward", [init, notes, tags], [init, editedNotes])).toMatchObject({
    reason: "differs",
    position: 1,
  });
});

test("rollback: a prefix of the history runs nothing and reports the schema ahead of it", () => {
  expect(compareHistory("rollback", [init, notes, tags], [init])).toEqual({
    kind: "ahead",
    ahead: [notes, tags],
  });
  expect(compareHistory("rollback", [init], [])).toEqual({ kind: "ahead", ahead: [init] });
});

test("rollback: a list that extends the history applies as a forward publish would", () => {
  // The earlier revision's own migrations were never applied here, for example after a wipe.
  expect(compareHistory("rollback", [init], [init, notes])).toEqual({
    kind: "apply",
    from: 1,
    pending: [notes],
  });
  expect(compareHistory("rollback", [init, notes], [init, notes])).toEqual({
    kind: "apply",
    from: 2,
    pending: [],
  });
});

test("rollback: a list that is neither prefix nor extension differs", () => {
  expect(compareHistory("rollback", [init, notes], [init, editedNotes])).toEqual({
    kind: "conflict",
    reason: "differs",
    position: 1,
    expected: notes,
    found: editedNotes,
  });
});

test("M is each migration's name with the digest of the file it names, in manifest order", () => {
  const manifest = Manifest.parse({
    files: [sql("migrations/b.sql", 2), sql("migrations/a.sql", 1)],
    migrations: [
      { name: "0000_init", path: "migrations/a.sql" },
      { name: "0001_notes", path: "migrations/b.sql" },
    ],
  });
  expect(declaredMigrations(manifest)).toEqual([init, notes]);
  expect(declaredMigrations(Manifest.parse({ files: [] }))).toEqual([]);
});

test("a claim settles applied on its own receipt, free on none, and diverged on another", () => {
  const claim = { ...init, attempt: attemptNonce(1_795_412_000_000, "a") };
  expect(settleClaim(claim, { ...init, attempt: claim.attempt })).toBe("applied");
  expect(settleClaim(claim, null)).toBe("free");
  expect(settleClaim(claim, { ...init, attempt: attemptNonce(1_795_412_000_001, "b") })).toBe(
    "diverged",
  );
  expect(settleClaim(claim, { ...notes, attempt: claim.attempt })).toBe("diverged");
});

// Slice 3's fence (runtime/wrapper/runner.ts): a null receipt at a position records the time it
// answered, and admits there only an attempt whose nonce was claimed at or after that time.
const admitted = (fence: number, attempt: string) => {
  const claimed = claimedAt(attempt);
  return claimed !== undefined && claimed >= fence;
};

test("after a fenced null receipt, the next publish's claim is admitted and the old one is not", () => {
  const crashed = attemptNonce(1_795_412_000_000, "6f1c2a1e-1b7d-4a9e-9c2f-0d4e5b6a7c8d");
  const fence = 1_795_412_030_000;
  expect(settleClaim({ ...init, attempt: crashed }, null)).toBe("free");
  const next = attemptNonce(fence + 5, "0d4e5b6a-1b7d-4a9e-9c2f-6f1c2a1e7c8d");
  expect(admitted(fence, next)).toBe(true);
  expect(admitted(fence, crashed)).toBe(false);
  expect(claimedAt("6f1c2a1e-1b7d-4a9e-9c2f-0d4e5b6a7c8d")).toBeUndefined();
});

test("a position another attempt took is skipped when it holds the same file applied", () => {
  expect(heldPosition({ ...init, state: "applied" }, init)).toBe("skip");
  expect(heldPosition({ ...editedNotes, state: "applied" }, notes)).toBe("differs");
  expect(heldPosition({ ...init, state: "pending" }, init)).toBe("in-progress");
});

test("reconciliation leaves a diverged position to an owner, and asks again only for others", () => {
  const history = [
    { ...init, position: 0, state: "applied" as const, attempt: "a0" },
    { ...notes, position: 1, state: "pending" as const, attempt: "a1" },
    { ...tags, position: 2, state: "pending" as const, attempt: "a2" },
  ];
  // Position 1's receipt disagreed: it stays pending for the publish guard, but is never retried.
  expect(claimsToSettle(history, new Set([1]), new Set()).map((c) => c.position)).toEqual([2]);
  expect(claimsToSettle(history, new Set([1]), new Set(["a2"]))).toEqual([]);
  expect(historyDue(history, new Set([1]))).toBe(true);
  expect(historyDue(history.slice(0, 2), new Set([1]))).toBe(false);
  expect(historyDue(history.slice(0, 1), new Set())).toBe(false);
});
