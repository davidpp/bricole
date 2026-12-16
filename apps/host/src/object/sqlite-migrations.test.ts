import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { applyMigrations } from "./sqlite-migrations";

// The runner over SQLite, the engine a Durable Object runs. `exec` and `transactionSync` are the
// storage methods it uses, answered by bun:sqlite.
function storage(db: Database) {
  return {
    sql: {
      exec: (query: string, ...params: (string | number)[]) => {
        const rows = db.query(query).all(...params) as Record<string, unknown>[];
        return { one: () => rows[0], toArray: () => rows };
      },
    },
    transactionSync: <T>(run: () => T) => db.transaction(run)(),
  } as unknown as DurableObjectStorage;
}

const list = ["CREATE TABLE a (x INTEGER)", "CREATE TABLE b (x INTEGER)"];

test("a migration runs once, in order, and a later list applies only its new entries", () => {
  const db = new Database(":memory:");
  applyMigrations(storage(db), list.slice(0, 1), "test");
  applyMigrations(storage(db), list, "test");
  applyMigrations(storage(db), list, "test");
  const versions = db.query("SELECT version FROM schema_migrations ORDER BY version").all();
  expect(versions).toEqual([{ version: 1 }, { version: 2 }]);
});

test("code that knows fewer migrations than were applied refuses to start", () => {
  const db = new Database(":memory:");
  applyMigrations(storage(db), list, "test");
  expect(() => applyMigrations(storage(db), list.slice(0, 1), "test")).toThrow(
    "test is at schema 2; this code knows 1",
  );
});
