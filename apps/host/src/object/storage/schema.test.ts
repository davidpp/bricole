import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { artifact } from "./migrations/0001-artifact";

// The squashed schema's rules live in its SQL: what never changes, what may be cleared, and what
// the checks refuse. These run it on SQLite, the engine a Durable Object runs, with foreign keys
// on as there. What each operation writes is checked on the local Worker by the slice that writes.

let db: Database;
const at = "2026-11-22T12:00:00.000Z";
const digest = `sha256:${"0a".repeat(32)}`;

beforeEach(() => {
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  db.run(artifact);
  db.run(
    "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (1, 'Week of Nov 23', 'act_a', '{\"entry\":\"index.html\"}', ?, ?)",
    [digest, at],
  );
  db.run("INSERT INTO blobs (digest, size, created_at) VALUES (?, 5, ?)", [digest, at]);
  db.run(
    "INSERT INTO revision_files (revision, position, path, digest, size, type) VALUES (1, 0, 'index.html', ?, 5, 'text/html')",
    [digest],
  );
  db.run(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (1, 'art_x', 1, 'act_a', ?, ?)",
    [digest, at],
  );
});

const refuses = (sql: string, params: (string | number | null)[] = []) =>
  expect(() => db.run(sql, params)).toThrow();

test("revisions, their files and registries never change", () => {
  refuses("UPDATE revisions SET title = 'x'");
  refuses("DELETE FROM revisions");
  refuses("UPDATE revision_files SET type = 'text/plain'");
  refuses("DELETE FROM revision_files");
  db.run("INSERT INTO revision_tools (revision, registry) VALUES (1, '[]')");
  refuses("UPDATE revision_tools SET registry = '[{}]'");
});

test("the head moves, but the artifact's ID and its create do not", () => {
  db.run(
    "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (2, 'Week', 'act_a', '{}', ?, ?)",
    [digest, at],
  );
  db.run("UPDATE artifact SET head = 2 WHERE head = 1");
  refuses("UPDATE artifact SET id = 'art_y'");
  refuses("UPDATE artifact SET create_digest = 'x'");
  refuses(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (2, 'art_y', 1, 'act_a', 'x', 'x')",
  );
});

test("a listed blob stays; an unlisted one may be cleaned up", () => {
  refuses("DELETE FROM blobs WHERE digest = ?", [digest]);
  const other = `sha256:${"0b".repeat(32)}`;
  db.run("INSERT INTO blobs (digest, size, created_at) VALUES (?, 1, ?)", [other, at]);
  db.run("INSERT INTO blob_chunks (digest, seq, bytes) VALUES (?, 0, x'00')", [other]);
  db.run("DELETE FROM blob_chunks WHERE digest = ?", [other]);
  db.run("DELETE FROM blobs WHERE digest = ?", [other]);
});

test("a pending migration position can be freed; an applied one never changes", () => {
  db.run("INSERT INTO migration_history VALUES (0, '0000_init', ?, 'pending', 'n1', ?)", [
    digest,
    at,
  ]);
  db.run("DELETE FROM migration_history WHERE position = 0");
  db.run("INSERT INTO migration_history VALUES (0, '0000_init', ?, 'pending', 'n2', ?)", [
    digest,
    at,
  ]);
  db.run("UPDATE migration_history SET state = 'applied' WHERE position = 0 AND attempt = 'n2'");
  refuses("UPDATE migration_history SET digest = 'x' WHERE position = 0");
  refuses("DELETE FROM migration_history WHERE position = 0");
  refuses("INSERT INTO migration_history VALUES (0, 'again', ?, 'pending', 'n3', ?)", [digest, at]);
});

test("grants take the four roles; the outbox and its removals are kept", () => {
  db.run(
    "INSERT INTO grants (actor, role, granted_by, granted_at) VALUES ('act_a', 'owner', 'act_a', ?)",
    [at],
  );
  db.run(
    "INSERT INTO grants (actor, role, granted_by, granted_at) VALUES ('act_b', 'owner', 'act_a', ?)",
    [at],
  );
  refuses(
    "INSERT INTO grants (actor, role, granted_by, granted_at) VALUES ('act_c', 'reader', 'act_a', ?)",
    [at],
  );
  db.run("INSERT INTO catalog_updates VALUES (1, 'act_b', 'owner', ?, 'act_a', ?)", [at, at]);
  db.run("INSERT INTO catalog_updates VALUES (2, 'act_b', NULL, ?, 'act_a', ?)", [at, at]);
  refuses("UPDATE catalog_updates SET role = 'viewer'");
  refuses("DELETE FROM catalog_updates");
});

test("a comment is a thread or a reply, and comments, resolutions and receipts are kept", () => {
  db.run(
    "INSERT INTO comments VALUES (1, 'cmt_a', 'act_a', NULL, 1, '{}', NULL, 'Pack lunch.', ?)",
    [at],
  );
  db.run(
    "INSERT INTO comments VALUES (2, 'cmt_b', 'act_b', NULL, 1, NULL, 'cmt_a', 'Agreed.', ?)",
    [at],
  );
  refuses("INSERT INTO comments VALUES (3, 'cmt_c', 'act_a', NULL, 1, '{}', 'cmt_a', 'Both.', ?)", [
    at,
  ]);
  refuses("INSERT INTO comments VALUES (3, 'cmt_c', 'act_a', NULL, 1, NULL, NULL, 'Neither.', ?)", [
    at,
  ]);
  refuses(
    "INSERT INTO comments VALUES (3, 'cmt_c', 'act_a', NULL, 9, '{}', NULL, 'No such revision.', ?)",
    [at],
  );
  db.run("INSERT INTO comment_resolutions VALUES (3, 'cmt_a', 1, 'act_b', NULL, ?)", [at]);
  db.run("INSERT INTO comment_receipts VALUES ('act_b', 'resolve-key-0000001', '{}', 'cmt_a')");
  refuses("UPDATE comments SET body = 'x'");
  refuses("DELETE FROM comment_resolutions");
  refuses("UPDATE comment_receipts SET request = 'x'");
});

test("log entries are not rewritten, but retention may delete them", () => {
  db.run("INSERT INTO logs (at, level, message) VALUES (?, 'info', 'started')", [at]);
  refuses("UPDATE logs SET message = 'x'");
  refuses("INSERT INTO logs (at, level, message) VALUES (?, 'trace', 'x')", [at]);
  db.run("DELETE FROM logs");
});
