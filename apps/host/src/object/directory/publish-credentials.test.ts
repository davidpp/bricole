import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { insertConnection } from "./connections";
import { agentExpiry } from "./migrations/0022-agent-expiry";
import { directory } from "./migrations/0001-directory";
import { connections } from "./migrations/0002-connections";
import { consentDecisions } from "./migrations/0003-consent-decisions";
import { publishCredentials } from "./migrations/0004-publish-credentials";
import { actorDisabled } from "./migrations/0005-actor-disabled";
import { bricoleSessions } from "./migrations/0006-bricole-sessions";
import { publishCredentialSources } from "./migrations/0007-publish-credential-sources";
import { hostRoles } from "./migrations/0009-host-roles";
import {
  deleteExpiredPublishCredentials,
  insertPublishCredential,
  livePublishCredentialQuery,
} from "./publish-credentials";

// Whether a minted publish credential still works is decided in these statements, so
// they run on SQLite, the engine a Durable Object runs. The role and the scopes are decided again by
// the artifact's gate on each use (domain/gate.test.ts); the mint and the push run on the local Worker.

let db: Database;
const past = "2026-11-24T09:00:00.000Z";
const now = "2026-11-24T10:00:00.000Z";
const soon = "2026-11-24T10:05:00.000Z";
const expiry = "2026-11-24T10:15:00.000Z";
const tomorrow = "2026-11-25T10:00:00.000Z";
const con = "con_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const art = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const other = "art_bbbbbbbbbbbbbbbbbbbbbbbbbb";
const tok = (letter: string) => `tok_${letter.repeat(26)}`;

/**
 * Every migration before 0007, with a person, a connection, two tokens and two sessions, then
 * 0009, which only the actors table it rewrites reads.
 */
function populated(): void {
  db = new Database(":memory:");
  for (const migration of [
    directory,
    connections,
    consentDecisions,
    publishCredentials,
    actorDisabled,
    bricoleSessions,
  ])
    db.run(migration);
  for (const id of ["act_avery", "act_blake"])
    db.run("INSERT INTO actors (id, label, can_create, created_at) VALUES (?, ?, 0, ?)", [
      id,
      `${id}@example.com`,
      past,
    ]);
  db.run(hostRoles);
  db.run(agentExpiry);
  db.query(insertConnection).run(
    con,
    "act_avery",
    "https://claude.ai/oauth/claude-code-client-metadata",
    "claude.ai",
    "Claude Code",
    "localhost",
    "bricole:read bricole:write",
    "https://pew.example.com/mcp",
    past,
    null,
  );
  for (const letter of ["a", "b"]) {
    db.run("INSERT INTO agent_tokens (id, digest, actor, issued_at) VALUES (?, ?, ?, ?)", [
      tok(letter),
      `token-${letter}`,
      "act_avery",
      past,
    ]);
    db.run("INSERT INTO sessions (digest, actor, created_at, expires_at) VALUES (?, ?, ?, ?)", [
      `session-${letter}`,
      "act_avery",
      past,
      tomorrow,
    ]);
  }
}

beforeEach(() => {
  populated();
  db.run(publishCredentialSources);
});

type Source = { connection?: string; token?: string; session?: string };
const mint = (digest: string, source: Source, actor = "act_avery", expires = expiry) =>
  db
    .query(insertPublishCredential)
    .run(
      digest,
      actor,
      art,
      source.connection ?? null,
      source.token ?? null,
      source.session ?? null,
      "bricole:write",
      expires,
    );

const live = (digest: string, artifact = art, at = now) =>
  db.query(livePublishCredentialQuery).all(digest, artifact, at);

const avery = (
  connection: string | null,
  connectionScopes: string | null,
  sourceToken: string | null = null,
) => ({
  id: "act_avery",
  label: "act_avery@example.com",
  host_role: "member",
  scopes: "bricole:write",
  connection,
  connection_scopes: connectionScopes,
  source_token: sourceToken,
});

