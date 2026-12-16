import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { grantCreateStatement, setHostRoleStatement } from "./actor-write";
import { directory } from "./migrations/0001-directory";
import { connections } from "./migrations/0002-connections";
import { consentDecisions } from "./migrations/0003-consent-decisions";
import { publishCredentials } from "./migrations/0004-publish-credentials";
import { actorDisabled } from "./migrations/0005-actor-disabled";
import { bricoleSessions } from "./migrations/0006-bricole-sessions";
import { publishCredentialSources } from "./migrations/0007-publish-credential-sources";
import { deletedArtifacts } from "./migrations/0008-deleted-artifacts";
import { hostRoles } from "./migrations/0009-host-roles";

// Host roles run on SQLite, the engine a Durable Object runs. That /auth/access calls
// the sign-in grant for a listed email needs a real Access sign-in on a deployed host.

const created = "2026-11-23T10:00:00.000Z";
const before0009 = [
  directory,
  connections,
  consentDecisions,
  publishCredentials,
  actorDisabled,
  bricoleSessions,
  publishCredentialSources,
  deletedArtifacts,
];

test("0009 turns every actor that could create into a creator and every other into a member", () => {
  const db = new Database(":memory:");
  for (const migration of before0009) db.run(migration);
  db.run(
    "INSERT INTO actors (id, label, can_create, created_at, disabled_at) VALUES ('act_ada', 'Ada', 1, ?, NULL), ('act_blake', 'Blake', 0, ?, NULL), ('act_casey', 'Casey', 1, ?, ?)",
    [created, created, created, created],
  );
  db.run("INSERT INTO agent_tokens (id, digest, actor, issued_at) VALUES (?, 'd1', 'act_ada', ?)", [
    `tok_${"a".repeat(26)}`,
    created,
  ]);
  db.run(hostRoles);
  expect(db.query("SELECT * FROM actors ORDER BY id").all()).toEqual([
    { id: "act_ada", label: "Ada", created_at: created, disabled_at: null, host_role: "creator" },
    {
      id: "act_blake",
      label: "Blake",
      created_at: created,
      disabled_at: null,
      host_role: "member",
    },
    // A disabled creator stays disabled, and a creator.
    {
      id: "act_casey",
      label: "Casey",
      created_at: created,
      disabled_at: created,
      host_role: "creator",
    },
  ]);
  // The rows that name actors, and the triggers that keep them, are untouched.
  expect(db.query("SELECT actor FROM agent_tokens").all()).toEqual([{ actor: "act_ada" }]);
  expect(() => db.run("DELETE FROM actors WHERE id = 'act_blake'")).toThrow("never deleted");
  expect(() => db.run("UPDATE actors SET host_role = 'owner' WHERE id = 'act_blake'")).toThrow(
    "CHECK",
  );
});

test("a sign-in grant lifts a member to creator, again leaves it, and never lowers an admin", () => {
  const db = new Database(":memory:");
  for (const migration of [...before0009, hostRoles]) db.run(migration);
  for (const [id, role] of [
    ["act_ada", "member"],
    ["act_blake", "member"],
    ["act_casey", "admin"],
  ] as const)
    db.run("INSERT INTO actors (id, label, host_role, created_at) VALUES (?, ?, ?, ?)", [
      id,
      id,
      role,
      created,
    ]);
  const roles = () => db.query("SELECT id, host_role FROM actors ORDER BY id").all();

  db.run(grantCreateStatement, ["act_ada"]);
  db.run(grantCreateStatement, ["act_ada"]);
  db.run(grantCreateStatement, ["act_casey"]);

  expect(roles()).toEqual([
    { id: "act_ada", host_role: "creator" },
    { id: "act_blake", host_role: "member" },
    { id: "act_casey", host_role: "admin" },
  ]);

  // An admin's choice replaces the role, down as well as up.
  db.run(setHostRoleStatement, ["member", "act_casey"]);
  expect(roles()).toContainEqual({ id: "act_casey", host_role: "member" });
});
