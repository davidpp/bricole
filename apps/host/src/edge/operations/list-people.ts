import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import { namePeople } from "../people";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";

/** Who the artifact is shared with, owners first, named from the directory after the object's check. */
export const listPeople: Handler<"listPeople"> = async ({ env, auth, input }) => {
  const listed = await artifactObject(env, input.path.artifact).listPeople(callerOf(auth), {});
  if (!listed.ok) return refusedUnlessLive(listed.error);
  return { ok: true, status: 200, json: { people: await namePeople(env, listed.value) } };
};
