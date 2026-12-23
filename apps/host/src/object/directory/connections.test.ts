import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import {
  admittedArtifactQuery,
  consentArtifactQuery,
  decideConsentStatement,
  insertConnection,
  liveConnectionQuery,
  membershipQuery,
  touchConnection,
} from "./connections";
import { agentExpiry } from "./migrations/0022-agent-expiry";
import { directory } from "./migrations/0001-directory";
import { connections } from "./migrations/0002-connections";
import { consentDecisions } from "./migrations/0003-consent-decisions";
import { publishCredentials } from "./migrations/0004-publish-credentials";
import { actorDisabled } from "./migrations/0005-actor-disabled";
import { bricoleSessions } from "./migrations/0006-bricole-sessions";
import { hostRoles } from "./migrations/0009-host-roles";

// Whether a delegated token still works is decided by these statements against the directory's
// connection rows, so they run on SQLite, the engine a Durable Object runs. The
// statements that revoke a connection are revocation.ts's, checked in revocation.test.ts.

let db: Database;
const past = "2026-11-23T09:00:00.000Z";
const con = "con_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const mcp = "https://pew.example.com/mcp";
const api = "https://pew.example.com/api";
const artifactMcp = "https://pew.example.com/a/art_aaaaaaaaaaaaaaaaaaaaaaaaaa/mcp";

beforeEach(() => {
  db = new Database(":memory:");
  db.run(directory);
  db.run(connections);
  db.run(consentDecisions);
  db.run(actorDisabled);
  db.run(hostRoles);
  db.run(agentExpiry);
  for (const [id, label] of [
    ["act_avery", "avery@example.com"],
    ["act_blake", "blake@example.com"],
  ] as const)
    db.run("INSERT INTO actors (id, label, host_role, created_at) VALUES (?, ?, 'member', ?)", [
      id,
      label,
      past,
    ]);
  db.query(insertConnection).run(
    con,
    "act_avery",
    "https://claude.ai/oauth/claude-code-client-metadata",
    "claude.ai",
    "Claude Code",
    "localhost",
    "bricole:read bricole:write",
    mcp,
    past,
    null,
  );
});

const live = (id: string, actor: string, resource: string) =>
  db.query(liveConnectionQuery).all(id, actor, resource, past);

test("a connection works for its own person at its own resource only", () => {
  expect(live(con, "act_avery", mcp)).toEqual([
    {
      id: "act_avery",
      label: "avery@example.com",
      host_role: "member",
      scopes: "bricole:read bricole:write",
      expires_at: null,
    },
  ]);
  expect(live(con, "act_blake", mcp)).toEqual([]);
  expect(live(con, "act_avery", artifactMcp)).toEqual([]);
});

test("a connection approved for /api is live at /api only", () => {
  const signedIn = "con_bbbbbbbbbbbbbbbbbbbbbbbbbb";
  db.query(insertConnection).run(
    signedIn,
    "act_avery",
    "cli0client0id0x",
    null,
    "Bricole CLI",
    "127.0.0.1",
    "bricole:read bricole:write bricole:share",
    api,
    past,
    null,
  );
  expect(live(signedIn, "act_avery", api)).toHaveLength(1);
  expect(live(signedIn, "act_avery", mcp)).toEqual([]);
  expect(live(signedIn, "act_avery", artifactMcp)).toEqual([]);
  // And the /mcp connection is not live at /api.
  expect(live(con, "act_avery", api)).toEqual([]);
});

test("a revoked connection stops, and stays revoked and kept", () => {
  db.run("UPDATE connections SET revoked_at = ?, revoked_by = 'act_avery' WHERE id = ?", [
    past,
    con,
  ]);
  expect(live(con, "act_avery", mcp)).toEqual([]);
  expect(() => db.run("UPDATE connections SET revoked_at = NULL WHERE id = ?", [con])).toThrow(
    "a revoked connection stays revoked",
  );
  expect(() => db.run("DELETE FROM connections WHERE id = ?", [con])).toThrow(
    "connections are revoked, never deleted",
  );
});

