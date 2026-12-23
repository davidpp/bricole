import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { ActorId, type Role } from "@bricole/protocol";
import { roleActions } from "../domain/actions";
import { decideArtifact } from "../domain/gate";
import type { ObjectContext } from "./context";
import { actorRole, listGrants, roleOf } from "./operations/stored";
import { getWorkspaceAccess, setWorkspaceAccess } from "./operations/workspace-access";
import type { ActorCaller, VisitCaller } from "./rpc";
import { migrations } from "./storage/migrate";

// What everyone in the workspace may do on an artifact without a grant, on SQLite with the
// artifact's own migrations. The routes are checked on the local Worker.

const at = "2026-12-01T12:00:00.000Z";
const digest = `sha256:${"0a".repeat(32)}`;
const actor = (letter: string) => ActorId.parse(`act_${letter.repeat(26)}`);
const owner = actor("a");
const editor = actor("b");
const viewer = actor("c");
const colleague = actor("d");

let db: Database;
let context: ObjectContext;

beforeEach(() => {
  db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = ON");
  for (const migration of migrations) db.run(migration);
  db.run(
    "INSERT INTO revisions (revision, title, author, manifest, manifest_digest, created_at) VALUES (1, 'Garden plan', ?, '{}', ?, ?)",
    [owner, digest, at],
  );
  db.run(
    "INSERT INTO artifact (singleton, id, head, created_by, create_digest, created_at) VALUES (1, ?, 1, ?, ?, ?)",
    [`art_${"x".repeat(26)}`, owner, digest, at],
  );
  const grants: [ActorId, Role][] = [
    [owner, "owner"],
    [editor, "editor"],
    [viewer, "viewer"],
  ];
  for (const [who, role] of grants)
    db.run("INSERT INTO grants (actor, role, granted_by, granted_at) VALUES (?, ?, ?, ?)", [
      who,
      role,
      owner,
      at,
    ]);
  const sql = {
    exec(query: string, ...bindings: (string | number | null)[]) {
      const rows = db.query(query).all(...bindings);
      let next = 0;
      return {
        toArray: () => rows,
        one: () => rows[0],
        next: () =>
          next < rows.length
            ? { done: false, value: rows[next++] }
            : { done: true, value: undefined },
      };
    },
  };
  context = {
    storage: { sql, transactionSync: <T>(run: () => T): T => db.transaction(run)() },
    state: { getWebSockets: () => [] },
  } as unknown as ObjectContext;
});

const as = (who: ActorId): ActorCaller => ({
  actor: who,
  credential: { kind: "session" },
  attested: { kind: "session" },
});
const role = (who: ActorId) => actorRole(context.storage.sql, who);
const set = (value: "viewer" | "contributor" | null, by = owner) =>
  setWorkspaceAccess(context, as(by), { role: value });
const facts = () =>
  db.query<{ type: string; refs: string }, []>("SELECT type, refs FROM events ORDER BY seq").all();

test("nobody without a grant gets in until an owner allows the workspace, and not after", () => {
  expect(getWorkspaceAccess(context.storage.sql, as(owner))).toEqual({
    ok: true,
    value: { role: null },
  });
  expect(role(colleague)).toBeUndefined();
  expect(set("viewer")).toEqual({ ok: true, value: { role: "viewer" } });
  expect(role(colleague)).toBe("viewer");
  expect(set("contributor").ok).toBe(true);
  expect(role(colleague)).toBe("contributor");
  expect(set(null).ok).toBe(true);
  expect(role(colleague)).toBeUndefined();
  expect(role(viewer)).toBe("viewer");
});

test("a person's own grant counts where it gives more, and the workspace's where it does", () => {
  set("contributor");
  expect([owner, editor, viewer].map(role)).toEqual(["owner", "editor", "contributor"]);
  set("viewer");
  expect([owner, editor, viewer].map(role)).toEqual(["owner", "editor", "viewer"]);
});

test("the workspace never publishes or shares, in the schema as in the operation", () => {
  set("contributor");
  for (const action of ["artifact.publish", "grants.manage", "data.writeAll"] as const) {
    expect(roleActions.contributor.has(action)).toBe(false);
    const caller = as(colleague);
    expect(
      decideArtifact(action, roleOf(context.storage.sql, caller), caller.credential, []).ok,
    ).toBe(false);
  }
  for (const refused of ["editor", "owner", ""])
    expect(() => db.run("UPDATE artifact SET workspace_role = ?", [refused])).toThrow();
});

test("only an owner reads or changes it, and someone without access learns nothing", () => {
  expect(set("viewer", colleague)).toEqual({ ok: false, error: { error: "not-found" } });
  for (const who of [editor, viewer]) {
    expect(set("viewer", who)).toMatchObject({ ok: false, error: { error: "forbidden" } });
    expect(getWorkspaceAccess(context.storage.sql, as(who)).ok).toBe(false);
  }
  expect(role(colleague)).toBeUndefined();
  const delegated: ActorCaller = {
    ...as(owner),
    credential: {
      kind: "delegated",
      tokenScopes: ["bricole:read", "bricole:write"],
      connectionScopes: ["bricole:read", "bricole:write", "bricole:share"],
    },
  };
  expect(setWorkspaceAccess(context, delegated, { role: "viewer" })).toMatchObject({
    ok: false,
    error: { error: "insufficient_scope" },
  });
});

test("it adds no member and no listing row, and records only real changes", () => {
  set("viewer");
  set("viewer");
  set("contributor");
  set(null);
  set(null);
  expect(facts()).toEqual([
    { type: "workspace-access.set", refs: '{"role":"viewer"}' },
    { type: "workspace-access.set", refs: '{"role":"contributor"}' },
    { type: "workspace-access.removed", refs: "{}" },
  ]);
  set("viewer");
  expect(listGrants(context.storage.sql).map((grant) => grant.actor)).not.toContain(colleague);
  expect(db.query("SELECT 1 FROM catalog_updates").all()).toEqual([]);
});

test("a share-link visitor gains nothing from it, and a deleted artifact opens to nobody", () => {
  set("contributor");
  const visitor: VisitCaller = {
    visit: { cookie: "host", digest: "0".repeat(64) },
    credential: { kind: "link" },
  };
  expect(roleOf(context.storage.sql, visitor)).toBeUndefined();
  expect(role(colleague)).toBe("contributor");
  db.run("INSERT INTO artifact_deletion (singleton, deleted_by, deleted_at) VALUES (1, ?, ?)", [
    owner,
    at,
  ]);
  expect([colleague, viewer, owner].map(role)).toEqual([undefined, undefined, undefined]);
});
