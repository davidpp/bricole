import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import { inProgress, lastOwner } from "./grant";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";

/**
 * Removes the actor's grant, deny-first: their listing row goes, then their access.
 * 204 once access has ended; unavailable means it never did.
 */
export const removeGrant: Handler<"removeGrant"> = async ({ env, auth, input }) => {
  const { artifact, actor } = input.path;
  const removed = await artifactObject(env, artifact).removeGrant(callerOf(auth), {
    target: actor,
  });
  if (removed.ok) return { ok: true, status: 204 };
  switch (removed.error.error) {
    case "no-grant":
      return {
        ok: false,
        error: {
          error: "invalid-request",
          message: `${actor} holds no role on this artifact, so there is nothing to remove.`,
          issues: [{ path: "actor", message: "holds no role here" }],
        },
      };
    case "last-owner":
      return { ok: false, error: lastOwner };
    case "in-progress":
      return { ok: false, error: inProgress };
    case "not-removed":
      return {
        ok: false,
        error: { error: "unavailable", message: "Access was not removed. Try again." },
      };
    default:
      return refusedUnlessLive(removed.error);
  }
};
