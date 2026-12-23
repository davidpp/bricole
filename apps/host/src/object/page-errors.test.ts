import { defaultLimits } from "@bricole/protocol/limits";
import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { ActorId, PageErrorReport, TokenId } from "@bricole/protocol";
import type { ObjectContext } from "./context";
import { reportPageError } from "./operations/page-errors";
import type { ActorCaller } from "./rpc";
import { selectLogs } from "./storage/log-read";
import { artifact } from "./storage/migrations/0001-artifact";
import { artifactDeletion } from "./storage/migrations/0003-artifact-deletion";
import { pageLogs } from "./storage/migrations/0002-page-logs";
import { workspaceAccess } from "./storage/migrations/0017-workspace-access";

// Who may report a page's error and which revision it may name, on SQLite with the artifact's own
// migrations. The route's Origin check, body limit and parse are checked on the local Worker.

const at = "2026-11-24T12:00:00.000Z";
const digest = `sha256:${"0a".repeat(32)}`;
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const owner = actor("a");
const viewer = actor("c");
const stranger = actor("d");

let db: Database;
let context: ObjectContext;

beforeEach(() => {
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  db.run(artifact);
  db.run(artifactDeletion);
  db.run(pageLogs);
  db.run(workspaceAccess);
  db.run("INSERT INTO blobs (digest, size, created_at) VALUES (?, 5, ?)", [digest, at]);
  for (const revision of [1, 2]) {
    db.run(
      "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (?, 'Week of Nov 23', ?, '{\"entry\":\"index.html\"}', ?, ?)",
      [revision, owner, digest, at],
    );
    db.run(
      "INSERT INTO revision_files (revision, position, path, digest, size, type) VALUES (?, 0, 'index.html', ?, 5, 'text/html')",
      [revision, digest],
    );
  }
  db.run(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (1, ?, 2, ?, ?, ?)",
    [`art_${"x".repeat(26)}`, owner, digest, at],
  );
  for (const [who, role] of [
    [owner, "owner"],
    [viewer, "viewer"],
  ] as const)
    db.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)", [
      who,
      role,
      owner,
      at,
    ]);
  const sql = {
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
  };
  context = { storage: { sql }, env: {} } as unknown as ObjectContext;
});

const as = (who: ActorId): ActorCaller => ({
  actor: who,
  credential: { kind: "service-token" },
  attested: { kind: "token", id: TokenId.parse(`tok_${"t".repeat(26)}`) },
});
const report = (fields: Record<string, unknown> = {}) =>
  PageErrorReport.parse({
    revision: 1,
    kind: "error",
    message: "TypeError: x is undefined",
    stack: "at render (app.js:1:2)",
    path: "/settings",
    ...fields,
  });
const stored = () =>
  selectLogs(context.storage.sql, undefined, 10, Date.now(), defaultLimits.retention);

test("a viewer's report is stored as the page's error, against the revision it names", async () => {
  expect(await reportPageError(context, as(viewer), report())).toEqual({ ok: true, value: null });
  expect(
    await reportPageError(context, as(viewer), report({ kind: "rejection", revision: 2 })),
  ).toEqual({ ok: true, value: null });
  const [rejection, error] = stored();
  expect(error).toMatchObject({
    level: "error",
    message: "Uncaught TypeError: x is undefined (on /settings)\nat render (app.js:1:2)",
    source: "page",
    revision: 1,
  });
  expect(rejection).toMatchObject({
    message:
      "Unhandled rejection: TypeError: x is undefined (on /settings)\nat render (app.js:1:2)",
    revision: 2,
  });
});

test("someone with no grant is refused and nothing is stored", async () => {
  expect(await reportPageError(context, as(stranger), report())).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
  expect(stored()).toEqual([]);
});

test("a revision past the head is refused", async () => {
  const refused = await reportPageError(context, as(viewer), report({ revision: 3 }));
  expect(refused).toMatchObject({ ok: false, error: { error: "invalid-request" } });
  expect(stored()).toEqual([]);
});
