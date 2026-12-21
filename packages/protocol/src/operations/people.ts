import { z } from "zod";
import { Grant, GrantRequest, PeopleList } from "../grants";
import { ActorId, ArtifactId } from "../ids";
import { define } from "./definition";

// The access operations: who has access, and changing it.

const artifact = z.object({ artifact: ArtifactId });
const refusals = [
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "invalid-request",
  "unavailable",
] as const;

export const listPeople = define({
  name: "listPeople",
  tool: "list_artifact_members",
  legacyTool: "list_people",
  gate: { kind: "artifact", action: "people.list" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/artifacts/{artifact}/people" },
  input: { path: artifact },
  responses: [
    { when: "everyone with a grant", status: 200, body: { kind: "json", schema: PeopleList } },
  ],
  errors: [...refusals],
  description:
    "List who the artifact is shared with: owners first, then the others in the order they joined, each {id, label, kind, role}. label is the name the host knows them by, often a sign-in email; kind is person or agent. The act_ IDs are the same on every artifact of this host.",
});

export const grant = define({
  name: "grant",
  tool: "grant_access",
  legacyTool: "grant",
  gate: { kind: "artifact", action: "grants.manage" },
  scope: "bricole:share",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/grants/{actor}" },
  input: { path: artifact.extend({ actor: ActorId }), body: GrantRequest },
  responses: [{ when: "the grant now held", status: 200, body: { kind: "json", schema: Grant } }],
  errors: [...refusals, "csrf"],
  description:
    "Give the actor act_… a role: viewer, contributor, editor or owner, replacing any role it had. The actor must exist: a person gets their act_ ID at their first sign-in, and an admin can look it up. An artifact keeps at least one owner. Their listing follows a moment later.",
});

export const removeGrant = define({
  name: "removeGrant",
  tool: "revoke_access",
  legacyTool: "remove_grant",
  gate: { kind: "artifact", action: "grants.manage" },
  scope: "bricole:share",
  http: { method: "DELETE", path: "/api/artifacts/{artifact}/grants/{actor}" },
  input: { path: artifact.extend({ actor: ActorId }) },
  responses: [{ when: "removed", status: 204, body: { kind: "empty" } }],
  errors: [...refusals, "csrf"],
  description:
    "Remove the actor's grant. Their listing row goes first, then their access: their next request to the artifact answers not-found and their event streams close. An artifact keeps at least one owner: make someone else an owner first. unavailable means nothing was removed; try again.",
});
