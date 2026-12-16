import type { ArtifactId, Result } from "@bricole/protocol";
import type { Acting, CredentialEnded, NotPermitted } from "../../object/directory/rpc";
import { artifactObject } from "../dispatch";

// Artifacts asked at once: a request names up to 1,000, and this bounds how many object calls run
// together.
const batch = 100;

export type BackfillReport = {
  /** Artifacts whose state the directory acknowledged, each once. */
  readonly delivered: readonly ArtifactId[];
  /** Memberships they sent, counting each actor once per artifact. */
  readonly memberships: number;
  /** Named in the request, but their objects were never created. */
  readonly notFound: readonly ArtifactId[];
  /** Failed to re-send this time; running the backfill again retries them. */
  readonly failed: readonly ArtifactId[];
};

/**
 * Asks each of `named` to re-send its whole membership and display state to the directory's
 * listing index, so an artifact nobody opens again lists. The host keeps no list of
 * artifacts outside that index, so the operator names them from their own inventory and sees each
 * confirmed. Each re-send carries its sequence numbers and head revision, so running this twice,
 * or while artifacts deliver on their own, changes nothing a newer delivery wrote.
 */
export async function backfillListing(
  env: Env,
  named: readonly ArtifactId[],
  by: Acting,
): Promise<Result<BackfillReport, CredentialEnded | NotPermitted>> {
  const delivered: ArtifactId[] = [];
  const notFound: ArtifactId[] = [];
  const failed: ArtifactId[] = [];
  let memberships = 0;
  const ids = [...new Set(named)];
  for (let i = 0; i < ids.length; i += batch) {
    const chunk = ids.slice(i, i + batch);
    const results = await Promise.allSettled(
      chunk.map((id) => artifactObject(env, id).resendListing(by)),
    );
    for (const [j, result] of results.entries()) {
      const id = chunk[j];
      if (id === undefined) continue;
      if (result.status === "rejected") {
        console.error(`listing backfill failed for ${id}`, result.reason);
        failed.push(id);
      } else if (result.value.ok) {
        delivered.push(id);
        memberships += result.value.value.memberships;
      } else {
        const { error } = result.value;
        // The caller lost host.maintain or its credential mid-run: the rest would be refused too.
        if (error.error === "credential-ended" || error.error === "not-permitted")
          return { ok: false, error };
        notFound.push(id);
      }
    }
  }
  return { ok: true, value: { delivered, memberships, notFound, failed } };
}
