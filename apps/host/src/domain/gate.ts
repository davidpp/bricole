import {
  hostScopeFor,
  scopeFor,
  type Action,
  type Binding,
  type HostAction,
  type HostRole,
  type OperationName,
  type Result,
  type Role,
  type Scope,
} from "@bricole/protocol";
import {
  carriedScopes,
  effectiveActions,
  hostRoleActions,
  roleActions,
  type ActorCredential,
  type Credential,
} from "./actions";

// The one authorization decision every route makes, in one order: the credential fits
// the route, it is alive, then effective actions, then the role before the scope, then what the
// head must declare. Each edge route authenticates only the credential it accepts, and the
// directory answers whether it is alive; everything after that is decided here, from the grant the
// artifact object read in the same request.

/** What a request carried, before the directory resolves it. */
export type Presented =
  | "session"
  | "artifact-cookie"
  | "service-token"
  | "oauth"
  | "publish-credential";

/**
 * The only operations a minted publish credential fits. Presented to any other, it
 * is no credential at all: 401 before the directory or the artifact is asked.
 */
export const publishCredentialOperations: ReadonlySet<OperationName> = new Set([
  "uploadBlob",
  "uploadBlobPart",
  "publish",
]);

/**
 * What a live publish credential decides with: the scopes its mint carried, narrowed again by its
 * connection's scopes as they stand now, as the delegated call that minted it was. A credential a
 * `pat_` token or a session minted has no connection, so only the scopes it was minted with apply.
 */
export function publishCredentialOf(
  minted: readonly Scope[],
  connection: readonly Scope[] | undefined,
): ActorCredential {
  return { kind: "delegated", tokenScopes: minted, connectionScopes: connection ?? minted };
}

export type Refusal =
  | { readonly error: "not-found" }
  | { readonly error: "forbidden"; readonly role: Role }
  | { readonly error: "insufficient_scope"; readonly scopes: readonly Scope[] }
  | { readonly error: "live-off" };

/**
 * An artifact gate: the caller's live role must hold `action`, then a delegated caller's scopes
 * must cover it, then the head must declare what the operation requires. Returns the effective
 * actions, which discovery and the forwarded viewer reuse.
 */
export function decideArtifact(
  action: Action,
  role: Role | undefined,
  credential: Credential,
  declared: readonly Binding[],
  requires?: Binding,
): Result<ReadonlySet<Action>, Refusal> {
  if (role === undefined) return { ok: false, error: { error: "not-found" } };
  if (!roleActions[role].has(action)) return { ok: false, error: { error: "forbidden", role } };
  const actions = effectiveActions(role, credential);
  if (!actions.has(action))
    return { ok: false, error: { error: "insufficient_scope", scopes: [scopeFor(action)] } };
  if (requires !== undefined && !declared.includes(requires))
    return { ok: false, error: { error: "live-off" } };
  return { ok: true, value: actions };
}

/**
 * A rows gate before any row is read: each row's role is decided per row, but a delegated caller's
 * scopes must cover `action` at all, or the call is insufficient_scope, so a token without the
 * scope learns nothing from a listing it was never offered.
 */
export function decideRows(
  action: Action,
  credential: Credential,
): Result<void, Extract<Refusal, { error: "insufficient_scope" }>> {
  const scope = scopeFor(action);
  return carriedScopes(credential).has(scope)
    ? { ok: true, value: undefined }
    : { ok: false, error: { error: "insufficient_scope", scopes: [scope] } };
}

/** A rows gate: a row is kept only if the caller holds `action` on that row's artifact. */
export function keepsRow(action: Action, role: Role | undefined, credential: Credential): boolean {
  return effectiveActions(role, credential).has(action);
}

/**
 * Who a host gate decides for: an actor by its host role and credential, or the operator, the
 * OPERATOR_TOKEN's break-glass principal, which names no actor and holds every host action.
 */
export type HostPrincipal =
  | { readonly kind: "operator" }
  | { readonly kind: "actor"; readonly role: HostRole; readonly credential: Credential };

export type HostRefusal =
  | { readonly error: "forbidden"; readonly role: HostRole }
  | { readonly error: "insufficient_scope"; readonly scopes: readonly Scope[] };

/**
 * A host gate, in the artifact gate's order: the host role must hold `action`, then a delegated
 * caller's scopes must cover it. An action with no scope refuses every delegated caller, with no
 * scope to ask for.
 */
export function decideHost(
  action: HostAction,
  principal: HostPrincipal,
): Result<void, HostRefusal> {
  if (principal.kind === "operator") return { ok: true, value: undefined };
  // A link visit names no actor, so it holds no host role; none reaches here, and none would pass.
  if (!hostRoleActions[principal.role].has(action) || principal.credential.kind === "link")
    return { ok: false, error: { error: "forbidden", role: principal.role } };
  if (principal.credential.kind !== "delegated") return { ok: true, value: undefined };
  const scope = hostScopeFor(action);
  if (scope !== null && carriedScopes(principal.credential).has(scope))
    return { ok: true, value: undefined };
  return {
    ok: false,
    error: { error: "insufficient_scope", scopes: scope === null ? [] : [scope] },
  };
}
