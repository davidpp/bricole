import {
  Role as Roles,
  scopeFor,
  type Action,
  type HostAction,
  type HostRole,
  type Role,
  type Scope,
} from "@bricole/protocol";

// What a caller may do on one artifact, computed per request from the artifact object's current
// grant and never cached. One function serves listing, discovery, dispatch and the
// bricole-viewer-can header, so they cannot disagree.

/**
 * Each role holds everything the one before it does. Viewers provisionally lack comments.read.
 */
export const roleActions: { readonly [R in Role]: ReadonlySet<Action> } = (() => {
  const viewer: Action[] = ["artifact.read", "data.read", "people.list", "artifact.base"];
  const contributor: Action[] = [
    ...viewer,
    "comments.read",
    "comments.write",
    "comments.resolve",
    "properties.write",
    "data.write",
  ];
  const editor: Action[] = [...contributor, "artifact.publish"];
  const owner: Action[] = [...editor, "data.writeAll", "grants.manage"];
  return {
    viewer: new Set(viewer),
    contributor: new Set(contributor),
    editor: new Set(editor),
    owner: new Set(owner),
  };
})();

/** Whichever role gives more, so access for everyone never lowers what a person's own grant gives. */
export function higherRole(a: Role | undefined, b: Role | undefined): Role | undefined {
  if (a === undefined || b === undefined) return a ?? b;
  return Roles.options.indexOf(a) >= Roles.options.indexOf(b) ? a : b;
}

/**
 * How the caller proved who it is. A delegated token also carries its own and its connection's
 * scopes. A `link` is a share-link visit: it names no actor, and its actions are the
 * viewer role's narrowed to `linkActions`.
 */
export type Credential =
  | { readonly kind: "session" }
  | { readonly kind: "link" }
  | { readonly kind: "service-token" }
  | {
      readonly kind: "delegated";
      readonly tokenScopes: readonly Scope[];
      readonly connectionScopes: readonly Scope[];
    };

/** Every credential but a visit's: what proves an actor. */
export type ActorCredential = Exclude<Credential, { readonly kind: "link" }>;

const none: ReadonlySet<Action> = new Set();

/**
 * All a share-link visit may do, whatever role its check yields: open the artifact and read the
 * app's records. Not people.list, whose labels are emails.
 */
export const linkActions: ReadonlySet<Action> = new Set(["artifact.read", "data.read"]);

/**
 * The actions `credential` holds under `role`: the role's actions, narrowed for a delegated caller
 * to those its token's and connection's scopes both cover, and for a link visit to `linkActions`.
 * No grant is the empty set, which every caller answers as not-found, never as forbidden.
 */
export function effectiveActions(
  role: Role | undefined,
  credential: Credential,
): ReadonlySet<Action> {
  if (role === undefined) return none;
  const byRole = roleActions[role];
  if (credential.kind === "link") return new Set([...byRole].filter((a) => linkActions.has(a)));
  if (credential.kind !== "delegated") return byRole;
  const scopes = credential.tokenScopes.filter((scope) =>
    credential.connectionScopes.includes(scope),
  );
  return new Set([...byRole].filter((action) => scopes.includes(scopeFor(action))));
}

/**
 * The scopes a credential carries: every scope for a session or service token, which no scope
 * narrows, and only bricole:read for a link visit, which never reaches a scoped route.
 */
export function carriedScopes(credential: Credential): ReadonlySet<Scope> {
  if (credential.kind === "link") return new Set(["bricole:read"]);
  if (credential.kind !== "delegated")
    return new Set(["bricole:read", "bricole:write", "bricole:share"]);
  return new Set(
    credential.tokenScopes.filter((scope) => credential.connectionScopes.includes(scope)),
  );
}

/**
 * What each host role may do on the host itself, each holding everything the one
 * before it does. Every signed-in actor is at least a member, which holds no host action.
 */
export const hostRoleActions: { readonly [R in HostRole]: ReadonlySet<HostAction> } = (() => {
  const creator: HostAction[] = ["artifacts.create"];
  const admin: HostAction[] = [
    ...creator,
    "actors.manage",
    "credentials.manage",
    "host.maintain",
    "properties.define",
    "listing.grant",
  ];
  return { member: new Set(), creator: new Set(creator), admin: new Set(admin) };
})();
