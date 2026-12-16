import { expect, test } from "bun:test";
import { Action, HostAction, Role, type Scope } from "@bricole/protocol";
import { effectiveActions, hostRoleActions, roleActions, type Credential } from "./actions";

const session: Credential = { kind: "session" };
const token: Credential = { kind: "service-token" };

test("each role holds everything the one before it does", () => {
  const order = Role.options;
  for (let i = 1; i < order.length; i++) {
    const below = roleActions[order[i - 1] ?? "viewer"];
    const above = roleActions[order[i] ?? "viewer"];
    for (const action of below) expect(above.has(action)).toBe(true);
  }
  expect([...roleActions.owner].toSorted()).toEqual([...Action.options].toSorted());
});

const holders = (action: Action) => Role.options.filter((role) => roleActions[role].has(action));

test("the role table, row by row", () => {
  expect(holders("artifact.read")).toEqual(["viewer", "contributor", "editor", "owner"]);
  expect(holders("data.read")).toEqual(["viewer", "contributor", "editor", "owner"]);
  expect(holders("people.list")).toEqual(["viewer", "contributor", "editor", "owner"]);
  // Viewer access to comments is provisional.
  expect(holders("comments.read")).toEqual(["contributor", "editor", "owner"]);
  expect(holders("comments.write")).toEqual(["contributor", "editor", "owner"]);
  expect(holders("comments.resolve")).toEqual(["contributor", "editor", "owner"]);
  expect(holders("data.write")).toEqual(["contributor", "editor", "owner"]);
  expect(holders("artifact.publish")).toEqual(["editor", "owner"]);
  expect(holders("data.writeAll")).toEqual(["owner"]);
  expect(holders("grants.manage")).toEqual(["owner"]);
});

test("no grant holds nothing, whatever the credential", () => {
  expect(effectiveActions(undefined, session).size).toBe(0);
  expect(effectiveActions(undefined, token).size).toBe(0);
});

test("a session and a service token hold exactly their role's actions", () => {
  expect(effectiveActions("contributor", session)).toEqual(roleActions.contributor);
  expect(effectiveActions("editor", token)).toEqual(roleActions.editor);
});

const delegated = (tokenScopes: readonly Scope[], connectionScopes = tokenScopes): Credential => ({
  kind: "delegated",
  tokenScopes,
  connectionScopes,
});

test("a delegated caller holds its person's actions that both its token and connection scopes cover", () => {
  expect([...effectiveActions("owner", delegated(["bricole:read"]))]).toEqual([
    "artifact.read",
    "data.read",
    "people.list",
    "comments.read",
  ]);
  expect(
    effectiveActions("owner", delegated(["bricole:read", "bricole:write", "bricole:share"])),
  ).toEqual(roleActions.owner);
  expect([
    ...effectiveActions("owner", delegated(["bricole:read", "bricole:share"], ["bricole:share"])),
  ]).toEqual(["grants.manage"]);
  expect([...effectiveActions("viewer", delegated(["bricole:write"]))]).toEqual(["artifact.base"]);
});

test("each host role holds every host action of the one before it, and admin holds them all", () => {
  expect([...hostRoleActions.member]).toEqual([]);
  expect([...hostRoleActions.creator]).toEqual(["artifacts.create"]);
  for (const action of hostRoleActions.creator)
    expect(hostRoleActions.admin.has(action)).toBe(true);
  expect([...hostRoleActions.admin].toSorted()).toEqual([...HostAction.options].toSorted());
});

test("a link visit holds only artifact.read and data.read, whatever the role", () => {
  const link: Credential = { kind: "link" };
  expect([...effectiveActions("viewer", link)].toSorted()).toEqual(["artifact.read", "data.read"]);
  expect([...effectiveActions("owner", link)].toSorted()).toEqual(["artifact.read", "data.read"]);
  expect(effectiveActions(undefined, link).size).toBe(0);
});
