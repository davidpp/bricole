// What an item is and who may change it: the board's own rules, over its own table. The server's
// routes and its tools both call these, so a page and an agent are held to the same rules. Written
// against any synchronous Drizzle SQLite database, so the same queries run on env.DB and in tests.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import { items } from "./schema";

export type Database = BaseSQLiteDatabase<"sync", unknown, Record<string, never>>;

/**
 * Who is asking, as @bricole/sdk/server's viewer gives it: the actions they hold, and for a member
 * an act_ ID and whether a person or an agent is behind it. Someone who opened a share link is
 * anonymous and only reads.
 */
export type Caller =
  | { readonly kind: "anonymous"; can(action: string): boolean }
  | { readonly id: string; readonly kind: "person" | "agent"; can(action: string): boolean };

/** Every status an item can have, in the order work moves through them. */
export const statuses = ["todo", "in-progress", "blocked", "done"] as const;
export type Status = (typeof statuses)[number];

export const isStatus = (value: unknown): value is Status =>
  typeof value === "string" && (statuses as readonly string[]).includes(value);

/** An item as the page and read_items show it. */
export type Item = {
  key: string;
  title: string;
  /** The act_ ID of whoever owns the item, or null. Not the board's Owner role. */
  owner: string | null;
  status: Status;
  note: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

/**
 * What upsert_items and the page's add form send for one item. A field left out keeps its value on
 * an update, and takes its default on an insert: nobody, todo, no note.
 */
export type ItemInput = {
  key: string;
  title: string;
  owner?: string | null;
  status?: Status;
  note?: string | null;
};

export type Refusal = {
  error: "invalid-request" | "not-found" | "forbidden";
  message: string;
};
export type Outcome<T> = { ok: true; value: T } | ({ ok: false } & Refusal);

const invalid = (message: string): { ok: false } & Refusal => ({
  ok: false,
  error: "invalid-request",
  message,
});

/** At most this many items in one upsert, so one call stays one small transaction. */
export const upsertLimit = 100;

// The comment target's EntityKey form, so every item key can be commented on.
const keyPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** Whether `key` has the form every item key is created with. */
export const isItemKey = (key: string): boolean => keyPattern.test(key);

/**
 * The item key a URL path segment names, or null. The page encodes keys, so `release:eu` arrives as
 * `release%3Aeu`; a malformed escape names no item.
 */
export function keyFromSegment(segment: string): string | null {
  let key: string;
  try {
    key = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return isItemKey(key) ? key : null;
}
const actorPattern = /^act_[a-z2-7]{26}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first field of `value` outside `known`, as the tools' additionalProperties: false refuses. */
export function unknownField(value: Record<string, unknown>, known: readonly string[]) {
  return Object.keys(value).find((field) => !known.includes(field));
}

const itemFields = ["key", "title", "owner", "status", "note"] as const;

/** One item from a request. */
export function parseItem(value: unknown, at: string): Outcome<ItemInput> {
  if (!isRecord(value))
    return invalid(`${at} is an item object: {key, title, owner?, status?, note?}.`);
  const extra = unknownField(value, itemFields);
  if (extra !== undefined)
    return invalid(
      `${at} has a field the board does not know: ${extra}. Send only ${itemFields.join(", ")}.`,
    );
  const { key, title, owner, status, note } = value;
  if (typeof key !== "string" || !keyPattern.test(key))
    return invalid(
      `${at}.key is 1 to 128 letters, digits, ., _, : or -, starting with a letter or digit, such as "flag-eu".`,
    );
  if (typeof title !== "string" || title.trim() === "" || title.length > 200)
    return invalid(`${at}.title is the item's name, 1 to 200 characters.`);
  const item: ItemInput = { key, title: title.trim() };
  if (
    owner !== undefined &&
    owner !== null &&
    (typeof owner !== "string" || !actorPattern.test(owner))
  )
    return invalid(
      `${at}.owner is the act_ ID of a person this board is shared with, or null for nobody.`,
    );
  // Only the form is checked here. Server code has no people list (SKILL.md,
  // "What it needs"), so whoever assigns picks a person's act_ ID from people.list() or
  // list_artifact_members. An ID that is not, or no longer, shared with the board just means only the
  // board's Owners can move the item.
  if (owner !== undefined) item.owner = owner;
  if (status !== undefined) {
    if (!isStatus(status)) return invalid(`${at}.status is one of ${statuses.join(", ")}.`);
    item.status = status;
  }
  if (note !== undefined && note !== null && (typeof note !== "string" || note.length > 2000))
    return invalid(`${at}.note is text of at most 2,000 characters, or null for none.`);
  if (note !== undefined) item.note = note === null || note.trim() === "" ? null : note;
  return { ok: true, value: item };
}

/** upsert_items' arguments: `{items: [...]}`, 1 to 100 items, each key once. */
export function parseUpsert(value: unknown): Outcome<ItemInput[]> {
  if (!isRecord(value) || !Array.isArray(value["items"]))
    return invalid("Send {items: [...]}, a list of items to add or update.");
  const extra = unknownField(value, ["items"]);
  if (extra !== undefined) return invalid(`Send only {items: [...]}; ${extra} is not a field.`);
  const list: unknown[] = value["items"];
  if (list.length === 0 || list.length > upsertLimit)
    return invalid(`Send 1 to ${upsertLimit} items at a time; this call had ${list.length}.`);
  const parsed: ItemInput[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of list.entries()) {
    const item = parseItem(entry, `items[${index}]`);
    if (!item.ok) return item;
    if (seen.has(item.value.key)) return invalid(`The key ${item.value.key} is listed twice.`);
    seen.add(item.value.key);
    parsed.push(item.value);
  }
  return { ok: true, value: parsed };
}

/**
 * Anyone holding data.write adds items and changes their own; data.writeAll changes anyone's.
 * Changing covers the title, the note and the owner: whoever added an item decides who owns it,
 * even after it was given to someone else, and a Contributor who did not add one cannot take it
 * over. The status follows mayMove instead.
 */
export function mayChange(caller: Caller, item: { createdBy: string }): boolean {
  if (caller.kind === "anonymous") return false;
  return caller.can("data.writeAll") || (caller.can("data.write") && item.createdBy === caller.id);
}

/**
 * Who moves an item's status, on the page or through upsert_items: its owner, or someone with
 * data.writeAll. While nobody owns it, whoever added it moves it too. Once it has an owner, its
 * creator no longer does: as the tracker's assignee alone ticked a chore, the person doing the
 * work says where it stands.
 */
export function mayMove(
  caller: Caller,
  item: { createdBy: string; owner: string | null },
): boolean {
  if (caller.kind === "anonymous") return false;
  if (caller.can("data.writeAll")) return true;
  if (!caller.can("data.write")) return false;
  return item.owner === null ? item.createdBy === caller.id : item.owner === caller.id;
}

const toItem = (row: typeof items.$inferSelect): Item => ({
  key: row.key,
  title: row.title,
  owner: row.owner,
  // Only parsed statuses are written; one a later revision added reads as todo in this code.
  status: isStatus(row.status) ? row.status : "todo",
  note: row.note,
  createdBy: row.createdBy,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

/** The most items one read answers, so a reply stays far below the platform's 4 MiB cap. */
export const pageLimit = 200;

/** One page of items and, when more follow, the cursor that reads the next page. */
export type Page = { items: Item[]; nextCursor?: string };

/** An item as someone who opened a share link reads it: whether someone owns it, never who. */
export type VisitorItem = Omit<Item, "owner" | "createdBy"> & { assigned: boolean };
export type VisitorPage = { items: VisitorItem[]; nextCursor?: string };

/** A page as `caller` may read it: a share link's visitor is sent nobody's act_ ID. */
export function pageFor(caller: Caller, page: Page): Page | VisitorPage {
  if (caller.kind !== "anonymous") return page;
  const anonymous = page.items.map(({ owner, createdBy: _createdBy, ...item }) => ({
    ...item,
    assigned: owner !== null,
  }));
  return { ...page, items: anonymous };
}

// A cursor names the last item of a page by its place in the order: created_at, key. Neither holds
// "|", and neither changes after the item is added, so the cursor splits back unambiguously and an
// update between two pages never moves an item across the cut.
const cursorOf = (item: Item) => `${item.createdAt}|${item.key}`;

/** Parses a cursor that listItems gave, or null for one it could not have given. */
export function parseCursor(cursor: string): [string, string] | null {
  const parts = cursor.split("|");
  const [createdAt, key] = parts;
  if (parts.length !== 2 || createdAt === undefined || key === undefined) return null;
  // Only a time as toISOString writes it, which is how every created_at is stored.
  const time = Date.parse(createdAt);
  if (Number.isNaN(time) || new Date(time).toISOString() !== createdAt) return null;
  return keyPattern.test(key) ? [createdAt, key] : null;
}

/**
 * The items with one status, or every item when `status` is null, oldest first: at most `limit`,
 * after the item `after` names. Keyset paging, so an item added between two pages is neither
 * skipped nor read twice.
 */
export function listItems(
  db: Database,
  status: Status | null,
  after: [string, string] | null = null,
  limit = pageLimit,
): Page {
  const conditions = [
    ...(status === null ? [] : [eq(items.status, status)]),
    ...(after === null
      ? []
      : [sql`(${items.createdAt}, ${items.key}) > (${after[0]}, ${after[1]})`]),
  ];
  const rows = db
    .select()
    .from(items)
    .where(conditions.length === 0 ? undefined : and(...conditions))
    .orderBy(asc(items.createdAt), asc(items.key))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit).map(toItem);
  const last = page.at(-1);
  return {
    items: page,
    ...(rows.length > limit && last !== undefined ? { nextCursor: cursorOf(last) } : {}),
  };
}

/**
 * Adds new items and updates existing ones by key, all or none. Refused whole if the caller may not
 * add, may not change one of the existing items, or may not move one whose status it changes.
 */
export function upsertItems(
  db: Database,
  caller: Caller,
  inputs: readonly ItemInput[],
  now: Date,
): Outcome<string[]> {
  if (caller.kind === "anonymous" || !caller.can("data.write"))
    return {
      ok: false,
      error: "forbidden",
      message: "Your role can read the board but not add to it.",
    };
  // An agent is never an item's owner: owners are the people doing the work. It can only spot
  // itself; other agents' IDs need the server people read the platform lacks (SKILL.md).
  const selfOwned = inputs.find((input) => input.owner === caller.id && caller.kind === "agent");
  if (selfOwned !== undefined)
    return {
      ok: false,
      error: "invalid-request",
      message: `An item's owner is a person on the board, not an agent: ${selfOwned.key}. Nothing was saved.`,
    };
  const keys = inputs.map((input) => input.key);
  const stamp = now.toISOString();
  return db.transaction((tx): Outcome<string[]> => {
    const existing = new Map(
      tx
        .select({
          key: items.key,
          createdBy: items.createdBy,
          owner: items.owner,
          status: items.status,
        })
        .from(items)
        .where(inArray(items.key, keys))
        .all()
        .map((row) => [row.key, row]),
    );
    const refused = [...existing.values()].filter((row) => !mayChange(caller, row));
    if (refused.length > 0)
      return {
        ok: false,
        error: "forbidden",
        message: `Only whoever added an item, or someone with the board's Owner role, can change it: ${refused.map((row) => row.key).join(", ")}. Nothing was saved.`,
      };
    // The status is judged on the item as it stands, before this call reassigns it.
    const unmoved = inputs.filter((input) => {
      const row = existing.get(input.key);
      return (
        row !== undefined &&
        input.status !== undefined &&
        input.status !== row.status &&
        !mayMove(caller, row)
      );
    });
    if (unmoved.length > 0)
      return {
        ok: false,
        error: "forbidden",
        message: `Once an item has an owner, only that owner or the board's Owners move its status: ${unmoved.map((input) => input.key).join(", ")}. Nothing was saved.`,
      };
    for (const { key, title, ...rest } of inputs) {
      if (existing.has(key))
        tx.update(items)
          .set({ title, ...rest, updatedAt: stamp })
          .where(eq(items.key, key))
          .run();
      else
        tx.insert(items)
          .values({
            key,
            title,
            owner: rest.owner ?? null,
            status: rest.status ?? "todo",
            note: rest.note ?? null,
            createdBy: caller.id,
            createdAt: stamp,
            updatedAt: stamp,
          })
          .run();
    }
    return { ok: true, value: keys };
  });
}

/** Moves one item to `status` under mayMove: the page's status menu. */
export function moveItem(
  db: Database,
  caller: Caller,
  key: string,
  status: Status,
  now: Date,
): Outcome<Item> {
  const row = db.select().from(items).where(eq(items.key, key)).get();
  if (row === undefined)
    return { ok: false, error: "not-found", message: "This item was removed. Reload the board." };
  if (!mayMove(caller, row))
    return {
      ok: false,
      error: "forbidden",
      message:
        row.owner === null
          ? "Nobody owns this item yet, so only whoever added it, or the board's Owners, can move it."
          : "Only the item's owner, or the board's Owners, can move it.",
    };
  const updated = db
    .update(items)
    .set({ status, updatedAt: now.toISOString() })
    .where(eq(items.key, key))
    .returning()
    .get();
  return updated === undefined
    ? { ok: false, error: "not-found", message: "This item was removed. Reload the board." }
    : { ok: true, value: toItem(updated) };
}
