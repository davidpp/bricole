import { expect, test } from "bun:test";
import type { CapturedLog } from "./contract";
import { drain, record, redact, within } from "./logs";

/** What the supervisor sends by default: retention.logEntries and logMessageBytes. */
const capture = { entries: 1000, messageBytes: 2048 };

/** A call that logs three lines, yielding between them so another call's lines interleave. */
const chatter = (tool: string, into: CapturedLog[]) =>
  within(tool, into, capture, async () => {
    for (let i = 0; i < 3; i++) {
      record("log", [`${tool} ${i}`]);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  });

// First in the file, so its module-load entry comes before any call has begun in this isolate.
test("an entry made outside every call, as at module load, lands in no facet's drain", async () => {
  record("log", ["loaded before any call"]);
  const first: CapturedLog[] = [];
  const second: CapturedLog[] = [];
  await Promise.all([chatter("a", first), chatter("b", second)]);
  record("log", ["between calls"]);
  expect(drain(first).map((entry) => entry.message)).toEqual(["a 0", "a 1", "a 2"]);
  expect(drain(second).map((entry) => entry.message)).toEqual(["b 0", "b 1", "b 2"]);
});

test("a token-shaped string never leaves the wrapper, in what it keeps or what it prints", () => {
  const token = `pat_${"Ab3-_x".repeat(7)}z`;
  expect(redact(`calling with ${token}`)).toBe("calling with pat_[redacted]");
  const own: CapturedLog[] = [];
  within(undefined, own, capture, () => record("log", ["using", token]));
  expect(drain(own).map((entry) => entry.message)).toEqual(["using pat_[redacted]"]);
});

test("an entry logged while the clock reads the epoch takes the time it is drained at", () => {
  const realNow = Date.now;
  const own: CapturedLog[] = [];
  Date.now = () => 0;
  try {
    within(undefined, own, capture, () => record("log", ["loaded"]));
  } finally {
    Date.now = realNow;
  }
  const [entry] = drain(own);
  expect(entry?.message).toBe("loaded");
  expect(Date.parse(entry?.at ?? "")).toBeGreaterThan(Date.parse("2026-01-01"));
});

test("two facets' overlapping calls each drain only their own entries, under their own tool", async () => {
  const first: CapturedLog[] = [];
  const second: CapturedLog[] = [];
  await Promise.all([chatter("a", first), chatter("b", second)]);
  expect(drain(first).map((entry) => `${entry.tool}:${entry.message}`)).toEqual([
    "a:a 0",
    "a:a 1",
    "a:a 2",
  ]);
  expect(drain(second).map((entry) => `${entry.tool}:${entry.message}`)).toEqual([
    "b:b 0",
    "b:b 1",
    "b:b 2",
  ]);
});

test("a call keeps the newest entries and the message length its capture names", () => {
  const own: CapturedLog[] = [];
  within(undefined, own, { entries: 2, messageBytes: 4 }, () => {
    for (const line of ["one", "two", "three-long"]) record("log", [line]);
  });
  // One character past the store's cut, so the store still sees the message was cut.
  expect(drain(own).map((entry) => entry.message)).toEqual(["two", "three"]);
  const raised: CapturedLog[] = [];
  within(undefined, raised, { entries: 1500, messageBytes: 8192 }, () => {
    for (let n = 0; n < 1200; n++) record("log", [n === 0 ? "x".repeat(6000) : `line ${n}`]);
  });
  const kept = drain(raised);
  expect(kept).toHaveLength(1200);
  expect(kept[0]?.message).toHaveLength(6000);
});

test("what console prints is cut at 4,096 characters, apart from what the store keeps", () => {
  const own: CapturedLog[] = [];
  const printed = within(undefined, own, { entries: 10, messageBytes: 64 }, () =>
    record("log", ["y".repeat(5000)]),
  );
  expect(printed).toHaveLength(4096);
  expect(drain(own)[0]?.message).toHaveLength(65);
});
