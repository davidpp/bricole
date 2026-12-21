import type { OperationName } from "@bricole/protocol";
import { minute } from "@bricole/protocol/constants";

/**
 * Whether an organization's own provider admits everyone to this workspace. Any value turns the
 * restrictions on, an empty one included, so a malformed ID never opens the ordinary paths.
 */
export function organizationHost(env: Pick<Env, "MANAGED_ORGANIZATION_ID">): boolean {
  return env.MANAGED_ORGANIZATION_ID !== undefined;
}

/** No credential here may outlive this, so removing someone at the provider ends their access. */
export const organizationCredentialMs = 5 * minute;

/**
 * Operations that would admit someone, change a host role or issue a credential locally. The
 * provider owns those decisions, so not even the operator token may make them. Listing, revoking
 * and disabling stay, since they only show or take away access.
 */
const providerOwned: ReadonlySet<OperationName> = new Set<OperationName>([
  "createActor",
  "setHostRole",
  "issueToken",
  "setAdmissionMode",
  "admitEmail",
]);

/** The refusal of operation `name` where the organization's provider decides it instead. */
export function organizationRefusal(env: Env, name: OperationName) {
  return organizationHost(env) && providerOwned.has(name)
    ? ({
        ok: false,
        error: {
          error: "forbidden",
          message:
            "This workspace's organization decides who may sign in, their host role and their tokens. Change it with the organization's own provider.",
        },
      } as const)
    : undefined;
}
