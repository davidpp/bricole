import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";

/** What an artifact's code logged, newest first. */
export const readLogs: Handler<"readLogs"> = async ({ env, auth, input }) => {
  const result = await artifactObject(env, input.path.artifact).readLogs(callerOf(auth), {
    page: input.query,
  });
  if (result.ok) return { ok: true, status: 200, json: result.value };
  if (result.error.error !== "invalid-request") return refusedUnlessLive(result.error);
  const { path, message } = result.error;
  return { ok: false, error: { error: "invalid-request", message, issues: [{ path, message }] } };
};
