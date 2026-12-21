import { formatId, type ArtifactId } from "@bricole/protocol";
import { artifactAddress } from "../hosting/scope";

export { artifactObject } from "../hosting/scope";

/**
 * The Cloudflare object ID the artifact is stored under, derived as `artifactObject` addresses it.
 * Only host maintenance answers it (listArtifactObjects), to join Cloudflare's per-object analytics.
 */
export function artifactObjectId(env: Env, id: ArtifactId): string {
  return artifactAddress(env, id).toString();
}

export function newArtifactId(): ArtifactId {
  return formatId("art", crypto.getRandomValues(new Uint8Array(26)));
}
