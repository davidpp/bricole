import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

// A base's release channels, on the base's own object.

export const setRelease: Handler<"setRelease"> = async ({ env, auth, input }) => {
  const { artifact, channel } = input.path;
  const moved = await artifactObject(env, artifact).setRelease(
    callerOf(auth),
    channel,
    input.body.revision,
  );
  // A refusal with its own message (an invalid target, a revision that does not exist) passes as
  // it is; the gate's decision is answered as every artifact operation answers it.
  if (!moved.ok)
    return "message" in moved.error ? { ok: false, error: moved.error } : denied(moved.error);
  return { ok: true, status: 200, json: moved.value };
};

export const listReleases: Handler<"listReleases"> = async ({ env, auth, input }) => {
  const listed = await artifactObject(env, input.path.artifact).listReleases(callerOf(auth));
  if (!listed.ok) return denied(listed.error);
  return { ok: true, status: 200, json: listed.value };
};
