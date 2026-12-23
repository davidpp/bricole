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

/** Only two operations are shared. A new route can only reach the operator's handler. */
export function controlGrant(role: ControlPrincipal, method: string, path: string) {
  if (method === "POST") {
    if (path === "/operator/hosts") return "reserve";
    if (path === "/operator/hosts/lookup") return "lookup";
  }
  return role === "operator" ? "administer" : undefined;
}

/** A reservation outside the current issuer is indistinguishable from a missing one. */
export function canLookup(role: ControlPrincipal, host: Host, env: Env): boolean {
  return (
    role === "operator" ||
    (host.organization !== undefined &&
      host.organization.issuer === env.MANAGED_ORGANIZATION_ISSUER &&
      host.ownerIssuer === host.organization.issuer)
  );
}
