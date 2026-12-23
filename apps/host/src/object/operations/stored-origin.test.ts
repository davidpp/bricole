import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { ActorId } from "@bricole/protocol";
import type { ActorCaller } from "../rpc";
import { artifact } from "../storage/migrations/0001-artifact";
import { artifactDeletion } from "../storage/migrations/0003-artifact-deletion";
import { workspaceAccess } from "../storage/migrations/0017-workspace-access";
import { refuseWithoutGrant } from "./stored-origin";

// The grant is the first thing a request on an artifact's origin meets, before its path is looked
// at, so a caller whose grant is gone gets one answer whether the path names a file, server code,
// nothing, or a head that does not exist yet. Run on SQLite against the schema itself.

const at = "2026-11-23T12:00:00.000Z";
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const owner = actor("a");
const viewer = actor("c");
const removed = actor("d");
const as = (who: ActorId): ActorCaller => ({
  actor: who,
  credential: { kind: "session" },
  attested: { kind: "session" },
});

let db: Database;
let sql: SqlStorage;

beforeEach(() => {
  db = new Database(":memory:");
  db.run(artifact);
  db.run(artifactDeletion);
  db.run(workspaceAccess);
  // A created artifact whose head has no revision yet: the gate must not depend on one.
  for (const [who, role] of [
    [owner, "owner"],
    [viewer, "viewer"],
    [removed, "contributor"],
  ] as const)
    db.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)", [
      who,
      role,
      owner,
      at,
    ]);
  db.run("DELETE FROM grants WHERE actor = ?", [removed]);
  sql = {
    exec(query: string, ...bindings: (string | number | null)[]) {
      const rows = db.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      let next = 0;
      return {
        toArray: () => rows,
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
      };
    },
  } as unknown as SqlStorage;
});

test("a caller holding a grant passes, with or without a head", () => {
  expect(refuseWithoutGrant(sql, as(owner))).toBeUndefined();
  expect(refuseWithoutGrant(sql, as(viewer))).toBeUndefined();
});

test("a caller whose grant is gone, or who never had one, gets the shared refusal", async () => {
  for (const who of [removed, actor("e")]) {
    const answer = refuseWithoutGrant(sql, as(who));
    expect(answer?.status).toBe(404);
    expect(answer?.headers.get("Clear-Site-Data")).toBe('"cache", "storage"');
    expect(answer?.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await answer?.json()).toMatchObject({ error: "not-found" });
  }
});
