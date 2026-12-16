import {
  canonicalListingScope,
  HostRole,
  sameListingScope,
  ListingGrant,
  PropertyFilters,
  type ActorId,
  ArtifactId,
  type Result,
} from "@bricole/protocol";
import { hostRoleActions } from "../../domain/actions";
import { actingAs } from "./acting";
import { selectActor } from "./actor-read";
import type { NotMember } from "./connections";
import { selectLiveSession } from "./credential-read";
import { listArtifacts } from "./listing";
import {
  isMember,
  selectEffectiveGrant,
  selectGrantsOf,
  selectHostGrant,
  selectHostGrants,
  selectListedArtifact,
} from "./listing-grant-read";
import { deleteListingGrant, putListingGrant } from "./listing-grant-write";
import type {
  Acting,
  CredentialDigest,
  CredentialEnded,
  ListingRead,
  ListingRows,
  NotPermitted,
} from "./rpc";

// Which pages may list their viewers' artifacts. The manifest only asks: the viewer
// allows a page for themselves, or an admin for everyone on the host, and the grant keeps the scope
// asked for when it was given. A viewer's own grant wins over the host's. The shell relays a page's
// listing as the viewer, and the directory decides it here, in the same call that lists.

/** A page's listing the directory refuses: its viewer is not a member, or nobody allowed it. */
export type PageRefused = { readonly error: "not-allowed" };

/** The artifact's head asks to list nothing, so there is no scope to allow. */
export type NotDeclared = { readonly error: "not-declared" };

/** The listing index holds no such artifact, or it was deleted. */
export type NoSuchListed = { readonly error: "no-artifact" };

/** There is no host-wide grant on the artifact. */
export type NoListingGrant = { readonly error: "no-grant" };

/** A signed-in viewer, by the digest of the session whose form asked. */
export type Viewer = { readonly actor: ActorId; readonly session: CredentialDigest };

/** A grant as it decides: the scope it lists within, and whether it is the host's. */
export type EffectiveGrant = { readonly scope: string[]; readonly hostWide: boolean };

/** What the bar above a page shows of its listing. */
export type ListingAccess = {
  /** The scope the head asks for, canonical, [] for everything; null when it asks for none. */
  readonly declared: string[] | null;
  /** The grant that decides for this viewer, or null when nobody allowed the page. */
  readonly granted: EffectiveGrant | null;
  /** The host-wide grant, which decides once the viewer's own is revoked, or null. */
  readonly hostWide: { readonly scope: string[] } | null;
  /** Whether this viewer's host role may allow the page for everyone. */
  readonly canGrantEveryone: boolean;
};

/** One grant on a viewer's settings. */
export type ListingGrantOf = {
  readonly artifact: ArtifactId;
  /** null for a grant on an artifact the viewer can no longer open: still revocable, unnamed. */
  readonly title: string | null;
  readonly scope: string[];
  readonly hostWide: boolean;
  readonly grantedAt: string;
};

/** A stored scope or listing column: canonical filters, as JSON. */
function filters(stored: SqlStorageValue | undefined): string[] {
  return PropertyFilters.parse(JSON.parse(String(stored)));
}

function declaredOf(row: Record<string, SqlStorageValue> | undefined): string[] | null {
  return row === undefined || row["listing"] === null ? null : filters(row["listing"]);
}

function effective(row: Record<string, SqlStorageValue> | undefined): EffectiveGrant | null {
  return row === undefined
    ? null
    : { scope: filters(row["scope"]), hostWide: row["host_wide"] === 1 };
}

/**
 * A grant row as the operations answer it, titled only when `opens`: whoever reads it holds a role
 * on its artifact. An admin may grant on any artifact, but learns nothing of one it cannot open.
 */
function toListingGrant(row: Record<string, SqlStorageValue>, opens: boolean): ListingGrant {
  return ListingGrant.parse({
    artifact: row["artifact"],
    title: opens ? row["title"] : null,
    scope: filters(row["scope"]),
    grantedBy: row["granted_by"],
    grantedAt: row["granted_at"],
  });
}

