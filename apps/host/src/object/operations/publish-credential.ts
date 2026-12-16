import type { Result, Revision } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { readHead, roleOf } from "./stored";
import { headBindings } from "./stored-bundles";

// The artifact's half of minting a publish credential: the caller must hold
// artifact.publish here now, role then scope, and the credential carries the head it was minted
// at. The directory keeps the credential; each use is decided again by upload and publish.

export type MintPublishCredentialInput = Record<string, never>;
export type MintPublishCredentialResult = Result<{ readonly revision: Revision }, Denied>;

export async function mintPublishCredential(
  context: ObjectContext,
  caller: ActorCaller,
  _input: MintPublishCredentialInput,
): Promise<MintPublishCredentialResult> {
  const { sql } = context.storage;
  const allowed = decideArtifact(
    "artifact.publish",
    roleOf(sql, caller),
    caller.credential,
    headBindings(sql),
  );
  if (!allowed.ok) return allowed;
  const head = readHead(sql);
  if (head === undefined) return { ok: false, error: { error: "not-found" } };
  return { ok: true, value: { revision: head.revision } };
}
