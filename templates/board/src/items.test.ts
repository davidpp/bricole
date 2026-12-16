import { Database as Sqlite } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  type Caller,
  type Database,
  isItemKey,
  keyFromSegment,
  listItems,
  mayMove,
  moveItem,
  pageFor,
  parseCursor,
  parseUpsert,
  upsertItems,
} from "./items";

// The board's rules against a real SQLite database built from the same migration files the
// platform applies, in bricole.json's order.
const root = join(import.meta.dir, "..");
const manifest: { migrations: string[] } = JSON.parse(
  readFileSync(join(root, "bricole.json"), "utf8"),
);

function database(): Database {
  const sqlite = new Sqlite(":memory:");
  for (const path of manifest.migrations) sqlite.run(readFileSync(join(root, path), "utf8"));
  return drizzle(sqlite);
}

// Fictional actors in the act_ form.
const priya = "act_priyanairfictional2aaaaaaa";
const tomas = "act_tomasvegafictional2bbbbbbb";
const agent = "act_rolloutagentfictional2cccc";
const actor = (id: string, actions: string[]): Caller => ({
  id,
  kind: id === agent ? "agent" : "person",
  can: (action) => actions.includes(action),
});
const contributor = (id: string) => actor(id, ["artifact.read", "data.write"]);
const owner = (id: string) => actor(id, ["artifact.read", "data.write", "data.writeAll"]);
const viewer = (id: string) => actor(id, ["artifact.read"]);

const now = new Date("2026-11-25T18:00:00Z");
const later = new Date("2026-11-25T19:00:00Z");

const find = (key: string) => listItems(db, null).items.find((item) => item.key === key);

let db: Database;
beforeEach(() => {
  db = database();
  const seeded = upsertItems(
    db,
    contributor(agent),
    [
      { key: "flag-eu", title: "Turn the flag on for EU", owner: priya, status: "in-progress" },
      { key: "runbook", title: "Write the rollback runbook", owner: null },
    ],
    now,
  );
  expect(seeded.ok).toBe(true);
});

describe("reading", () => {
  test("a new item without a status is todo, and one status filters", () => {
    expect(find("runbook")).toMatchObject({ status: "todo", owner: null, note: null });
    expect(listItems(db, "in-progress").items.map((item) => item.key)).toEqual(["flag-eu"]);
    expect(listItems(db, "blocked").items).toEqual([]);
  });

  test("a cursor reads every item once, in order, across pages", () => {
    const more = Array.from({ length: 5 }, (_, index) => ({
      key: `item-${index}`,
      title: `Item ${index}`,
    }));
    expect(upsertItems(db, contributor(agent), more, later).ok).toBe(true);
    const seen: string[] = [];
    let after: [string, string] | null = null;
    for (let pages = 0; pages < 10; pages++) {
      const page = listItems(db, null, after, 3);
      seen.push(...page.items.map((item) => item.key));
      if (page.nextCursor === undefined) break;
      after = parseCursor(page.nextCursor);
      expect(after).not.toBeNull();
    }
    expect(seen).toEqual(listItems(db, null).items.map((item) => item.key));
    expect(seen).toHaveLength(7);
  });

  test("an update does not move an item in the paging order", () => {
    const before = listItems(db, null).items.map((item) => item.key);
    upsertItems(db, contributor(agent), [{ key: "flag-eu", title: "Flag on, EU" }], later);
    expect(listItems(db, null).items.map((item) => item.key)).toEqual(before);
  });

  test("a cursor the board could not have given is refused", () => {
    expect(parseCursor("not-a-cursor")).toBeNull();
    // Date.parse reads these, but the board only ever writes toISOString's form.
    expect(parseCursor("2026-11-25|flag-eu")).toBeNull();
    expect(parseCursor("2026-11-25T18:00:00Z|flag-eu")).toBeNull();
    expect(parseCursor("2026-11-25T18:00:00.000Z|flag eu")).toBeNull();
    expect(parseCursor("2026-11-25T18:00:00.000Z|a|b")).toBeNull();
    expect(parseCursor("2026-11-25T18:00:00.000Z|flag-eu")).toEqual([
      "2026-11-25T18:00:00.000Z",
      "flag-eu",
    ]);
  });

  test("a route segment is decoded before it names an item", () => {
    expect(isItemKey("flag-eu")).toBe(true);
    expect(isItemKey("flag eu")).toBe(false);
    expect(keyFromSegment(encodeURIComponent("release:eu"))).toBe("release:eu");
    expect(keyFromSegment("release:eu")).toBe("release:eu");
    expect(keyFromSegment("%E0%A4%A")).toBeNull();
    expect(keyFromSegment("flag%20eu")).toBeNull();
  });
});