/**
 * `reads` of `actor`'s listing for the page of `from`: refused unless `actor` holds a role on
 * `from` and a grant decides for it there, and then only the rows within the grant's scope, other
 * than `from`, in one call so nothing changes between the check and the rows. `served` is the
 * canonical scope `from`'s object says its head asks for as it serves now, null for none.
 */
export function listForPage(
  storage: DurableObjectStorage,
  actor: ActorId,
  from: ArtifactId,
  reads: readonly ListingRead[],
  served: readonly string[] | null,
): Result<ListingRows[], PageRefused> {
  const { sql } = storage;
  const grant = isMember(sql, actor, from)
    ? effective(selectEffectiveGrant(sql, actor, from))
    : null;
  // A grant answers only while the head asks for the very scope it allowed: any change to the
  // request, wider or narrower, needs consent again, which the bar above the page then asks for.
  // The index's copy of the request follows a publish or base move a moment later, so the head's
  // own request must agree with it too: until the copy arrives, the page is refused, never listed
  // in a scope its head no longer asks for.
  const asked = declaredOf(selectListedArtifact(sql, from));
  if (
    grant === null ||
    asked === null ||
    served === null ||
    !sameListingScope(asked, canonicalListingScope(served)) ||
    !sameListingScope(grant.scope, asked)
  )
    return { ok: false, error: { error: "not-allowed" } };
  return {
    ok: true,
    value: listArtifacts(storage, actor, reads, { scope: grant.scope, exclude: from }),
  };
}

/** What `actor` sees of `artifact`'s listing request and grant. */
export function listingAccess(
  sql: SqlStorage,
  { artifact, actor }: { readonly artifact: ArtifactId; readonly actor: ActorId },
): ListingAccess {
  const person = selectActor(sql, actor);
  const role = HostRole.safeParse(person?.["host_role"]);
  const hostWide = selectHostGrant(sql, artifact);
  return {
    declared: declaredOf(selectListedArtifact(sql, artifact)),
    granted: effective(selectEffectiveGrant(sql, actor, artifact)),
    hostWide: hostWide === undefined ? null : { scope: filters(hostWide["scope"]) },
    canGrantEveryone:
      person !== undefined &&
      person["disabled_at"] === null &&
      role.success &&
      hostRoleActions[role.data].has("listing.grant"),
  };
}

/** The grants on `actor`'s settings: its own, and the host's on artifacts it is a member of. */
export function listingGrantsOf(
  sql: SqlStorage,
  { actor }: { readonly actor: ActorId },
): ListingGrantOf[] {
  return selectGrantsOf(sql, actor).map((row) => {
    // A grant on an artifact the viewer no longer opens stays revocable, but names nothing of it.
    const { artifact, title, scope, grantedAt } = toListingGrant(row, row["member"] === 1);
    return {
      artifact,
      title,
      scope,
      hostWide: row["host_wide"] === 1,
      grantedAt,
    };
  });
}

/**
 * Who a viewer's form acts as: the viewer, while the session stands, or for `everyone`, the viewer
 * while its host role holds listing.grant.
 */
function viewerActs(
  sql: SqlStorage,
  viewer: Viewer,
  everyone: boolean,
  now: string,
): Result<void, CredentialEnded | NotPermitted> {
  if (everyone) {
    const by: Acting = {
      kind: "actor",
      actor: viewer.actor,
      source: { kind: "session", digest: viewer.session },
    };
    const acting = actingAs(sql, by, "listing.grant", now);
    return acting.ok ? { ok: true, value: undefined } : acting;
  }
  return selectLiveSession(sql, viewer.session, viewer.actor, now) === undefined
    ? { ok: false, error: { error: "credential-ended" } }
    : { ok: true, value: undefined };
}

/**
 * Lets the page of `artifact` list the viewer's artifacts, or everyone's for an admin, within
 * `scope`: the canonical scope the artifact's own head asks for, which the edge read from it and
 * found equal to what the bar showed. The viewer must be a member of it. Should this index's copy
 * of the request differ, the grant lists nothing until they agree again.
 */