test("last-used is written at most once an hour", () => {
  const lastUsed = () =>
    (
      db.query("SELECT last_used_at FROM connections WHERE id = ?").get(con) as {
        last_used_at: string | null;
      }
    ).last_used_at;
  db.query(touchConnection).run("2026-11-23T10:00:00.000Z", con, "2026-11-23T09:00:00.000Z");
  expect(lastUsed()).toBe("2026-11-23T10:00:00.000Z");
  db.query(touchConnection).run("2026-11-23T10:30:00.000Z", con, "2026-11-23T09:30:00.000Z");
  expect(lastUsed()).toBe("2026-11-23T10:00:00.000Z");
  db.query(touchConnection).run("2026-11-23T11:00:00.000Z", con, "2026-11-23T10:00:00.000Z");
  expect(lastUsed()).toBe("2026-11-23T11:00:00.000Z");
});

test("a consent page names a listed artifact by title and owners, and only to someone it is shared with", () => {
  const art = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa";
  const named = (viewer: string) => db.query(consentArtifactQuery).all(viewer, art);
  expect(named("act_avery")).toEqual([]);
  db.run("INSERT INTO artifacts (id, title, revision) VALUES (?, 'Rollout plan', 1)", [art]);
  db.run(
    "INSERT INTO actors (id, label, host_role, created_at) VALUES ('act_casey', 'casey@example.com', 'member', ?)",
    [past],
  );
  db.run(
    "INSERT INTO memberships (actor, artifact, role, since, seq) VALUES ('act_avery', ?, 'owner', ?, 1), ('act_blake', ?, 'viewer', ?, 2), ('act_casey', ?, NULL, ?, 3)",
    [art, past, art, past, art, past],
  );
  const listed = [{ title: "Rollout plan", owners: '["avery@example.com"]' }];
  expect(named("act_avery")).toEqual(listed);
  expect(named("act_blake")).toEqual(listed);
  // A removed member's tombstone and someone never granted see nothing.
  expect(named("act_casey")).toEqual([]);
  expect(named("act_nobody")).toEqual([]);
  // Someone the artifact's workspace access let in has no row here, and sees the same page.
  expect(db.query(admittedArtifactQuery).all(art)).toEqual(listed);
});

const decide = (digest: string) => db.query(decideConsentStatement).all(digest, past);

test("a consent handle takes one decision: the second answer finds it taken", () => {
  expect(decide("h1")).toEqual([{ digest: "h1" }]);
  expect(decide("h1")).toEqual([]);
  expect(decide("h2")).toEqual([{ digest: "h2" }]);
});

test("an artifact connection is recorded only while its person holds a role there", () => {
  const art = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa";
  const held = (actor: string) => db.query(membershipQuery).all(art, actor);
  expect(held("act_avery")).toEqual([]);
  db.run("INSERT INTO artifacts (id, title, revision) VALUES (?, 'Rollout plan', 1)", [art]);
  db.run(
    "INSERT INTO memberships (actor, artifact, role, since, seq) VALUES ('act_avery', ?, 'owner', ?, 1), ('act_blake', ?, 'viewer', ?, 2)",
    [art, past, art, past],
  );
  expect(held("act_avery")).toEqual([{ held: 1 }]);
  expect(held("act_blake")).toEqual([{ held: 1 }]);
  // The owner removes Blake: the tombstone keeps the row, and the check refuses it.
  db.run("UPDATE memberships SET role = NULL, seq = 3 WHERE actor = 'act_blake' AND artifact = ?", [
    art,
  ]);
  expect(held("act_blake")).toEqual([]);
});

test("the rename ends sessions and old grants while keeping the operator's connection history", () => {
  db.run(publishCredentials);
  db.run("UPDATE connections SET scopes = 'patente:read patente:write'");
  db.run("INSERT INTO sessions VALUES ('session', 'act_avery', ?, ?)", [past, past]);
  db.run(
    "INSERT INTO publish_credentials VALUES ('mint', 'act_avery', 'art_example', ?, 'patente:write', ?)",
    [con, past],
  );
  db.run(bricoleSessions);
  expect(db.query("SELECT digest FROM sessions").all()).toEqual([]);
  expect(db.query("SELECT digest FROM publish_credentials").all()).toEqual([]);
  expect(live(con, "act_avery", mcp)).toEqual([]);
  expect(db.query("SELECT scopes, revoked_at FROM connections").get()).toEqual({
    scopes: "bricole:read bricole:write",
    revoked_at: expect.any(String),
  });
});
