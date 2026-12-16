import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { grantsInJoinOrder, pendingRemovalRows, standingOwnerCount } from "./grant-read";
import { migrations } from "./migrate";

// The last-owner rule and the order people are listed in are decided in these statements' SQL, so
// they run on SQLite, the engine a Durable Object runs. The removal protocol around them, the
// directory call and the crash recovery, is checked on the local Worker.

let db: Database;

beforeEach(() => {
  db = new Database(":memory:");
  for (const statements of migrations) db.run(statements);
});

let seq = 0;
/** A grant as the operations write one: the grant row and its membership update. */
function granted(actor: string, role: string, grantedAt: string, removalSeq: number | null = null) {
  seq += 1;
  db.run(
    "INSERT INTO catalog_updates (seq, actor, role, since, changed_by, recorded_at) VALUES (?, ?, ?, ?, 'act_avery', ?)",
    [seq, actor, role, grantedAt, grantedAt],
  );
  db.run(
    "INSERT INTO grants (actor, role, granted_by, granted_at, removal_seq) VALUES (?, ?, 'act_avery', ?, ?) ON CONFLICT (actor) DO UPDATE SET role = excluded.role, granted_at = excluded.granted_at, removal_seq = excluded.removal_seq",
    [actor, role, grantedAt, removalSeq],
  );
}

const standing = (except: string) =>
  db.query<{ owners: number }, [string]>(standingOwnerCount).get(except)?.owners;

test("a removal in progress counts as done, so two owners removing each other cannot leave none", () => {
  granted("act_avery", "owner", "2026-11-23T08:00:00.000Z");
  granted("act_blake", "owner", "2026-11-23T09:00:00.000Z");
  expect(standing("act_avery")).toBe(1);
  // Avery's removal of Blake is reserved: Blake's own removal of Avery must now be refused.
  db.run("UPDATE grants SET removal_seq = 9 WHERE actor = 'act_blake'");
  expect(standing("act_avery")).toBe(0);
  expect(standing("act_blake")).toBe(1);
});

test("people are listed in the order they joined, which a later role change keeps", () => {
  granted("act_avery", "owner", "2026-11-23T08:00:00.000Z");
  granted("act_blake", "viewer", "2026-11-23T09:00:00.000Z");
  granted("act_casey", "contributor", "2026-11-23T10:00:00.000Z");
  granted("act_blake", "editor", "2026-11-23T11:00:00.000Z");
  expect(db.query(grantsInJoinOrder).all()).toEqual([
    { actor: "act_avery", role: "owner" },
    { actor: "act_blake", role: "editor" },
    { actor: "act_casey", role: "contributor" },
  ]);
});

test("a reserved removal is found with the since its tombstone carries", () => {
  granted("act_avery", "owner", "2026-11-23T08:00:00.000Z");
  granted("act_blake", "viewer", "2026-11-23T09:00:00.000Z");
  seq += 1;
  db.run(
    "INSERT INTO catalog_updates (seq, actor, role, since, changed_by, recorded_at) VALUES (?, 'act_blake', NULL, '2026-11-23T09:00:00.000Z', 'act_avery', '2026-11-23T12:00:00.000Z')",
    [seq],
  );
  db.run("UPDATE grants SET removal_seq = ? WHERE actor = 'act_blake'", [seq]);
  expect(db.query(pendingRemovalRows).all()).toEqual([
    {
      actor: "act_blake",
      removal_seq: seq,
      removal_by: null,
      since: "2026-11-23T09:00:00.000Z",
      changed_by: "act_avery",
    },
  ]);
});
