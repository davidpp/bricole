import { expect, test } from "bun:test";
import type { Scope } from "@bricole/protocol";
import type { Credential } from "./actions";
import {
  decideArtifact,
  decideHost,
  decideRows,
  keepsRow,
  publishCredentialOf,
  publishCredentialOperations,
} from "./gate";

const token: Credential = { kind: "service-token" };
const delegated = (scopes: readonly Scope[]): Credential => ({
  kind: "delegated",
  tokenScopes: scopes,
  connectionScopes: scopes,
});

test("no grant is not-found, before anything else", () => {
  expect(decideArtifact("artifact.read", undefined, token, [])).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
});

test("the role comes before the scope: a role without the action is forbidden, whatever the token carries", () => {
  expect(
    decideArtifact("artifact.publish", "contributor", delegated(["bricole:write"]), []),
  ).toEqual({
    ok: false,
    error: { error: "forbidden", role: "contributor" },
  });
});

test("a role that allows it but scopes that do not is insufficient_scope, naming the scope", () => {
  expect(decideArtifact("artifact.publish", "editor", delegated(["bricole:read"]), [])).toEqual({
    ok: false,
    error: { error: "insufficient_scope", scopes: ["bricole:write"] },
  });
});

test("an operation that requires live answers live-off where the head does not declare it", () => {
  expect(decideArtifact("data.write", "contributor", token, ["database"], "live")).toEqual({
    ok: false,
    error: { error: "live-off" },
  });
  const allowed = decideArtifact("data.write", "contributor", token, ["live"], "live");
  expect(allowed.ok && allowed.value.has("data.write")).toBe(true);
});

test("a rows gate keeps a row only where the caller holds the action", () => {
  expect(keepsRow("artifact.read", "viewer", token)).toBe(true);
  expect(keepsRow("artifact.read", undefined, token)).toBe(false);
  expect(keepsRow("artifact.read", "viewer", delegated(["bricole:write"]))).toBe(false);
});

const actor = (role: "member" | "creator" | "admin", credential: Credential = token) =>
  ({ kind: "actor", role, credential }) as const;

test("a host gate decides the host role before the scope, and the operator holds every action", () => {
  expect(decideHost("artifacts.create", actor("member"))).toEqual({
    ok: false,
    error: { error: "forbidden", role: "member" },
  });
  expect(decideHost("artifacts.create", actor("creator"))).toEqual({ ok: true, value: undefined });
  expect(decideHost("artifacts.create", actor("creator", delegated(["bricole:write"])))).toEqual({
    ok: true,
    value: undefined,
  });
  expect(decideHost("artifacts.create", actor("admin", delegated(["bricole:read"])))).toEqual({
    ok: false,
    error: { error: "insufficient_scope", scopes: ["bricole:write"] },
  });
  expect(decideHost("actors.manage", actor("creator"))).toEqual({
    ok: false,
    error: { error: "forbidden", role: "creator" },
  });
  expect(decideHost("actors.manage", actor("admin"))).toEqual({ ok: true, value: undefined });
  expect(decideHost("actors.manage", actor("admin", { kind: "session" })).ok).toBe(true);
  // No delegated scope reaches an admin action yet, whatever the token carries.
  const everything = delegated(["bricole:read", "bricole:write", "bricole:share"]);
  expect(decideHost("credentials.manage", actor("admin", everything))).toEqual({
    ok: false,
    error: { error: "insufficient_scope", scopes: [] },
  });
  // A member's delegated token is refused for its role first, as an artifact gate would.
  expect(decideHost("credentials.manage", actor("member", everything)).ok).toBe(false);
  expect(decideHost("host.maintain", { kind: "operator" })).toEqual({ ok: true, value: undefined });
});

test("a rows gate refuses a delegated token without the action's scope before any row is read", () => {
  expect(decideRows("artifact.read", delegated(["bricole:write"]))).toEqual({
    ok: false,
    error: { error: "insufficient_scope", scopes: ["bricole:read"] },
  });
  expect(decideRows("artifact.read", delegated(["bricole:read"]))).toEqual({
    ok: true,
    value: undefined,
  });
  expect(decideRows("artifact.read", token)).toEqual({ ok: true, value: undefined });
});

// A minted publish credential: the route decides whether it fits, then each use is
// the gate's decision again, from the role and the connection's scopes as they stand now.
test("a publish credential fits upload and publish only", () => {
  expect([...publishCredentialOperations].toSorted()).toEqual([
    "publish",
    "uploadBlob",
    "uploadBlobPart",
  ]);
  for (const name of [
    "read",
    "readRevision",
    "readBlob",
    "mintPublishCredential",
    "grant",
  ] as const)
    expect(publishCredentialOperations.has(name)).toBe(false);
});

test("a publish credential is refused once its person's role is lost or lowered", () => {
  const minted = publishCredentialOf(["bricole:read", "bricole:write"], ["bricole:write"]);
  expect(decideArtifact("artifact.publish", "editor", minted, []).ok).toBe(true);
  expect(decideArtifact("artifact.publish", undefined, minted, [])).toEqual({
    ok: false,
    error: { error: "not-found" },
  });
  expect(decideArtifact("artifact.publish", "viewer", minted, [])).toEqual({
    ok: false,
    error: { error: "forbidden", role: "viewer" },
  });
});

test("a publish credential is narrowed by its connection's scopes now, or by its own without one", () => {
  expect(
    decideArtifact(
      "artifact.publish",
      "owner",
      publishCredentialOf(["bricole:write"], ["bricole:read"]),
      [],
    ),
  ).toEqual({ ok: false, error: { error: "insufficient_scope", scopes: ["bricole:write"] } });
  expect(
    decideArtifact(
      "artifact.publish",
      "owner",
      publishCredentialOf(["bricole:write"], undefined),
      [],
    ).ok,
  ).toBe(true);
  expect(
    decideArtifact(
      "artifact.publish",
      "owner",
      publishCredentialOf(["bricole:read"], undefined),
      [],
    ),
  ).toEqual({ ok: false, error: { error: "insufficient_scope", scopes: ["bricole:write"] } });
});
