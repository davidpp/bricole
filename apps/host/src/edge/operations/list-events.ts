import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";

/** The artifact's event log after a cursor, filtered in the object to what the caller may see. */
export const listEvents: Handler<"listEvents"> = async ({ env, auth, input }) => {
  const result = await artifactObject(env, input.path.artifact).listEvents(callerOf(auth), {
    query: input.query,
  });
  if (!result.ok) return refusedUnlessLive(result.error);
  return {
    ok: true,
    status: 200,
    json: { events: [...result.value.events], next: result.value.next },
  };
};
