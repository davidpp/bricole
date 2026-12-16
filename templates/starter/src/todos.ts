// The example's rules over its own table: what a todo is, who may change one, and the queries. The
// server's routes and its tools both call these, so a page and an agent are held to the same rule.
// Written against any synchronous Drizzle SQLite database, so the same queries run on env.DB and in
// tests. Delete this file with the example (SKILL.md, "Replace the example").
import { asc, eq, inArray, sql } from "drizzle-orm";
import { type Database, todos } from "./schema";

export type { Database };

/** The live channel the server publishes on after a write, and every open page listens to. */
export const channel = "todos";

/**
 * Who is asking, as @bricole/sdk/server's viewer gives it: the actions they hold, and for a member
 * an act_ ID. Someone who opened a share link is anonymous, has no ID, and only reads.
 */
export type Caller =
  | { readonly kind: "anonymous"; can(action: string): boolean }
  | { readonly kind: "person" | "agent"; readonly id: string; can(action: string): boolean };

/** What a route or a tool hands the example; src/server/context.ts's Context is one. */
export type Scope = {
  caller: Caller;
  db: Database;
  notify(channel: string, changed: string[]): Promise<void>;
};

/** A todo as a member's page and read_todos show it. `createdBy` and `doneBy` are act_ IDs. */
export type Todo = {
  key: string;
  title: string;
  done: boolean;
  doneBy: string | null;
  doneAt: string | null;
  createdBy: string;
};

/** One page of todos and, when more follow, the cursor that reads the next page. */
export type Page = { todos: Todo[]; nextCursor?: string };

/** A todo as someone who opened a share link reads it: nobody's act_ ID, not who added or ticked it. */
export type VisitorTodo = Omit<Todo, "createdBy" | "doneBy">;
export type VisitorPage = { todos: VisitorTodo[]; nextCursor?: string };

/** What save_todos and the page's add form send for one todo. */
export type TodoInput = { key: string; title: string };

export type Refusal = { error: "invalid-request" | "not-found" | "forbidden"; message: string };
export type Outcome<T> = { ok: true; value: T } | ({ ok: false } & Refusal);

const invalid = (message: string): { ok: false } & Refusal => ({
  ok: false,
  error: "invalid-request",
  message,
});

/**
 * The permission rules: reading needs `data.read`, which every role and a share link hold, and
 * writing needs `data.write`, which Contributors, Editors and Owners hold. The page hides what a
 * viewer cannot do, but these are what refuse.
 */
export const mayRead = (caller: Caller): boolean => caller.can("data.read");
export const mayWrite = (caller: Caller): boolean =>
  caller.kind !== "anonymous" && caller.can("data.write");

const refused = (): { ok: false } & Refusal => ({
  ok: false,
  error: "forbidden",
  message: "Your role can read this list but not change it.",
});

// The comment target's EntityKey form, so every todo can be commented on. No `_` at
// the start: the platform refuses it there.
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const isTodoKey = (key: string): boolean => keyPattern.test(key);

/** At most this many todos in one save, so one call stays one small transaction. */
export const saveLimit = 100;
/** The most todos one read answers, so a reply stays far below the platform's 4 MiB cap. */
export const pageLimit = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** save_todos' arguments: `{todos: [{key, title}]}`, 1 to 100, each key once. */
export function parseSave(value: unknown): Outcome<TodoInput[]> {
  if (!isRecord(value) || !Array.isArray(value["todos"]) || Object.keys(value).length !== 1)
    return invalid("Send {todos: [{key, title}]}, the todos to add or rename, and nothing else.");
  const list: unknown[] = value["todos"];
  if (list.length === 0 || list.length > saveLimit)
    return invalid(`Send 1 to ${saveLimit} todos at a time; this call had ${list.length}.`);
  const parsed: TodoInput[] = [];
  const seen = new Set<string>();
  for (const [index, item] of list.entries()) {
    const at = `todos[${index}]`;
    if (!isRecord(item) || Object.keys(item).some((field) => field !== "key" && field !== "title"))
      return invalid(`${at} is {key, title} and nothing else; a tick happens on the page.`);
    const { key, title } = item;
    if (typeof key !== "string" || !isTodoKey(key))
      return invalid(
        `${at}.key is 1 to 128 letters, digits, ., _, : or -, starting with a letter or digit.`,
      );
    if (typeof title !== "string" || title.trim() === "" || title.length > 200)
      return invalid(`${at}.title is 1 to 200 characters.`);
    if (seen.has(key)) return invalid(`The key ${key} is listed twice.`);
    seen.add(key);
    parsed.push({ key, title: title.trim() });
  }
  return { ok: true, value: parsed };
}

