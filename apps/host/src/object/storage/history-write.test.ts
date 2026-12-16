import { Digest } from "@bricole/protocol";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { claimPosition, markApplied } from "./history-write";
import { migrations } from "./migrate";

// The claim's SQL on SQLite, the engine a Durable Object runs: a based instance's claim keeps the
// base revision that supplied the file. The advance around it is checked live.

const digest = Digest.parse(`sha256:${"0c".repeat(32)}`);
const at = "2026-12-04T12:00:00.000Z";

function storage() {
  const db = new Database(":memory:");
  for (const statements of migrations) db.run(statements);
  return {
    db,
    sql: {
      exec: (query: string, ...bindings: unknown[]) => {
        const changes = db.query(query).run(...(bindings as never[])).changes;
        return { rowsWritten: changes };
      },
    } as unknown as SqlStorage,
  };
}

test("a claim records the base revision that supplied its file, and an own one none", () => {
  const { db, sql } = storage();
  expect(claimPosition(sql, 0, "0000", digest, "1-a", at, 5)).toBe(true);
  expect(markApplied(sql, 0, "1-a", at)).toBe(true);
  expect(claimPosition(sql, 1, "0001", digest, "1-b", at, undefined)).toBe(true);
  expect(claimPosition(sql, 1, "0001", digest, "1-c", at, 6)).toBe(false);
  expect(db.query("SELECT position, state, base_revision FROM migration_history").all()).toEqual([
    { position: 0, state: "applied", base_revision: 5 },
    { position: 1, state: "pending", base_revision: null },
  ]);
});
