import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

/** The bytes of a file some revision lists, with its media type. */
export const readBlob: Handler<"readBlob"> = async ({ env, auth, input }) => {
  const { artifact, digest } = input.path;
  const blob = await artifactObject(env, artifact).readBlob(callerOf(auth), { digest });
  if (!blob.ok)
    return "message" in blob.error ? { ok: false, error: blob.error } : denied(blob.error);
  return { ok: true, status: 200, bytes: blob.value.bytes, info: blob.value.info };
};