describe("moving an item on the page", () => {
  test("the item's owner moves it, and the change stamps updatedAt", () => {
    const moved = moveItem(db, contributor(priya), "flag-eu", "blocked", later);
    expect(moved).toMatchObject({
      ok: true,
      value: { status: "blocked", updatedAt: later.toISOString() },
    });
  });

  test("another contributor is refused, and nothing changes", () => {
    const refused = moveItem(db, contributor(tomas), "flag-eu", "done", later);
    expect(refused).toMatchObject({ ok: false, error: "forbidden" });
    expect(find("flag-eu")?.status).toBe("in-progress");
  });

  test("whoever added an unowned item and the board's Owners move it; a viewer who owns it cannot", () => {
    expect(moveItem(db, contributor(agent), "runbook", "in-progress", later).ok).toBe(true);
    expect(moveItem(db, owner(tomas), "runbook", "done", later).ok).toBe(true);
    expect(moveItem(db, owner(tomas), "flag-eu", "blocked", later).ok).toBe(true);
    expect(mayMove(viewer(priya), { createdBy: agent, owner: priya })).toBe(false);
  });

  test("once an item has an owner, its creator no longer moves it", () => {
    expect(moveItem(db, contributor(agent), "flag-eu", "done", later)).toMatchObject({
      ok: false,
      error: "forbidden",
    });
    expect(find("flag-eu")?.status).toBe("in-progress");
  });

  test("an unowned item is not a stranger's to move, and a missing one is not-found", () => {
    expect(moveItem(db, contributor(priya), "runbook", "done", later)).toMatchObject({
      ok: false,
      error: "forbidden",
    });
    expect(moveItem(db, owner(priya), "gone", "done", later)).toMatchObject({
      error: "not-found",
    });
  });
});

