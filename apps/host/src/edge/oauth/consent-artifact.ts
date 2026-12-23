import type { ActorId, ArtifactId } from "@bricole/protocol";
import type { ConsentArtifact } from "../../object/directory/connections";
import { artifactObject } from "../dispatch";
import { directory } from "../identity/store";

/** The artifact as someone who may open it sees it, and whether only its workspace access lets them. */
export type OpenArtifact = { readonly artifact: ConsentArtifact; readonly admitted: boolean };

/**
 * The artifact's title and owners for `viewer`, or undefined when they may not open it. The
 * directory knows grants only, so for anyone without one the artifact itself is asked.
 */
export async function openArtifact(
  env: Env,
  id: ArtifactId,
  viewer: ActorId,
): Promise<OpenArtifact | undefined> {
  const store = directory(env);
  const granted = await store.consentArtifact(id, viewer);
  if (granted !== undefined) return { artifact: granted, admitted: false };
  const session = { kind: "session" } as const;
  const caller = { actor: viewer, credential: session, attested: session };
  if (!(await artifactObject(env, id).discover(caller, {})).ok) return undefined;
  const artifact = await store.consentArtifact(id, viewer, true);
  return artifact && { artifact, admitted: true };
}
