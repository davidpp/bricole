import { googleIssuer, googleReady, routedSlug } from "./google";
import type { HostRegistry } from "./registry-object";
import { organizationReady } from "./organization";
import { originalId } from "./promotion";
import { managedTeam, type Host, type HostKey, type Original } from "./registry-store";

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
): Promise<
  | Original
  | (Pick<Host, "id" | "slug" | "status" | "originLabel"> & {
      ownerSubject?: string;
      google?: true;
      organizationId?: string;
    })
  | undefined
> {
  const host = await registry(env)?.lookup(key);
  if (!host) return undefined;
  if (!("slug" in host))
    return env.MANAGED_APPS_DOMAIN && "id" in key && key.id === originalId && host.id === originalId
      ? host
      : undefined;
  // A subject is unique only within the team that issued it. A change of team is not an owner transfer.
  if (
    host.id === originalId ||
    !routedSlug(env, host.slug) ||
    (googleReady(env) && host.slug === "auth")
  )
    return undefined;
  if (host.organization) {
    if (
      !organizationReady(env) ||
      host.ownerIssuer !== env.MANAGED_ORGANIZATION_ISSUER ||
      host.ownerIssuer !== host.organization.issuer ||
      host.ownerIssuer === managedTeam(env) ||
      host.ownerSubject !== undefined
    )
      return undefined;
    const { id, slug, status, externalId } = host;
    return {
      id,
      slug,
      status,
      organizationId: externalId,
      ...(host.originLabel && { originLabel: host.originLabel }),
    };
  }
  const ownerSubject = host.ownerSubject;
  if (ownerSubject === undefined) return undefined;
  const google = host.ownerIssuer === googleIssuer;
  if (google ? !googleReady(env) : host.ownerIssuer !== managedTeam(env)) return undefined;
  const { id, slug, status } = host;
  return {
    id,
    slug,
    status,
    ownerSubject,
    ...(host.originLabel && { originLabel: host.originLabel }),
    ...(google && { google: true as const }),
  };
}

/** A supervisor knows its immutable object address, not the edge's resolved workspace name. */
export async function toolLabelSuffix(env: Env): Promise<string | undefined> {
  if (!env.MANAGED_DOMAIN && !env.HOST_REGISTRY) return env.APPS_LABEL_SUFFIX ?? "";
  const id = env.MANAGED_HOST_ID;
  if (!id) return undefined;
  const host = await lookupHost(env, { id }).catch(() => undefined);
  if (host?.id !== id || host.status !== "active") return undefined;
  if (!("slug" in host)) return env.APPS_LABEL_SUFFIX;
  return "-" + (host.originLabel ? host.slug : id);
}
