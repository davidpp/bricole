import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import { nameActors } from "../people";
import type { Handler } from "./handler";
import { refusal } from "./refusal";

/** Who has the artifact open now, named from the directory after the object's check. */
export const listPresence: Handler<"listPresence"> = async ({ env, auth, input }) => {
  const listed = await artifactObject(env, input.path.artifact).listPresence(callerOf(auth));
  if (!listed.ok) return refusal(listed.error);
  return { ok: true, status: 200, json: { present: await nameActors(env, listed.value) } };
};
