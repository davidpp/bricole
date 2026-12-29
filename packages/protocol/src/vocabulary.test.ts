import { parsePropertyFilter } from "./properties";
import { ListArtifactsQuery } from "./listing";
import { expect, test } from "bun:test";
import { ErrorCode } from "./errors";
import { Binding, Manifest } from "./manifest";
import { HostRole } from "./actors";
import { Fact } from "./facts";
import { HostAction, operations } from "./operations";
import { Action, Role, scopeFor } from "./primitives";

// The original vocabulary is the bundle, the agent surfaces and publish credentials. The
// rest came with the public website and its authoring tools, host roles, actions and provisioning,
// the event log (listEvents), properties, and the manifest's listing request with its listing.grant
// host action and host-wide listing grant operations. The core supplies primitives only, so a new
// operation, tool, error code, action, role, binding or manifest field fails here until an
// accepted ADR says why any app needs it, and this list changes with it. No list names an app's
// noun.

test("platform operation names are stable", () => {
  expect(operations.map((definition) => definition.name)).toEqual([
    "describe",
    "listArtifacts",
    "listProperties",
    "defineProperty",
    "setProperty",
    "createArtifact",
    "discover",
    "read",
    "readRevision",
    "uploadBlob",
    "uploadBlobPart",
    "readBlob",
    "readPreview",
    "publish",
    "mintPublishCredential",
    "listPeople",
    "grant",
    "removeGrant",
    "getWebsite",
    "setWebsite",
    "setRelease",
    "listReleases",
    "getWorkspaceAccess",
    "setWorkspaceAccess",
    "getShareLink",
    "setShareLink",
    "resetShareLink",
    "setLinkPassword",
    "comment",
    "listComments",
    "resolveComment",
    "listEvents",
    "publishEvent",
    "listPresence",
    "inspectStorage",
    "readRows",
    "readLogs",
    "callTool",
    "listActors",
    "createActor",
    "setHostRole",
    "disableActor",
    "enableActor",
    "issueToken",
    "listTokens",
    "revokeToken",
    "listConnections",
    "revokeConnection",
    "revokeConnections",
    "backfillListing",
    "listArtifactObjects",
    "readCloudflareUsage",
    "listListingGrants",
    "setListingGrant",
    "removeListingGrant",
    "getAdmission",
    "setAdmissionMode",
    "admitEmail",
    "removeAdmission",
  ]);
});

test("authoring tool names are stable", () => {
  expect(operations.map((definition) => definition.tool)).toEqual([
    null,
    "list_artifacts",
    "list_properties",
    "define_property",
    "set_artifact_property",
    "create_artifact",
    "inspect_artifact",
    "read_artifact",
    "read_revision",
    "upload_file",
    null,
    "read_file",
    "read_preview",
    "publish_revision",
    "mint_publish_credential",
    "list_artifact_members",
    "grant_access",
    "revoke_access",
    "get_public_website",
    "set_public_website",
    "set_release",
    "list_releases",
    "get_workspace_access",
    "set_workspace_access",
    "get_share_link",
    "set_share_link",
    "reset_share_link",
    "set_link_password",
    "add_comment",
    "list_comments",
    "resolve_comment",
    "list_events",
    "publish_event",
    "list_presence",
    "inspect_storage",
    "read_rows",
    "read_logs",
    "call_artifact_tool",
    "list_actors",
    "create_actor",
    "set_host_role",
    "disable_actor",
    "enable_actor",
    "issue_token",
    "list_tokens",
    "revoke_token",
    "list_connections",
    "revoke_connection",
    "revoke_connections",
    "backfill_listing",
    "list_artifact_objects",
    "read_cloudflare_usage",
    "list_listing_grants",
    "set_listing_grant",
    "remove_listing_grant",
    "get_admission",
    "set_admission_mode",
    "admit_email",
    "remove_admission",
  ]);
});

test("the error codes are the agent surfaces', with csrf kept for browsers", () => {
  expect(ErrorCode.options).toEqual([
    "unauthenticated",
    "insufficient_scope",
    "not-found",
    "forbidden",
    "csrf",
    "invalid-request",
    "precondition-required",
    "stale-revision",
    "property-conflict",
    "missing-content",
    "migration-conflict",
    "migration-failed",
    "too-large",
    "tools-invalid",
    "live-off",
    "stale-resolution",
    "tool-error",
    "app-error",
    "unavailable",
  ]);
});

test("the actions and roles are the platform's fixed set", () => {
  expect(Action.options).toEqual([
    "artifact.read",
    "people.list",
    "comments.read",
    "comments.write",
    "comments.resolve",
    "properties.write",
    "data.read",
    "data.write",
    "data.writeAll",
    "artifact.publish",
    "grants.manage",
    "artifact.base",
  ]);
  expect(scopeFor("artifact.base")).toBe("bricole:write");
  expect(Role.options).toEqual(["viewer", "contributor", "editor", "owner"]);
});

test("the host actions and host roles are a fixed set", () => {
  expect(HostAction.options).toEqual([
    "artifacts.create",
    "actors.manage",
    "credentials.manage",
    "host.maintain",
    "properties.define",
    "listing.grant",
  ]);
  expect(HostRole.options).toEqual(["member", "creator", "admin"]);
});

test("the bindings and manifest fields are the bundle's, with the preview field", () => {
  expect(Binding.options).toEqual(["database", "files", "live"]);
  expect(Object.keys(Manifest.shape)).toEqual([
    "files",
    "entry",
    "fallback",
    "preview",
    "server",
    "bindings",
    "migrations",
    "mcp",
    "tools",
    "listing",
    "source",
    "skill",
    "base",
  ]);
});

test("the fact types only grow", () => {
  expect(Fact.options.map((option) => option.shape.type.value)).toEqual([
    "revision.published",
    "revision.rolled-back",
    "grant.set",
    "grant.removed",
    "comment.posted",
    "comment.resolved",
    "comment.reopened",
    "website.released",
    "website.offline",
    "property.set",
    "artifact.deleted",
    "tool.called",
    "tool.finished",
    "link.enabled",
    "link.reset",
    "link.disabled",
    "link.password.set",
    "link.password.cleared",
    "release.moved",
    "release.removed",
    "workspace-access.set",
    "workspace-access.removed",
    "base.moved",
    "base.blocked",
  ]);
});

test("property filters share the listing grammar and limit", () => {
  expect(parsePropertyFilter("tags")).toEqual({ key: "tags", match: "has" });
  expect(parsePropertyFilter("!tags")).toEqual({ key: "tags", match: "missing" });
  expect(parsePropertyFilter("tags=a=b")).toEqual({ key: "tags", match: "value", value: "a=b" });
  for (const bad of ["", "Bad", "!tags=x", "tags=", "tags= ", "tags=x\ny"]) {
    expect(parsePropertyFilter(bad)).toBeUndefined();
    expect(ListArtifactsQuery.safeParse({ relation: "owned", property: [bad] }).success).toBe(
      false,
    );
  }
  expect(
    ListArtifactsQuery.safeParse({ relation: "owned", property: Array(20).fill("tags") }).success,
  ).toBe(true);
  expect(
    ListArtifactsQuery.safeParse({ relation: "owned", property: Array(21).fill("tags") }).success,
  ).toBe(false);
});
