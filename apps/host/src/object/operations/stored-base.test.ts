import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { ActorId, ArtifactId, Digest, Revision } from "@bricole/protocol";
import { migrations } from "../storage/migrate";
import { insertBaseRevision, insertRevisionBase, recordBaseMove } from "../storage/base-write";
import { insertArtifact, insertRevision } from "../storage/revision-write";
import { readStoredRevision } from "./stored-bundles";
import { recordedManifest, servedManifest } from "./stored-base";

// A follower whose channel moved serves the new base revision live, while its pinned history stays
// on the base revision each revision recorded at publish. Run on SQLite against the
// artifact schema itself.

const at = "2026-12-04T12:00:00.000Z";
const owner = ActorId.parse(`act_${"a".repeat(26)}`);
const instance = ArtifactId.parse(`art_${"i".repeat(26)}`);
const base = ArtifactId.parse(`art_${"b".repeat(26)}`);
const digest = (letter: string) => Digest.parse(`sha256:${letter.repeat(64)}`);
const page = (letter: string) => ({
  path: "index.html",
  digest: digest(letter),
  size: 64,
  type: "text/html",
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
    id: instance,
    createdBy: owner,
    requestKey: undefined,
    createDigest: digest("c"),
    createdAt: at,
  });
  // Revision 1 follows the base's stable channel, published when it pointed at base revision 4.
  insertRevision(sql, {
    revision: Revision.parse(1),
    title: "Garden log",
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
  for (const [revision, letter] of [
    [4, "4"],
    [5, "5"],
  ] as const)
    insertBaseRevision(
      sql,
      base,
      revision,
      JSON.stringify({ entry: "index.html" }),
      undefined,
      [page(letter)],
      at,
    );
  recordBaseMove(sql, { revision: 1, artifact: base, baseRevision: 4, cause: "create", at });
});

const moveTo5 = () =>
  recordBaseMove(sql, { revision: 1, artifact: base, baseRevision: 5, cause: "release", at });

const stored = () => {
  const revision = readStoredRevision(sql, 1);
  if (revision === undefined) throw new Error("revision 1 is missing");
  return revision.manifest;
};

test("pinned history of the head overlays the base revision it recorded after the channel moved", () => {
  moveTo5();
  const head = Revision.parse(1);
  expect(servedManifest(sql, head, head, stored())?.manifest.files).toEqual([page("5")]);
  const pinned = recordedManifest(sql, head, stored());
  expect(pinned?.base?.revision).toBe(Revision.parse(4));
  expect(pinned?.manifest.files).toEqual([page("4")]);
});
