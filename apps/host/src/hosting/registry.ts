import type { HostRegistry } from "./registry-object";
import type { Host, HostKey } from "./registry-store";

declare global {
  interface Env {
    readonly HOST_REGISTRY?: DurableObjectNamespace<HostRegistry>;
  }
}

export function registry(env: Env): DurableObjectStub<HostRegistry> | undefined {
  const namespace = env.HOST_REGISTRY;
  return namespace?.get(namespace.idFromName("host-registry"));
}

/** Resolve every request afresh so a suspension also takes effect on artifact origins. */
export async function lookupHost(
  env: Env,
  key: HostKey,
): Promise<Omit<Host, "externalId" | "ownerIssuer"> | undefined> {
  const host = await registry(env)?.lookup(key);
  // A subject is unique only within the team that issued it. A change of team is not an owner transfer.
  if (host === undefined || host.ownerIssuer !== env.ACCESS_TEAM_DOMAIN) return undefined;
  const { id, slug, status, ownerSubject } = host;
  return { id, slug, status, ownerSubject };
}
