import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { revisionAnswer, denied } from "./revision-answer";

/** The head's fields and manifest, never bytes. */
export const read: Handler<"read"> = async ({ env, auth, input, url }) => {
  const head = await artifactObject(env, input.path.artifact).read(callerOf(auth), {});
  if (!head.ok) return denied(head.error);
  const { json, etag } = revisionAnswer(url, head.value.revision);
  return {
    ok: true,
    status: 200,
    json: {
      ...json,
      properties: head.value.properties,
      ...(head.value.baseState === undefined ? {} : { baseState: head.value.baseState }),
    },
    headers: { ETag: etag },
  };
};
