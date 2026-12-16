import type { ActorId, ConnectionId } from "@bricole/protocol";
import { authorizationServer } from "./server";

/**
 * Deletes the OAuth library's KV grants of connections the directory has just revoked, matched by
 * the `connection` each consent stored in its grant's metadata. Best effort, after the answer: the
 * directory's stamp is what refuses a revoked connection, on its next request and its next refresh,
 * so this only stops KV keeping grants that can never work again. A failure is logged with a fixed
 * reason, never the exception, and left for the library's own expiry.
 */
export async function forgetGrants(
  env: Env,
  origin: string,
  actor: ActorId,
  connections: readonly ConnectionId[],
): Promise<void> {
  if (connections.length === 0) return;
  const revoked = new Set<string>(connections);
  try {
    const api = (await authorizationServer(origin, env)).getOAuthApi(env);
    // Listed in full first, so no delete moves the listing under its own cursor.
    const grants: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await api.listUserGrants(actor, cursor === undefined ? {} : { cursor });
      for (const grant of page.items) {
        const metadata: unknown = grant.metadata;
        const connection =
          typeof metadata === "object" && metadata !== null
            ? (metadata as Record<string, unknown>)["connection"]
            : undefined;
        if (typeof connection === "string" && revoked.has(connection)) grants.push(grant.id);
      }
      cursor = page.cursor;
    } while (cursor !== undefined);
    for (const grant of grants) await api.revokeGrant(grant, actor);
  } catch {
    console.error("connections: grant cleanup failed", { reason: "kv" });
  }
}
