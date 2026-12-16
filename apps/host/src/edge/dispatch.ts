import { formatId, type ArtifactId } from "@bricole/protocol";
import type { ArtifactObject } from "../object/artifact-object";

/** The artifact's object, addressed by its Bricole ID. */
export function artifactObject(env: Env, id: ArtifactId): DurableObjectStub<ArtifactObject> {
  return env.ARTIFACTS.get(env.ARTIFACTS.idFromName(id));
}

/**
 * The Cloudflare object ID the artifact is stored under, derived as `artifactObject` addresses it.
 * Only host maintenance answers it (listArtifactObjects), to join Cloudflare's per-object analytics.
 */
export function artifactObjectId(env: Env, id: ArtifactId): string {
  return env.ARTIFACTS.idFromName(id).toString();
}

export function newArtifactId(): ArtifactId {
  return formatId("art", crypto.getRandomValues(new Uint8Array(26)));
}
