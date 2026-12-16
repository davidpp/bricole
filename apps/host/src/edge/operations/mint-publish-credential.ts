import { carriedScopes } from "../../domain/actions";
import { artifactObject } from "../dispatch";
import { newPublishCredential } from "../identity/agent-token";
import { callerOf } from "../identity/authenticate";
import { credentialDigest } from "../identity/secret";
import { directory } from "../identity/store";
import { bearerChallenge } from "../respond";
import type { Handler } from "./handler";
import { denied } from "./revision-answer";

/**
 * The publish credential's mint: the artifact decides that the caller may publish there now and names its
 * head, then the directory records the new credential's digest, bound to the caller, this artifact,
 * the credential that asked (its connection, `pat_` token or session, each use checking it still
 * stands) and the scopes this call carried. The secret is in this answer only.
 */
export const mintPublishCredential: Handler<"mintPublishCredential"> = async ({
  env,
  auth,
  input,
}) => {
  const { artifact } = input.path;
  const allowed = await artifactObject(env, artifact).mintPublishCredential(callerOf(auth), {});
  if (!allowed.ok) return denied(allowed.error);
  const credential = newPublishCredential();
  const issued = await directory(env).issuePublishCredential({
    digest: await credentialDigest(credential),
    actor: auth.actor.id,
    artifact,
    scopes: [...carriedScopes(auth.credential)],
    source: auth.source,
  });
  // The credential that asked ended between its check and the insert, so nothing was recorded and
  // the secret drawn here works nowhere: answer as if it had ended a moment sooner.
  if (!issued.ok)
    return {
      ok: false,
      error: {
        error: "unauthenticated",
        message: "The credential that asked for this mint has ended, so nothing was minted.",
      },
      headers: bearerChallenge,
    };
  return {
    ok: true,
    status: 201,
    json: { credential, expiresAt: issued.value, artifact, revision: allowed.value.revision },
  };
};