const toTodo = (row: typeof todos.$inferSelect): Todo => ({
  key: row.key,
  title: row.title,
  done: row.doneAt !== null,
  doneBy: row.doneBy,
  doneAt: row.doneAt,
  createdBy: row.createdBy,
});

// A cursor names the last todo of a page by its place in the order: created_at, then key. Neither
// can hold "|", so it splits back unambiguously.
export function parseCursor(cursor: string): [string, string] | null {
  const [createdAt, key, ...rest] = cursor.split("|");
  return rest.length === 0 &&
    createdAt !== undefined &&
    key !== undefined &&
    !Number.isNaN(Date.parse(createdAt)) &&
    isTodoKey(key)
    ? [createdAt, key]
    : null;
}

/** Todos oldest first, at most `limit`, after the one `after` names (keyset paging). */
export function listTodos(
  db: Database,
  after: [string, string] | null = null,
  limit = pageLimit,
): Page {
  const rows = db
    .select()
    .from(todos)
    .where(
      after === null
        ? undefined
        : sql`(${todos.createdAt}, ${todos.key}) > (${after[0]}, ${after[1]})`,
    )
    .orderBy(asc(todos.createdAt), asc(todos.key))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    todos: page.map(toTodo),
    ...(rows.length > limit && last !== undefined
      ? { nextCursor: `${last.createdAt}|${last.key}` }
      : {}),
  };
}

/** The first page of todos, or the one after `cursor`, an earlier page's nextCursor unchanged. */
export function readPage(
  db: Database,
  caller: Caller,
  cursor: unknown,
): Outcome<Page | VisitorPage> {
  if (!mayRead(caller))
    return {
      ok: false,
      error: "forbidden",
      message: "Your access does not include reading this list.",
    };
  let after: [string, string] | null = null;
  if (cursor !== undefined && cursor !== null) {
    after = typeof cursor === "string" ? parseCursor(cursor) : null;
    if (after === null)
      return invalid("cursor is the nextCursor an earlier read answered, unchanged.");
  }
  const page = listTodos(db, after);
  if (caller.kind !== "anonymous") return { ok: true, value: page };
  const anonymous: VisitorTodo[] = page.todos.map(({ key, title, done, doneAt }) => ({
    key,
    title,
    done,
    doneAt,
  }));
  return { ok: true, value: { ...page, todos: anonymous } };
}

/** save_todos and the page's add form: parse, save, then tell every open page. */
export async function saveAndNotify(scope: Scope, args: unknown): Promise<Outcome<string[]>> {
  const parsed = parseSave(args);
  if (!parsed.ok) return parsed;
  const saved = saveTodos(scope.db, scope.caller, parsed.value, new Date());
  if (saved.ok) await scope.notify(channel, saved.value);
  return saved;
}

/** Adds new todos and renames existing ones by key, all or none. Never touches done. */
export function saveTodos(
  db: Database,
  caller: Caller,
  inputs: readonly TodoInput[],
  now: Date,
): Outcome<string[]> {
  if (caller.kind === "anonymous" || !mayWrite(caller)) return refused();
  const keys = inputs.map((input) => input.key);
  const stamp = now.toISOString();
  db.transaction((tx) => {
    const existing = new Set(
      tx
        .select({ key: todos.key })
        .from(todos)
        .where(inArray(todos.key, keys))
        .all()
        .map((row) => row.key),
    );
    for (const { key, title } of inputs)
      if (existing.has(key))
        tx.update(todos).set({ title, updatedAt: stamp }).where(eq(todos.key, key)).run();
      else
        tx.insert(todos)
          .values({ key, title, createdBy: caller.id, createdAt: stamp, updatedAt: stamp })
          .run();
  });
  return { ok: true, value: keys };
}

/** Ticks a todo done, or back to open. */
export function tickTodo(
  db: Database,
  caller: Caller,
  key: string,
  done: boolean,
  now: Date,
): Outcome<Todo> {
  if (caller.kind === "anonymous" || !mayWrite(caller)) return refused();
  const stamp = now.toISOString();
  const changes = done
    ? { doneBy: caller.id, doneAt: stamp, updatedAt: stamp }
    : { doneBy: null, doneAt: null, updatedAt: stamp };
  const updated = db.update(todos).set(changes).where(eq(todos.key, key)).returning().get();
  return updated === undefined
    ? { ok: false, error: "not-found", message: "This todo is gone. Reload the list." }
    : { ok: true, value: toTodo(updated) };
}
