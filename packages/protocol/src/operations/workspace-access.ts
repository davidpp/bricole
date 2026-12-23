import { z } from "zod";
import { ArtifactId } from "../ids";
import { WorkspaceRole } from "../primitives";
import { define } from "./definition";

// What everyone signed in to the workspace may do on one artifact without a grant of their own.
// Owner operations, gated as the share link's are.

const path = z.object({ artifact: ArtifactId });

export const WorkspaceAccess = z.object({ role: WorkspaceRole.nullable() });
export type WorkspaceAccess = z.infer<typeof WorkspaceAccess>;

const workspaceAccess = {
  gate: { kind: "artifact", action: "grants.manage" },
  scope: "bricole:share",
  responses: [
    {
      when: "the workspace's access",
      status: 200,
      body: { kind: "json", schema: WorkspaceAccess },
    },
  ],
} as const;
const errors = [
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "unavailable",
] as const;

export const getWorkspaceAccess = define({
  ...workspaceAccess,
  name: "getWorkspaceAccess",
  tool: "get_workspace_access",
  http: { method: "GET", path: "/api/artifacts/{artifact}/workspace-access" },
  input: { path },
  errors,
  description:
    "Read what everyone signed in to this workspace may do on the artifact without a grant: role is viewer, contributor, or null when only people with a grant can open it. Requires an owner.",
});

export const setWorkspaceAccess = define({
  ...workspaceAccess,
  name: "setWorkspaceAccess",
  tool: "set_workspace_access",
  http: { method: "PUT", path: "/api/artifacts/{artifact}/workspace-access" },
  input: { path, body: WorkspaceAccess },
  errors: [...errors, "csrf", "invalid-request"],
  description:
    "Let everyone signed in to this workspace open the artifact, people and agents alike, including those who join later. role viewer lets them view it, list its people and use its releases as a base; contributor also lets them comment and write app data; null leaves only people with a grant. A person's own grant still counts where it gives more. The artifact does not appear in their library: send them its address. Lowering it applies from each person's next request. Requires an owner.",
});
