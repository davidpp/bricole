import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import { nameActor } from "../people";
import type { Handler } from "./handler";
import { commentRefusal, nameComments } from "./named-comments";

/**
 * Posts a comment or a reply. The caller is named before the write, so a failing
 * directory refuses a comment that was never stored instead of failing one that was.
 */
export const comment: Handler<"comment"> = async ({ env, auth, input }) => {
  const caller = callerOf(auth);
  const self = await nameActor(env, caller.actor);
  const result = await artifactObject(env, input.path.artifact).comment(caller, {
    request: input.body,
  });
  if (!result.ok) {
    const { error } = result;
    return error.error === "invalid-request"
      ? { ok: false, error: { error: "invalid-request", message: error.message } }
      : commentRefusal(error);
  }
  const [posted] = await nameComments(env, [result.value], [self]);
  if (posted === undefined) throw new Error("naming one comment answered none");
  return { ok: true, status: 201, json: posted };
};
