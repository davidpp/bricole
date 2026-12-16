import { Database as Sqlite } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  type Caller,
  type Database,
  listTodos,
  mayWrite,
  parseCursor,
  parseSave,
  readPage,
  saveTodos,
  tickTodo,
} from "./todos";

// The example's rule against a real SQLite database built from the migration files the platform
// applies, in bricole.json's order.
const root = join(import.meta.dir, "..");
const manifest: { migrations: string[] } = JSON.parse(
  readFileSync(join(root, "bricole.json"), "utf8"),
);

// Fictional actors in the act_ form.
const actor = (id: string, actions: string[]) => ({
  kind: "person" as const,
  id,
  can: (action: string) => actions.includes(action),
});
/** Someone who opened a share link: what the link gives, and no ID. */
const visitor: Caller = {
  kind: "anonymous",
  can: (action) => ["artifact.read", "data.read"].includes(action),
};
const contributor = actor("act_samriverafictional2aaaaa", [
  "artifact.read",
  "data.read",
  "data.write",
]);
const viewer = actor("act_noorhaddadfictional2bbbb", ["artifact.read", "data.read"]);
const now = new Date("2026-11-24T09:00:00Z");

let db: Database;
beforeEach(() => {
  const sqlite = new Sqlite(":memory:");
  for (const path of manifest.migrations) sqlite.run(readFileSync(join(root, path), "utf8"));
  db = drizzle(sqlite);
});

test("writing needs data.write: a Contributor may, a Viewer may not", () => {
  expect(mayWrite(contributor)).toBe(true);
  expect(mayWrite(viewer)).toBe(false);
});

test("reading needs data.read: a Viewer reads, a caller that may open the artifact alone does not", () => {
  saveTodos(db, contributor, [{ key: "pack-lunch", title: "Pack the fictional lunch" }], now);
  const read = readPage(db, viewer, undefined);
  expect(read.ok && read.value.todos.map((todo) => todo.key)).toEqual(["pack-lunch"]);
  const openOnly = actor("act_lenamorifictional2cccccc", ["artifact.read"]);
  expect(readPage(db, openOnly, undefined)).toMatchObject({ ok: false, error: "forbidden" });
});

test("a Viewer can neither add nor tick, and nothing is saved", () => {
  const added = saveTodos(db, viewer, [{ key: "buy-stamps", title: "Buy stamps" }], now);
  expect(added).toMatchObject({ ok: false, error: "forbidden" });
  expect(listTodos(db).todos).toEqual([]);

  saveTodos(db, contributor, [{ key: "buy-stamps", title: "Buy stamps" }], now);
  expect(tickTodo(db, viewer, "buy-stamps", true, now)).toMatchObject({
    ok: false,
    error: "forbidden",
  });
  expect(listTodos(db).todos[0]?.done).toBe(false);
});

test("someone who opened a share link reads the list and changes nothing", () => {
  saveTodos(db, contributor, [{ key: "water-plants", title: "Water the plants" }], now);
  tickTodo(db, contributor, "water-plants", true, now);
  const read = readPage(db, visitor, undefined);
  // Nobody's act_ ID reaches a visitor: not who added the todo, nor who ticked it.
  expect(read.ok && read.value.todos).toEqual([
    { key: "water-plants", title: "Water the plants", done: true, doneAt: now.toISOString() },
  ]);
  const member = readPage(db, viewer, undefined);
  expect(member.ok && member.value.todos[0]).toMatchObject({
    createdBy: contributor.id,
    doneBy: contributor.id,
  });
  expect(mayWrite(visitor)).toBe(false);
  const claims: Caller = { kind: "anonymous", can: () => true };
  expect(saveTodos(db, claims, [{ key: "x", title: "X" }], now)).toMatchObject({
    error: "forbidden",
  });
  expect(tickTodo(db, claims, "water-plants", true, now)).toMatchObject({ error: "forbidden" });
  expect(listTodos(db).todos.map((todo) => todo.done)).toEqual([true]);
});

test("a Contributor adds, ticks and renames; a rename keeps the tick", () => {
  saveTodos(db, contributor, [{ key: "buy-stamps", title: "Buy stamps" }], now);
  expect(tickTodo(db, contributor, "buy-stamps", true, now)).toMatchObject({
    ok: true,
    value: { done: true, doneBy: contributor.id },
  });
  saveTodos(db, contributor, [{ key: "buy-stamps", title: "Buy ten stamps" }], now);
  expect(listTodos(db).todos).toEqual([
    {
      key: "buy-stamps",
      title: "Buy ten stamps",
      done: true,
      doneBy: contributor.id,
      doneAt: now.toISOString(),
      createdBy: contributor.id,
    },
  ]);
  expect(tickTodo(db, contributor, "no-such-todo", true, now)).toMatchObject({
    ok: false,
    error: "not-found",
  });
});

test("keys must be commentable entity keys, and each key comes once", () => {
  expect(parseSave({ todos: [{ key: "_draft", title: "A" }] }).ok).toBe(false);
  expect(parseSave({ todos: [{ key: "a b", title: "A" }] }).ok).toBe(false);
  expect(
    parseSave({
      todos: [
        { key: "a", title: "A" },
        { key: "a", title: "B" },
      ],
    }).ok,
  ).toBe(false);
  expect(parseSave({ todos: [{ key: "buy-stamps", title: "  Buy stamps " }] })).toEqual({
    ok: true,
    value: [{ key: "buy-stamps", title: "Buy stamps" }],
  });
});

test("reads page by keyset, oldest first", () => {
  const inputs = ["a", "b", "c"].map((key) => ({ key, title: key.toUpperCase() }));
  saveTodos(db, contributor, inputs, now);
  const first = listTodos(db, null, 2);
  expect(first.todos.map((todo) => todo.key)).toEqual(["a", "b"]);
  const after = first.nextCursor === undefined ? null : parseCursor(first.nextCursor);
  expect(after).not.toBeNull();
  expect(listTodos(db, after, 2)).toEqual({
    todos: [expect.objectContaining({ key: "c" })],
  });
});

test("save_todos takes only key and title, so a tick cannot ride along", () => {
  expect(parseSave({ todos: [{ key: "a", title: "A", done: true }] }).ok).toBe(false);
  expect(parseSave({ todos: [{ key: "a", title: "A" }], extra: 1 }).ok).toBe(false);
});
