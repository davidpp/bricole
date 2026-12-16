import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { selectLogs } from "./log-read";
import { defaultLimits } from "@bricole/protocol/limits";
import { insertLogs, storedMessage, type Retention } from "./log-write";
import { artifact } from "./migrations/0001-artifact";
import { pageLogs } from "./migrations/0002-page-logs";

const retention = defaultLimits.retention;
const {
  logEntries: keptEntries,
  logMessageBytes: messageBytes,
  pageLogEntries: keptPageEntries,
} = retention;
const keptMs = retention.logAgeSeconds * 1000;

test("anything shaped like a pat_ token is removed before a log is stored", () => {
  const token = `pat_${"A1b2_C3-".repeat(5)}xyz`;
  expect(storedMessage(`calling with ${token} now`, messageBytes)).toBe(
    "calling with pat_[redacted] now",
  );
  expect(storedMessage("a pat_ prefix alone stays", messageBytes)).toBe(
    "a pat_ prefix alone stays",
  );
});

test("a message is cut to 2 KiB of UTF-8 without splitting a character", () => {
  const long = "é".repeat(3000);
  const stored = storedMessage(long, messageBytes);
  expect(new TextEncoder().encode(stored).byteLength).toBeLessThanOrEqual(messageBytes);
  expect(stored.endsWith("…")).toBe(true);
  expect(stored.includes("�")).toBe(false);
  expect(storedMessage("short", messageBytes)).toBe("short");
});

// Retention and paging, on the artifact's migrations in SQLite. `exec` is the one SqlStorage method the
// statements use, answered by bun:sqlite.
function store(): SqlStorage {
  const db = new Database(":memory:");
  db.run(artifact);
  db.run(pageLogs);
  return {
    exec: (query: string, ...bindings: (string | number | null)[]) => {
      const rows = db.query(query).all(...bindings);
      return { toArray: () => rows };
    },
  } as unknown as SqlStorage;
}

const now = Date.parse("2026-11-23T12:00:00.000Z");
const entry = (at: number, message: string) =>
  ({ at: new Date(at).toISOString(), level: "log", message }) as const;

test("by default the newest 1,000 entries are kept, none older than 7 days", () => {
  const sql = store();
  insertLogs(sql, [entry(now - keptMs - 1, "too old"), entry(now - 1000, "kept")], now, retention);
  expect(selectLogs(sql, undefined, 10, now, retention).map((row) => row["message"])).toEqual([
    "kept",
  ]);
  insertLogs(
    sql,
    Array.from({ length: keptEntries + 5 }, (_, n) => entry(now, `entry ${n}`)),
    now,
    retention,
  );
  const all = selectLogs(sql, undefined, 2000, now, retention);
  expect(all).toHaveLength(keptEntries);
  expect(all[0]?.["message"]).toBe(`entry ${keptEntries + 4}`);
});

test("pages run newest first, each after the last seq it showed", () => {
  const sql = store();
  insertLogs(
    sql,
    ["a", "b", "c"].map((message) => entry(now, message)),
    now,
    retention,
  );
  const first = selectLogs(sql, undefined, 2, now, retention);
  expect(first.map((row) => row["message"])).toEqual(["c", "b"]);
  const next = selectLogs(sql, Number(first[1]?.["seq"]), 2, now, retention);
  expect(next.map((row) => row["message"])).toEqual(["a"]);
});

test("the tool a log entry names is redacted and bounded like its message", () => {
  const sql = store();
  const token = `pat_${"Zy09_-".repeat(8)}`;
  insertLogs(sql, [{ ...entry(now, "hello"), tool: `${token}${"t".repeat(300)}` }], now, retention);
  const [row] = selectLogs(sql, undefined, 1, now, retention);
  expect(String(row?.["tool"])).toStartWith("pat_[redacted]");
  expect(String(row?.["tool"]).length).toBeLessThanOrEqual(128);
});

test("a page's entry carries its marker and revision, and server entries carry neither", () => {
  const sql = store();
  insertLogs(sql, [entry(now, "from the server")], now, retention);
  insertLogs(sql, [{ ...entry(now, "Uncaught TypeError"), page: { revision: 3 } }], now, retention);
  const [page, server] = selectLogs(sql, undefined, 2, now, retention);
  expect(page).toMatchObject({ message: "Uncaught TypeError", source: "page", revision: 3 });
  expect(server).toMatchObject({ message: "from the server", source: null, revision: null });
});

test("a flood of page reports replaces earlier reports, never what the server logged", () => {
  const sql = store();
  insertLogs(
    sql,
    Array.from({ length: keptEntries }, (_, n) => entry(now, `server ${n}`)),
    now,
    retention,
  );
  insertLogs(
    sql,
    Array.from({ length: keptPageEntries * 3 }, (_, n) => ({
      ...entry(now, `page ${n}`),
      page: { revision: 1 },
    })),
    now,
    retention,
  );
  const all = selectLogs(sql, undefined, 5000, now, retention);
  const pages = all.filter((row) => row["source"] === "page");
  expect(pages).toHaveLength(keptPageEntries);
  expect(pages[0]?.["message"]).toBe(`page ${keptPageEntries * 3 - 1}`);
  expect(all.filter((row) => row["source"] === null)).toHaveLength(keptEntries);
  expect(all.at(-1)?.["message"]).toBe("server 0");
});

test("an installation's retention keeps what it says at the next write, lowered or raised", () => {
  const sql = store();
  insertLogs(
    sql,
    Array.from({ length: 20 }, (_, n) => entry(now - n * 60_000, `entry ${19 - n}`)).toReversed(),
    now,
    retention,
  );
  expect(selectLogs(sql, undefined, 100, now, retention)).toHaveLength(20);
  // Lowered: the next write prunes to the newest logEntries, none older than logAgeSeconds.
  const lowered: Retention = { ...retention, logEntries: 5, logAgeSeconds: 10 * 60 };
  insertLogs(sql, [entry(now, "after")], now, lowered);
  expect(selectLogs(sql, undefined, 100, now, lowered).map((row) => row["message"])).toEqual([
    "after",
    "entry 19",
    "entry 18",
    "entry 17",
    "entry 16",
  ]);
  // Raised: more than the default is kept.
  const raised: Retention = { ...retention, logEntries: keptEntries + 500 };
  insertLogs(
    sql,
    Array.from({ length: keptEntries + 600 }, (_, n) => entry(now, `bulk ${n}`)),
    now,
    raised,
  );
  expect(selectLogs(sql, undefined, 5000, now, raised)).toHaveLength(keptEntries + 500);
});

test("a message is cut to logMessageBytes, with a marker only where it fits", () => {
  expect(storedMessage("abcdef", 4)).toBe("a…");
  expect(storedMessage("abcdef", 2)).toBe("ab");
  expect(storedMessage("abcdef", 1)).toBe("a");
  const wide = storedMessage("x".repeat(10_000), 8192);
  expect(new TextEncoder().encode(wide).byteLength).toBe(8192);
});

test("a page entry's revision is positive and its source only ever the page's", () => {
  const db = new Database(":memory:");
  db.run(artifact);
  db.run(pageLogs);
  const insert =
    "INSERT INTO logs (at, level, message, source, revision) VALUES (?, 'error', 'x', ?, ?)";
  expect(() => db.run(insert, [new Date(now).toISOString(), "server", 1])).toThrow();
  expect(() => db.run(insert, [new Date(now).toISOString(), "page", 0])).toThrow();
});
