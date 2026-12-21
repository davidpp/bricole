import type { MonthlyQuota } from "../../domain/quota";
import { charge } from "./quota";
import { ArtifactId, type ErrorBody, type Result } from "@bricole/protocol";
import { actingAs } from "./acting";
import { selectCreateKey } from "./create-key-read";
import { insertCreateKey } from "./create-key-write";
import type { Acting, CredentialEnded, NotPermitted } from "./rpc";

// Accepting a create: the edge asks here once the body has arrived, so
// a creator demoted or a credential revoked during a long upload creates nothing. With a request
// key the edge reserves (actor, requestKey) → art_… in the same transaction, then creates on that
// ID, so a retried create reaches the same artifact, even one whose object never finished writing
// it. A key names one artifact for good.

/** An actor acting, the only kind that can own what it creates. */
export type Creator = Extract<Acting, { readonly kind: "actor" }>;

type Accepted = Result<ArtifactId, CredentialEnded | NotPermitted | ErrorBody<"too-large">>;

/**
 * The artifact to create: the one this actor's key already names, or `proposed`, reserved for the
 * key when there is one. Refused, reserving nothing, unless the credential still stands and the
 * actor's host role still holds artifacts.create.
 */
export function acceptCreate(
  storage: DurableObjectStorage,
  by: Creator,
  requestKey: string | undefined,
  proposed: ArtifactId,
  quota?: { defaults: MonthlyQuota; bytes: number },
): Accepted {
  const { sql } = storage;
  return storage.transactionSync((): Accepted => {
    const now = new Date().toISOString();
    const acting = actingAs(sql, by, "artifacts.create", now);
    if (!acting.ok) return acting;
    if (requestKey !== undefined) {
      const reserved = selectCreateKey(sql, by.actor, requestKey);
      if (reserved !== undefined)
        return { ok: true, value: ArtifactId.parse(reserved["artifact"]) };
    }
    // A refusal must not allocate a key or even open an artifact object.
    if (quota) {
      const refused = charge(storage.kv, quota.defaults, { kind: "create", bytes: quota.bytes });
      if (refused) return { ok: false, error: refused };
    }
    if (requestKey !== undefined) insertCreateKey(sql, by.actor, requestKey, proposed, now);
    return { ok: true, value: proposed };
  });
}
