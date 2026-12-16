import type { ActorId, ArtifactId } from "@bricole/protocol";
import type { Context } from "hono";
import { credentialDigest, randomSecret } from "./secret";
import { sessionSecret } from "./session";
import { directory } from "./store";

/**
 * A new entry ticket for the signed-in session's actor on `artifact`: random, 256
 * bits, bound to the actor, the artifact and this session, usable once within 60 seconds. The
 * directory keeps its digest; the secret goes only into the entry page's POST form. Undefined when
 * the request carries no live session cookie.
 */
export async function issueEntryTicket(
  c: Context<{ Bindings: Env }>,
  actor: ActorId,
  artifact: ArtifactId,
): Promise<string | undefined> {
  const session = sessionSecret(c);
  if (session === undefined) return undefined;
  const ticket = randomSecret();
  const issued = await directory(c.env).issueEntryTicket({
    digest: await credentialDigest(ticket),
    actor,
    artifact,
    session: await credentialDigest(session),
  });
  return issued.ok ? ticket : undefined;
}