describe("upserts", () => {
  test("an agent's second upsert moves an unowned item and changes only what it sends", () => {
    const again = upsertItems(
      db,
      contributor(agent),
      [
        { key: "runbook", title: "Write the rollback runbook", status: "blocked" },
        { key: "flag-eu", title: "Turn the flag on for EU", note: "Ramping at noon." },
      ],
      later,
    );
    expect(again.ok).toBe(true);
    expect(find("runbook")).toMatchObject({ status: "blocked", owner: null });
    expect(find("flag-eu")).toMatchObject({
      status: "in-progress",
      owner: priya,
      note: "Ramping at noon.",
      createdAt: now.toISOString(),
      updatedAt: later.toISOString(),
    });
  });

  test("its creator cannot move an owned item through upsert_items either, even while reassigning it", () => {
    for (const change of [
      { key: "flag-eu", title: "Turn the flag on for EU", status: "done" as const },
      { key: "flag-eu", title: "Turn the flag on for EU", owner: tomas, status: "done" as const },
    ])
      expect(upsertItems(db, contributor(agent), [change], later)).toMatchObject({
        ok: false,
        error: "forbidden",
      });
    // Resending the status it already has is not a move.
    const same = [
      { key: "flag-eu", title: "Turn the flag on for EU", status: "in-progress" as const },
    ];
    expect(upsertItems(db, contributor(agent), same, later).ok).toBe(true);
    expect(find("flag-eu")).toMatchObject({ status: "in-progress", owner: priya });
  });

  test("whoever added an item reassigns it; its current owner, who did not add it, cannot", () => {
    // Priya owns it but did not add it: she can move it, not take it over or rewrite it.
    for (const change of [
      { key: "flag-eu", title: "Turn the flag on for EU", owner: tomas },
      { key: "flag-eu", title: "Renamed by Priya" },
      { key: "flag-eu", title: "Turn the flag on for EU", status: "done" as const },
    ])
      expect(upsertItems(db, contributor(priya), [change], later)).toMatchObject({
        ok: false,
        error: "forbidden",
      });
    expect(find("flag-eu")).toMatchObject({ owner: priya, title: "Turn the flag on for EU" });
    expect(moveItem(db, contributor(priya), "flag-eu", "done", later).ok).toBe(true);

    const moved = upsertItems(
      db,
      contributor(agent),
      [{ key: "flag-eu", title: "Turn the flag on for EU", owner: tomas }],
      later,
    );
    expect(moved.ok).toBe(true);
    expect(moveItem(db, contributor(priya), "flag-eu", "in-progress", later)).toMatchObject({
      ok: false,
      error: "forbidden",
    });
    expect(moveItem(db, contributor(tomas), "flag-eu", "in-progress", later).ok).toBe(true);
  });

  test("an agent cannot make itself an item's owner", () => {
    expect(
      upsertItems(db, contributor(agent), [{ key: "x", title: "X", owner: agent }], later),
    ).toMatchObject({ ok: false, error: "invalid-request" });
    expect(listItems(db, null).items.map((item) => item.key)).not.toContain("x");
  });

  test("changing someone else's item is refused whole", () => {
    const refused = upsertItems(
      db,
      contributor(tomas),
      [
        { key: "new-one", title: "Tell support" },
        { key: "flag-eu", title: "Renamed" },
      ],
      later,
    );
    expect(refused).toMatchObject({ ok: false, error: "forbidden" });
    expect(listItems(db, null).items.map((item) => item.key)).not.toContain("new-one");
  });

  test("a viewer cannot add", () => {
    expect(upsertItems(db, viewer(priya), [{ key: "x", title: "X" }], later)).toMatchObject({
      ok: false,
      error: "forbidden",
    });
  });

  test("someone who opened a share link reads whether an item is owned, never anyone's act_ ID", () => {
    const visitor: Caller = { kind: "anonymous", can: (action) => action === "data.read" };
    const page = pageFor(visitor, listItems(db, null));
    expect(page.items.map((item) => [item.key, "assigned" in item && item.assigned])).toEqual([
      ["flag-eu", true],
      ["runbook", false],
    ]);
    const sent = JSON.stringify(page);
    for (const id of [priya, agent]) expect(sent).not.toContain(id);
    expect(pageFor(contributor(priya), listItems(db, null)).items[0]).toMatchObject({
      owner: priya,
      createdBy: agent,
    });
  });

  test("someone who opened a share link changes nothing, whatever actions they claim", () => {
    const visitor: Caller = { kind: "anonymous", can: () => true };
    expect(upsertItems(db, visitor, [{ key: "x", title: "X" }], later)).toMatchObject({
      ok: false,
      error: "forbidden",
    });
    expect(moveItem(db, visitor, "runbook", "done", later)).toMatchObject({ error: "forbidden" });
    expect(mayMove(visitor, { createdBy: agent, owner: null })).toBe(false);
    expect(find("runbook")?.status).toBe("todo");
  });

  test("arguments are checked before anything is written", () => {
    expect(parseUpsert({ items: [] })).toMatchObject({ ok: false });
    expect(parseUpsert({ items: [{ key: "a b", title: "x" }] })).toMatchObject({ ok: false });
    expect(parseUpsert({ items: [{ key: "a", title: "x", owner: "Priya" }] })).toMatchObject({
      ok: false,
    });
    expect(parseUpsert({ items: [{ key: "a", title: "x", owner: priya }] }).ok).toBe(true);
    expect(parseUpsert({ items: [{ key: "a", title: "x", status: "shipped" }] })).toMatchObject({
      ok: false,
      message: "items[0].status is one of todo, in-progress, blocked, done.",
    });
    expect(
      parseUpsert({
        items: [
          { key: "a", title: "x" },
          { key: "a", title: "y" },
        ],
      }),
    ).toMatchObject({ ok: false });
    expect(parseUpsert({ items: [{ key: "a", title: "x", note: 7 }] })).toMatchObject({
      ok: false,
    });
    expect(parseUpsert({ items: [{ key: "a", title: "x", done: true }] })).toMatchObject({
      ok: false,
      message:
        "items[0] has a field the board does not know: done. Send only key, title, owner, status, note.",
    });
    expect(parseUpsert({ items: [{ key: "a", title: "x" }], dryRun: true })).toMatchObject({
      ok: false,
    });
    expect(
      parseUpsert({ items: [{ key: "a", title: " x ", status: "blocked", note: " " }] }),
    ).toEqual({ ok: true, value: [{ key: "a", title: "x", status: "blocked", note: null }] });
  });
});
