import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

/** The next part of a large file: 201 when it completes the file, else 200 and where to go on. */
export const uploadBlobPart: Handler<"uploadBlobPart"> = async ({ env, auth, input }) => {
  const { artifact, digest } = input.path;
  const { offset, size } = input.query;
  const answer = await artifactObject(env, artifact).uploadBlobPart(callerOf(auth), {
    digest,
    offset,
    size,
    bytes: input.body,
  });
  if (!answer.ok)
    return "message" in answer.error ? { ok: false, error: answer.error } : denied(answer.error);
  const { stored, received } = answer.value;
  const json = { digest, size, received };
  return stored === "now" ? { ok: true, status: 201, json } : { ok: true, status: 200, json };
};
