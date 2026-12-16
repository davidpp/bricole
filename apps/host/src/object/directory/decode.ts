import {
  Actor,
  ArtifactId,
  Digest,
  HostRole,
  ActorListing,
  AgentTokenListing,
  ConnectionListing,
  ListedArtifact,
  NamedActor,
  previewPath,
  RevokedAgentToken,
} from "@bricole/protocol";
import { hostRoleActions } from "../../domain/actions";

// access_linked and has_token are 0 or 1 by EXISTS. Anything else maps to undefined and fails the
// parse; host_role is one of HostRole's by the table's CHECK.
const flags = new Map<unknown, boolean>([
  [0, false],
  [1, true],
]);

/** A stored host_role and what it allows: canCreate is derived here, never stored. */
function hostRoleOf(row: Record<string, SqlStorageValue>): Pick<Actor, "hostRole" | "canCreate"> {
  const hostRole = HostRole.parse(row["host_role"]);
  return { hostRole, canCreate: hostRoleActions[hostRole].has("artifacts.create") };
}

/**
 * The directory's storage boundary: a stored `{id, label, host_role}` row parsed into an actor
 * before anything trusts it. A row that fails to parse is corrupt storage, so it throws.
 */
export function toActor(row: Record<string, SqlStorageValue> | undefined): Actor | undefined {
  return row && Actor.parse({ id: row["id"], label: row["label"], ...hostRoleOf(row) });
}

/** Whether a stored actor row, read with its `disabled_at`, is disabled. */
export function isDisabled(row: Record<string, SqlStorageValue>): boolean {
  return row["disabled_at"] !== null;
}

/**
 * A stored `{id, label, host_role, created_at, disabled_at, access_linked}` row parsed into the
 * operator's listing. As with toActor, a row that fails to parse is corrupt storage, so it throws.
 */
export function toActorListing(row: Record<string, SqlStorageValue>): ActorListing {
  return ActorListing.parse({
    id: row["id"],
    label: row["label"],
    ...hostRoleOf(row),
    accessLinked: flags.get(row["access_linked"]),
    createdAt: row["created_at"],
    disabledAt: row["disabled_at"],
  });
}

/**
 * A stored connection row, `scopes` space-separated, parsed into what its person and the operator
 * see. As with toActor, a row that fails to parse is corrupt storage, so it throws.
 */
export function toConnectionListing(row: Record<string, SqlStorageValue>): ConnectionListing {
  const scopes = row["scopes"];
  return ConnectionListing.parse({
    id: row["id"],
    clientId: row["client_id"],
    clientDomain: row["client_domain"],
    clientName: row["client_name"],
    redirectHost: row["redirect_host"],
    scopes: typeof scopes === "string" ? scopes.split(" ").filter((scope) => scope !== "") : scopes,
    resource: row["resource"],
    createdAt: row["created_at"],
    lastUsedAt: row["last_used_at"],
    revokedAt: row["revoked_at"],
    revokedBy: row["revoked_by"],
  });
}

/** A stored `{id, issued_at}` token row parsed into the operator's listing; never the digest. */
export function toTokenListing(row: Record<string, SqlStorageValue>): AgentTokenListing {
  return AgentTokenListing.parse({ id: row["id"], issuedAt: row["issued_at"] });
}

/** A stored `{id, issued_at, revoked_at}` token row, as the revocation answers it. */
export function toRevokedToken(row: Record<string, SqlStorageValue>): RevokedAgentToken {
  return RevokedAgentToken.parse({
    id: row["id"],
    issuedAt: row["issued_at"],
    revokedAt: row["revoked_at"],
  });
}

/**
 * A stored `{id, label, access_linked, has_token}` row parsed into an actor as co-grantees see it.
 * An actor reads as an agent when it was ever issued a token, revoked or not, and never signed in
 * through Access: operator actors that only a local /auth/dev sign-in uses, and people who also
 * hold a token, stay people. Revoking a token does not change what its actor is.
 */
export function toNamedActor(row: Record<string, SqlStorageValue>): NamedActor {
  const accessLinked = flags.get(row["access_linked"]);
  const hasToken = flags.get(row["has_token"]);
  if (accessLinked === undefined || hasToken === undefined)
    throw new Error(`actor ${String(row["id"])} has unreadable directory flags`);
  return NamedActor.parse({
    id: row["id"],
    label: row["label"],
    kind: hasToken && !accessLinked ? "agent" : "person",
  });
}

/**
 * A stored `{id, title, revision, preview, role, owners, since, updated}` listing row, `owners` as JSON,
 * parsed into what the listing answers, its preview digest as the URL that serves it. A row that
 * fails to parse is corrupt storage, so it throws.
 */
export function toListedArtifact(row: Record<string, SqlStorageValue>): ListedArtifact {
  const preview = row["preview"] === null ? undefined : Digest.parse(row["preview"]);
  const id = ArtifactId.parse(row["id"]);
  return ListedArtifact.parse({
    id,
    title: row["title"],
    revision: row["revision"],
    role: row["role"],
    owners: typeof row["owners"] === "string" ? JSON.parse(row["owners"]) : row["owners"],
    since: row["since"],
    updated: row["updated"],
    properties: typeof row["properties"] === "string" ? JSON.parse(row["properties"]) : {},
    ...(preview === undefined ? {} : { preview: previewPath(id, preview) }),
    ...(row["base"] === null || row["base"] === undefined
      ? {}
      : { base: { artifact: ArtifactId.parse(row["base"]) } }),
  });
}
