import { ActorId, type ArtifactId } from "@bricole/protocol";
import { selectArtifactSessionActor, selectTokenActor } from "./credential-read";
import type { CredentialProof, LiveProof } from "./rpc";

// The stream holder's check before each delivery: every distinct credential held on
// one artifact's streams, answered in one call, so a delivery costs one directory lookup.

/**
 * The proofs still alive now, each with its actor: a token not revoked, an artifact cookie for
 * `artifact` unexpired and with a live parent session. A dead one is left out.
 */
export function liveProofs(
  storage: DurableObjectStorage,
  artifact: ArtifactId,
  proofs: readonly CredentialProof[],
): LiveProof[] {
  const { sql } = storage;
  const now = new Date().toISOString();
  return proofs.flatMap(({ kind, digest }): LiveProof[] => {
    const row =
      kind === "token"
        ? selectTokenActor(sql, digest)
        : selectArtifactSessionActor(sql, digest, artifact, now);
    return row === undefined ? [] : [{ kind, digest, actor: ActorId.parse(row["id"]) }];
  });
}