export function allowListing(
  storage: DurableObjectStorage,
  viewer: Viewer,
  artifact: ArtifactId,
  scope: readonly string[],
  everyone: boolean,
): Result<EffectiveGrant, CredentialEnded | NotPermitted | NotMember> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<EffectiveGrant, CredentialEnded | NotPermitted | NotMember> => {
      const now = new Date().toISOString();
      const acts = viewerActs(sql, viewer, everyone, now);
      if (!acts.ok) return acts;
      if (!isMember(sql, viewer.actor, artifact))
        return { ok: false, error: { error: "not-member" } };
      const canonical = canonicalListingScope(scope);
      putListingGrant(sql, artifact, everyone ? null : viewer.actor, canonical, viewer.actor, now);
      return { ok: true, value: { scope: canonical, hostWide: everyone } };
    },
  );
}

/** Ends the viewer's own grant on `artifact`, or the host's for an admin; none is no change. */
export function revokeListing(
  storage: DurableObjectStorage,
  viewer: Viewer,
  artifact: ArtifactId,
  everyone: boolean,
): Result<boolean, CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync((): Result<boolean, CredentialEnded | NotPermitted> => {
    const acts = viewerActs(sql, viewer, everyone, new Date().toISOString());
    if (!acts.ok) return acts;
    return { ok: true, value: deleteListingGrant(sql, artifact, everyone ? null : viewer.actor) };
  });
}

/** Whether whoever `by` acts as holds a role on `artifact`: never the operator, who is no actor. */
function opensAs(sql: SqlStorage, by: ActorId | null, artifact: ArtifactId): boolean {
  return by !== null && isMember(sql, by, artifact);
}

/** Every host-wide grant, as `by` acting with listing.grant. */
export function listHostListingGrants(
  storage: DurableObjectStorage,
  by: Acting,
): Result<ListingGrant[], CredentialEnded | NotPermitted> {
  const { sql } = storage;
  const acting = actingAs(sql, by, "listing.grant", new Date().toISOString());
  if (!acting.ok) return acting;
  return {
    ok: true,
    value: selectHostGrants(sql).map((row) =>
      toListingGrant(row, opensAs(sql, acting.value, ArtifactId.parse(row["artifact"]))),
    ),
  };
}

/**
 * Lets the page of `artifact` list every viewer's artifacts within `served`, the scope its head
 * asks for as it serves now, which the edge read from the artifact itself, as `by` acting with
 * listing.grant. Should this index's copy of the request differ, the grant lists nothing until
 * they agree again.
 */
export function setHostListingGrant(
  storage: DurableObjectStorage,
  artifact: ArtifactId,
  by: Acting,
  served: readonly string[] | null,
): Result<ListingGrant, CredentialEnded | NotPermitted | NoSuchListed | NotDeclared> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<ListingGrant, CredentialEnded | NotPermitted | NoSuchListed | NotDeclared> => {
      const now = new Date().toISOString();
      const acting = actingAs(sql, by, "listing.grant", now);
      if (!acting.ok) return acting;
      const listed = selectListedArtifact(sql, artifact);
      if (listed === undefined) return { ok: false, error: { error: "no-artifact" } };
      if (served === null) return { ok: false, error: { error: "not-declared" } };
      putListingGrant(sql, artifact, null, canonicalListingScope(served), acting.value, now);
      const stored = selectHostGrant(sql, artifact);
      if (stored === undefined) throw new Error("a host listing grant was not stored");
      return { ok: true, value: toListingGrant(stored, opensAs(sql, acting.value, artifact)) };
    },
  );
}

/** Removes the host-wide grant on `artifact`, answering it, as `by` acting with listing.grant. */
export function removeHostListingGrant(
  storage: DurableObjectStorage,
  artifact: ArtifactId,
  by: Acting,
): Result<ListingGrant, CredentialEnded | NotPermitted | NoListingGrant> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<ListingGrant, CredentialEnded | NotPermitted | NoListingGrant> => {
      const acting = actingAs(sql, by, "listing.grant", new Date().toISOString());
      if (!acting.ok) return acting;
      const stored = selectHostGrant(sql, artifact);
      if (stored === undefined) return { ok: false, error: { error: "no-grant" } };
      deleteListingGrant(sql, artifact, null);
      return { ok: true, value: toListingGrant(stored, opensAs(sql, acting.value, artifact)) };
    },
  );
}
