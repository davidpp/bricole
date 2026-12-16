import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { commentRefusal, nameComments } from "./named-comments";

/** The comments change feed, its authors and resolvers named after the object's grant check. */
export const listComments: Handler<"listComments"> = async ({ env, auth, input }) => {
  const result = await artifactObject(env, input.path.artifact).listComments(callerOf(auth), {
    query: input.query,
  });
  if (!result.ok) return commentRefusal(result.error);
  const { comments, next } = result.value;
  return { ok: true, status: 200, json: { comments: await nameComments(env, comments), next } };
};
