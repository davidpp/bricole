import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { revisionAnswer, denied } from "./revision-answer";

/** One saved revision, in the same shape as read: what a rollback sends back unchanged. */
export const readRevision: Handler<"readRevision"> = async ({ env, auth, input, url }) => {
  const { artifact, revision } = input.path;
  const saved = await artifactObject(env, artifact).readRevision(callerOf(auth), { revision });
  if (!saved.ok)
    return "message" in saved.error ? { ok: false, error: saved.error } : denied(saved.error);
  const { json, etag } = revisionAnswer(url, saved.value);
  return { ok: true, status: 200, json, headers: { ETag: etag } };
};
