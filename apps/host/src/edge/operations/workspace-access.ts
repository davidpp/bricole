import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

// What everyone signed in to the workspace may do on an artifact. It admits nobody new, so an
// organization's workspace allows it where it refuses share links.

export const getWorkspaceAccess: Handler<"getWorkspaceAccess"> = async ({ env, auth, input }) => {
  const found = await artifactObject(env, input.path.artifact).getWorkspaceAccess(callerOf(auth));
  return found.ok ? { ok: true, status: 200, json: found.value } : denied(found.error);
};

export const setWorkspaceAccess: Handler<"setWorkspaceAccess"> = async ({ env, auth, input }) => {
  const set = await artifactObject(env, input.path.artifact).setWorkspaceAccess(
    callerOf(auth),
    input.body,
  );
  return set.ok ? { ok: true, status: 200, json: set.value } : denied(set.error);
};