test("0007 keeps a connected row from before it and drops one whose minting token or session is unknown", () => {
  populated();
  db.run(
    "INSERT INTO publish_credentials (digest, actor, artifact, connection, scopes, expires_at) VALUES ('connected', 'act_avery', ?, ?, 'bricole:write', ?), ('bare', 'act_avery', ?, NULL, 'bricole:write', ?)",
    [art, con, expiry, art, expiry],
  );
  db.run(publishCredentialSources);
  expect(db.query("SELECT * FROM publish_credentials").all()).toEqual([
    {
      digest: "connected",
      actor: "act_avery",
      artifact: art,
      connection: con,
      scopes: "bricole:write",
      expires_at: expiry,
      source_token: null,
      source_session: null,
    },
  ]);
  expect(live("connected")).toEqual([avery(con, "bricole:read bricole:write")]);
  expect(live("bare")).toEqual([]);
});

test("a credential works on its own artifact until it expires, with its connection's scopes now", () => {
  mint("d1", { connection: con });
  expect(live("d1")).toEqual([avery(con, "bricole:read bricole:write")]);
  expect(live("d1", other)).toEqual([]);
  expect(live("d1", art, expiry)).toEqual([]);
  expect(live("unknown")).toEqual([]);
});

test("a credential stops when its connection is revoked, or names another person's", () => {
  mint("d1", { connection: con });
  db.run("UPDATE connections SET revoked_at = ?, revoked_by = 'act_avery' WHERE id = ?", [
    now,
    con,
  ]);
  expect(live("d1")).toEqual([]);
  mint("d2", { connection: con }, "act_blake");
  expect(live("d2")).toEqual([]);
});

test("a credential a pat_ token minted stops when that token is revoked; one from another token goes on", () => {
  mint("d1", { token: tok("a") });
  mint("d2", { token: tok("b") });
  expect(live("d1")).toEqual([avery(null, null, tok("a"))]);
  db.run("UPDATE agent_tokens SET revoked_at = ? WHERE id = ?", [now, tok("a")]);
  expect(live("d1")).toEqual([]);
  expect(live("d2")).toEqual([avery(null, null, tok("b"))]);
  // Another person's token is no source for Blake's credential.
  mint("d3", { token: tok("b") }, "act_blake");
  expect(live("d3")).toEqual([]);
});

test("a credential a session minted stops when that session ends or expires; one from another session goes on", () => {
  mint("d1", { session: "session-a" });
  mint("d2", { session: "session-b" });
  expect(live("d1")).toEqual([avery(null, null)]);
  db.run("DELETE FROM sessions WHERE digest = 'session-a'");
  expect(live("d1")).toEqual([]);
  expect(live("d2")).toEqual([avery(null, null)]);
  // At the session's expiry the credential is refused, even before its own.
  db.run("UPDATE sessions SET expires_at = ? WHERE digest = 'session-b'", [soon]);
  expect(live("d2", art, "2026-11-24T10:04:59.999Z")).toEqual([avery(null, null)]);
  expect(live("d2", art, soon)).toEqual([]);
  mint("d3", { session: "session-b" }, "act_blake");
  expect(live("d3")).toEqual([]);
});

test("a row naming no source, or more than one, works nowhere", () => {
  mint("none", {});
  mint("two", { token: tok("a"), session: "session-a" });
  mint("three", { connection: con, token: tok("a") });
  expect(live("none")).toEqual([]);
  expect(live("two")).toEqual([]);
  expect(live("three")).toEqual([]);
});

test("each mint prunes the expired credentials and keeps the live ones", () => {
  mint("d1", { token: tok("a") });
  mint("d0", { token: tok("a") }, "act_avery", now);
  db.query(deleteExpiredPublishCredentials).run(now);
  expect(db.query("SELECT digest FROM publish_credentials").all()).toEqual([{ digest: "d1" }]);
});
