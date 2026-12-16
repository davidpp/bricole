import { AgentToken, PublishCredential } from "@bricole/protocol";
import { credentialDigest, randomSecret } from "./secret";

/** A new `pat_` bearer token. Shown once to the operator; the directory keeps only its digest. */
export function newAgentToken(): AgentToken {
  return AgentToken.parse(`pat_${randomSecret()}`);
}

/** A new minted publish credential. Shown once; the directory keeps only its digest. */
export function newPublishCredential(): PublishCredential {
  return PublishCredential.parse(`ppc_${randomSecret()}`);
}

/**
 * The credential in an `Authorization: Bearer …` header, or undefined. The scheme is matched
 * without regard to case and may be followed by more than one space (RFC 9110 §11.4, RFC 6750
 * §2.1): the OAuth server answers `token_type: "bearer"`, and a client may send it as it came.
 */
export function bearerCredential(authorization: string): string | undefined {
  return /^bearer +(\S+)$/i.exec(authorization.trim())?.[1];
}

/** The agent token in `Authorization: Bearer pat_…`, or undefined when the header holds none. */
export function bearerAgentToken(authorization: string): AgentToken | undefined {
  const token = AgentToken.safeParse(bearerCredential(authorization));
  return token.success ? token.data : undefined;
}

/** The digest of the request's `pat_` token, which an event stream remembers to check it again. */
export async function bearerDigest(authorization: string): Promise<string | undefined> {
  const token = bearerAgentToken(authorization);
  return token === undefined ? undefined : credentialDigest(token);
}

/** The minted publish credential in `Authorization: Bearer ppc_…`, or undefined when it holds none. */
export function bearerPublishCredential(authorization: string): PublishCredential | undefined {
  const credential = PublishCredential.safeParse(bearerCredential(authorization));
  return credential.success ? credential.data : undefined;
}
