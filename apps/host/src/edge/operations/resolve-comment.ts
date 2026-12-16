import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { commentRefusal, nameComments, nameResolution } from "./named-comments";

/** Resolves or reopens a thread by its first comment, while `expected` holds. */
export const resolveComment: Handler<"resolveComment"> = async ({ env, auth, input }) => {
  const result = await artifactObject(env, input.path.artifact).resolveComment(callerOf(auth), {
    comment: input.path.comment,
    request: input.body,
  });
  if (result.ok) {
    const [thread] = await nameComments(env, [result.value]);
    if (thread === undefined) throw new Error("naming one comment answered none");
    return { ok: true, status: 200, json: thread };
  }
  const { error } = result;
  switch (error.error) {
    case "invalid-request":
      return { ok: false, error: { error: "invalid-request", message: error.message } };
    case "no-such-comment":
      return {
        ok: false,
        error: {
          error: "not-found",
          message: `No comment ${input.path.comment} on this artifact. List its comments to find the thread's first comment.`,
        },
      };
    case "stale-resolution": {
      const { resolution, by } = await nameResolution(env, error.resolution);
      const state = resolution.state === "resolved" ? "resolved" : "reopened";
      const message =
        by === undefined || resolution.at === undefined
          ? `This thread is open and has never been resolved, so its version is 0. Send expected: 0.`
          : `${by.label} ${state} this thread at ${resolution.at}, so its version is now ${resolution.version}. Read it again before deciding, then send expected: ${resolution.version}.`;
      return { ok: false, error: { error: "stale-resolution", message, resolution } };
    }
    default:
      return commentRefusal(error);
  }
};
