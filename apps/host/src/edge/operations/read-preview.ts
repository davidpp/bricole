import type { Digest } from "@bricole/protocol";
import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

/**
 * The head's preview image, on the host origin so a listing can show it. Its digest in
 * `v` makes the URL name these bytes alone, so while it matches the head's they may be kept for a
 * year; any other `v` revalidates.
 */
export const readPreview: Handler<"readPreview"> = async ({ env, auth, input }) => {
  const image = await artifactObject(env, input.path.artifact).readPreview(callerOf(auth));
  if (!image.ok)
    return "message" in image.error ? { ok: false, error: image.error } : denied(image.error);
  return {
    ok: true,
    status: 200,
    bytes: image.value.bytes,
    info: image.value.info,
    headers: previewHeaders(input.query.v, image.value.info.digest),
  };
};

/**
 * Cacheable for a year only while `v` names the head's image. Vary keeps a browser that signs in
 * as someone else from reusing what it kept for the last caller.
 */
export function previewHeaders(v: string | undefined, digest: Digest) {
  return {
    "Cache-Control": v === digest ? "private, max-age=31536000, immutable" : "private, no-cache",
    Vary: "Cookie, Authorization",
  };
}
