import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";

/** The tables of an artifact's own database, for whoever may publish it. */
export const inspectStorage: Handler<"inspectStorage"> = async ({ env, auth, input }) => {
  const result = await artifactObject(env, input.path.artifact).inspectStorage(callerOf(auth), {});
  return result.ok
    ? { ok: true, status: 200, json: result.value }
    : refusedUnlessLive(result.error);
};
