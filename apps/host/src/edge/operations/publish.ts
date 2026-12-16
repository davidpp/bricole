import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { publishAnswer, denied } from "./revision-answer";

/**
 * Publish against the head the caller read: If-Match over HTTP, expectedRevision
 * over MCP. The object runs steps 1–9; the edge only carries the call and adds the address.
 */
export const publish: Handler<"publish"> = async ({ env, auth, input, url }) => {
  const published = await artifactObject(env, input.path.artifact).publish(callerOf(auth), {
    expected: input.expected,
    request: input.body,
  });
  if (!published.ok)
    return "message" in published.error
      ? { ok: false, error: published.error }
      : denied(published.error);
  const { json, etag } = publishAnswer(url, published.value);
  return { ok: true, status: 200, json, headers: { ETag: etag } };
};
