import { authenticOperator, operatorToken, provisioningToken } from "../edge/identity/operator";
import { organizationReady } from "./organization";
import type { Host } from "./registry-store";

/** Who a control request comes from. Only the operator holds recovery, quotas and lifecycle. */
export type ControlPrincipal = "operator" | "provisioner";

/** The caller a bearer proves, or undefined. Without organization sign-in there is no provisioner. */
export async function controlPrincipal(
  authorization: string | null,
  env: Env,
): Promise<ControlPrincipal | undefined> {
  const operator = operatorToken(env);
  if (operator !== undefined && (await authenticOperator(authorization, operator)))
    return "operator";
  const provisioner = organizationReady(env) ? provisioningToken(env) : undefined;
  if (provisioner !== undefined && (await authenticOperator(authorization, provisioner)))
    return "provisioner";
  return undefined;
}

/** An allowlist, so a control route added later stays the operator's until it is named here. */
export function mayRequest(principal: ControlPrincipal, method: string, path: string): boolean {
  return (
    principal === "operator" ||
    (method === "POST" && (path === "/operator/hosts" || path === "/operator/hosts/lookup"))
  );
}

/**
 * What `principal` may read of a reservation. A provisioner sees only organizations of the issuer
 * configured now; undefined must answer as a missing host, so no other reservation is returned.
 */
export function visibleHost(
  principal: ControlPrincipal,
  host: Host,
  env: Env,
): Host | Pick<Host, "id" | "externalId" | "slug" | "status"> | undefined {
  if (principal === "operator") return host;
  if (!host.organization || host.ownerIssuer !== env.MANAGED_ORGANIZATION_ISSUER) return undefined;
  const { id, externalId, slug, status } = host;
  return { id, externalId, slug, status };
}
