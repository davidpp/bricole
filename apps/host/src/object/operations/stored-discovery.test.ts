import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { ActorId, ArtifactId, Digest, Revision, type Action } from "@bricole/protocol";
import { migrations } from "../storage/migrate";
import { insertBaseRevision, insertRevisionBase, recordBaseMove } from "../storage/base-write";
import { insertArtifact, insertRevision } from "../storage/revision-write";
import { readHeadSkill } from "./stored-bundles";
import { decode } from "./stored-wire";
import { discoveredTools, readDiscoveredTools } from "./stored-discovery";

// An instance's tools and skill are its base revision's, held in its own storage:
// discovery reads them there, filtered by the caller's actions, before and after the first move.
// Run on SQLite against the artifact schema itself.

const at = "2026-12-04T12:00:00.000Z";
const owner = ActorId.parse(`act_${"a".repeat(26)}`);
const base = ArtifactId.parse(`art_${"b".repeat(26)}`);
const digest = (letter: string) => Digest.parse(`sha256:${letter.repeat(64)}`);
const skill = { path: "SKILL.md", digest: digest("5"), size: 120, type: "text/plain" };

const tool = (name: string, action: Action) => ({
  name,
  description: `The fictional ${name}.`,
  inputSchema: { type: "object" },
  action,
});

let sql: SqlStorage;

beforeEach(() => {
  const db = new Database(":memory:");
  for (const migration of migrations) db.run(migration);
  sql = {
    exec(query: string, ...bindings: (string | number | null)[]) {
      const rows = db.query(query).all(...bindings) as Record<string, SqlStorageValue>[];
      const written = db.query<{ n: number }, []>("SELECT changes() AS n").get()?.n ?? 0;
      let next = 0;
      return {
        toArray: () => rows,
        rowsWritten: written,
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
      };
    },
  } as unknown as SqlStorage;
  insertArtifact(sql, {
    id: `art_${"i".repeat(26)}`,
    createdBy: owner,
    requestKey: undefined,
    createDigest: digest("c"),
    createdAt: at,
  });
  // Revision 1 of the instance follows the base's stable channel and ships no file of its own.
  insertRevision(sql, {
    revision: Revision.parse(1),
    title: "Kitchen pantry",
    author: owner,
    via: undefined,
    manifest: JSON.stringify({ base: { artifact: base, channel: "stable" } }),
    manifestDigest: digest("d"),
    rollbackOf: undefined,
    createdAt: at,
    files: [],
    registry: undefined,
  });
  insertRevisionBase(sql, 1, { artifact: base, channel: "stable", revision: 4 });
  insertBaseRevision(
    sql,
    base,
    4,
    JSON.stringify({ mcp: true, skill: "SKILL.md" }),
    JSON.stringify([tool("read_items", "data.read"), tool("save_items", "data.write")]),
    [skill],
    at,
  );
});

const listed = (actions: Action[]) => {
  const tools = readDiscoveredTools(sql, 1, new Set(actions));
  return tools && decode(discoveredTools, tools).map(({ name }) => name);
};

test("before its first move an instance lists no tools and names no skill", () => {
  expect(listed(["data.read", "data.write"])).toBeUndefined();
  expect(readHeadSkill(sql)).toBeUndefined();
});

test("an instance lists its base revision's tools the caller may call, and its skill", () => {
  recordBaseMove(sql, { revision: 1, artifact: base, baseRevision: 4, cause: "create", at });
  expect(listed(["data.read", "data.write"])).toEqual(["read_items", "save_items"]);
  expect(listed(["data.read"])).toEqual(["read_items"]);
  expect(listed([])).toEqual([]);
  expect(readHeadSkill(sql)).toEqual(skill);
});
