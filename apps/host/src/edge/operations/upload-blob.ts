import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

/** One file's bytes under its digest: 201 stored now, 200 already stored. */
export const uploadBlob: Handler<"uploadBlob"> = async ({ env, auth, input }) => {
  const { artifact, digest } = input.path;
  const stored = await artifactObject(env, artifact).uploadBlob(callerOf(auth), {
    digest,
    bytes: input.body,
  });
  if (!stored.ok)
    return "message" in stored.error ? { ok: false, error: stored.error } : denied(stored.error);
  const json = { digest, size: stored.value.size };
  return stored.value.stored === "now"
    ? { ok: true, status: 201, json }
    : { ok: true, status: 200, json };
};
