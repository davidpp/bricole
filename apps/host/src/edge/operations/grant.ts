import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";

/** Gives an actor a role on the artifact, replacing any it had. */
export const grant: Handler<"grant"> = async ({ env, auth, input }) => {
  const { artifact, actor } = input.path;
  const granted = await artifactObject(env, artifact).grant(callerOf(auth), {
    target: actor,
    role: input.body.role,
  });
  if (granted.ok) return { ok: true, status: 200, json: granted.value };
  switch (granted.error.error) {
    case "no-such-actor":
      return {
        ok: false,
        error: {
          error: "invalid-request",
          message: `No actor ${actor} exists. A person gets their act_ ID at their first sign-in, and the operator can look it up.`,
          issues: [{ path: "actor", message: "no such actor" }],
        },
      };
    case "last-owner":
      return { ok: false, error: lastOwner };
    case "in-progress":
      return { ok: false, error: inProgress };
    default:
      return refusedUnlessLive(granted.error);
  }
};

export const lastOwner = {
  error: "invalid-request",
  message: "An artifact keeps at least one owner. Make someone else an owner first.",
} as const;

export const inProgress = {
  error: "unavailable",
  message: "Another change to this person's access is in progress. Try again in a moment.",
} as const;
