import { clearProperties } from "./listing-write";
import { clearListingGrants } from "./listing-grant-write";
import {
  allowListing,
  listForPage,
  listHostListingGrants,
  listingAccess,
  listingGrantsOf,
  removeHostListingGrant,
  revokeListing,
  setHostListingGrant,
  type Viewer,
} from "./listing-grants";
import type {
  ActorId,
  ActorListing,
  Admission,
  AdmissionEntry,
  AdmissionMode,
  HostAdmission,
  AgentTokenListing,
  ArtifactId,
  ConnectionId,
  ConnectionListing,
  DisabledActor,
  HostRole,
  NamedActor,
  Result,
  RevokedAgentToken,
  TokenId,
} from "@bricole/protocol";
import { DurableObject } from "cloudflare:workers";
import { limitsOf } from "../../domain/limits";
import {
  claimFirstAdmin,
  createActor,
  findActor,
  linkAccess,
  listActors,
  named,
  setHostRole,
  setupClosed,
} from "./actors";
import {
  admitEntry,
  admitInvited,
  admitsEmail,
  readAdmission,
  removeAdmission,
  setAdmissionMode,
  type NoSuchAdmission,
} from "./admission";
import { actorForArtifactSession, startArtifactSession } from "./artifact-sessions";
import {
  consentArtifact,
  decideConsent,
  listAllConnections,
  listConnections,
  liveConnection,
  recordConnection,
  type ConsentArtifact,
  type LiveConnection,
  type NewConnection,
  type NotMember,
} from "./connections";
import { claimCliClient, cliClient, recordCliClient, type CliClientClaim } from "./cli-client";
import type { QuotaChange } from "./quota";
import {
  charge,
  chargeRun,
  deploymentQuota,
  deploymentRunsPerMinute,
  workspaceQuota,
  type WriteAdmission,
} from "./quota";
import { acceptCreate, type Creator } from "./create-keys";
import { issueEntryTicket, redeemEntryTicket } from "./entry-tickets";
import { listKnownArtifacts } from "./known-artifacts";
import {
  applyListing,
  applyResend,
  listArtifacts,
  removeMembership,
  searchArtifacts,
} from "./listing";
import { startOrganizationCredential, type OrganizationCredential } from "./organization";
import { defineProperty, getProperty, listProperties } from "./properties";
import { migrate } from "./migrate";
import {
  issuePublishCredential,
  livePublishCredential,
  type LivePublishCredential,
  type NewPublishCredential,
} from "./publish-credentials";
import type {
  Acting,
  ActorRecord,
  CredentialDigest,
  CredentialEnded,
  LastAdmin,
  CredentialProof,
  ListedDisplay,
  ListingRead,
  ListingRows,
  LiveProof,
  MembershipUpdate,
  NotPermitted,
  SetupClosed,
} from "./rpc";
import {
  disableActor,
  enableActor,
  revokeConnection,
  revokeConnections,
  type NoSuchConnection,
  type Revoker,
} from "./revocation";
import { actorForSession, endSession, startSession, verifiedSessionEmail } from "./sessions";
import { liveProofs } from "./stream-proofs";
import {
  actorForToken,
  issueToken,
  listTokens,
  revokeToken,
  type ActorDisabled,
  type NoSuchActor,
  type NoSuchToken,
  type SessionRequired,
} from "./tokens";

/**
 * The host's one identity directory, addressed by the name `directory`: actors and
 * whether they are disabled, Access links, service-agent tokens, connections, browser sessions, entry tickets and artifact sessions, minted
 * publish credentials, create-key
 * reservations, and the listing index of memberships and owners. It answers
 * who a credential belongs to; what that actor may do on an artifact is decided inside the
 * artifact object, on every request. Each method is one call into its own area's module, so later
 * slices fill an area without editing this class.
 */
export class DirectoryObject extends DurableObject<Env> {
  readonly #organizationIssuer: string | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // A promoted installation can already use the same issuer for its original OIDC users.
    this.#organizationIssuer =
      env.MANAGED_ORGANIZATION_ISSUER && !env.DIRECTORY.idFromName("directory").equals(ctx.id)
        ? env.MANAGED_ORGANIZATION_ISSUER
        : undefined;
    migrate(ctx.storage);
  }

  /** Creates an actor, as `by` acting with actors.manage. */
  createActor(
    label: string,
    hostRole: HostRole,
    by: Acting,
  ): Result<ActorRecord, CredentialEnded | NotPermitted> {
    return createActor(this.ctx.storage, label, hostRole, by);
  }

  /** Replaces the actor's host role, as `by` acting with actors.manage. */
  setHostRole(
    actor: ActorId,
    role: HostRole,
    by: Acting,
  ): Result<ActorListing, NoSuchActor | CredentialEnded | NotPermitted | LastAdmin> {
    return setHostRole(this.ctx.storage, actor, role, by, this.#organizationIssuer);
  }

  /** Whether the host has had an admin, which closes /setup for good. */
  setupClosed(): boolean {
    return setupClosed(this.ctx.storage);
  }

  /** Makes the actor of a live session the host's first admin, once. */
  claimFirstAdmin(
    actor: ActorId,
    session: CredentialDigest,
  ): Result<ActorRecord, CredentialEnded | SetupClosed> {
    return claimFirstAdmin(this.ctx.storage, actor, session);
  }

  actor(id: ActorId): ActorRecord | undefined {
    return findActor(this.ctx.storage, id);
  }

  /** The label and kind of each listed actor that exists: what co-grantees may see of them. */
  named(ids: readonly ActorId[]): NamedActor[] {
    return named(this.ctx.storage, ids);
  }

  /** Every actor, oldest first, so an admin can find one that Access created and grant it. */
  listActors(by: Acting): Result<ActorListing[], CredentialEnded | NotPermitted> {
    return listActors(this.ctx.storage, by);
  }

  linkAccess(
    issuer: string,
    subject: string,
    label: string,
    creator: boolean | "initial" = false,
    verifiedEmail?: string,
  ): ActorRecord {
    return linkAccess(this.ctx.storage, issuer, subject, label, creator, verifiedEmail);
  }

  /** The host's email admission mode and entries, as `by` acting with actors.manage. */
  readAdmission(by: Acting): Result<HostAdmission, CredentialEnded | NotPermitted> {
    return readAdmission(this.ctx.storage, by);
  }

  setAdmissionMode(
    mode: AdmissionMode,
    by: Acting,
  ): Result<AdmissionMode, CredentialEnded | NotPermitted> {
    return setAdmissionMode(this.ctx.storage, mode, by);
  }

  admitEntry(entry: AdmissionEntry, by: Acting) {
    return admitEntry(this.ctx.storage, entry, by);
  }

  removeAdmission(
    entry: AdmissionEntry,
    by: Acting,
  ): Result<Admission, NoSuchAdmission | CredentialEnded | NotPermitted> {
    return removeAdmission(this.ctx.storage, entry, by);
  }

  /** Admits an address an artifact's owner invited; the artifact object checked the owner. */
  admitInvited(email: string, owner: ActorId): void {
    admitInvited(this.ctx.storage, email, owner);
  }

  /** Whether `email` may ask for a sign-in code from `issuer`, CREATORS aside. */
  admitsEmail(issuer: string, email: string): boolean {
    return admitsEmail(this.ctx.storage, issuer, email);
  }

  issueToken(
    actor: ActorId,
    digest: CredentialDigest,
    by: Acting,
    managedGoogle: boolean,
  ): Result<
    { actor: ActorRecord; tokenId: TokenId },
    NoSuchActor | ActorDisabled | CredentialEnded | NotPermitted | SessionRequired
  > {
    return issueToken(this.ctx.storage, actor, digest, by, managedGoogle, this.#organizationIssuer);
  }

  actorForToken(
    digest: CredentialDigest,
  ): (ActorRecord & { readonly token: TokenId; readonly tokenEnd?: string }) | undefined {
    return actorForToken(this.ctx.storage, digest);
  }

  listTokens(
    actor: ActorId,
    by: Acting,
  ): Result<AgentTokenListing[], NoSuchActor | CredentialEnded | NotPermitted> {
    return listTokens(this.ctx.storage, actor, by);
  }

  revokeToken(
    actor: ActorId,
    token: TokenId,
    by: Acting,
  ): Result<RevokedAgentToken, NoSuchActor | NoSuchToken | CredentialEnded | NotPermitted> {
    return revokeToken(this.ctx.storage, actor, token, by);
  }

  startSession(
    actor: ActorId,
    digest: CredentialDigest,
    expiresAt: Date,
    verifiedEmail?: string,
    managedOwner = false,
  ): Result<ActorRecord, NoSuchActor | ActorDisabled> {
    return startSession(this.ctx.storage, actor, digest, expiresAt, verifiedEmail, managedOwner);
  }

  /** Starts a session or agent token the organization vouched for; false when refused. */
  startOrganizationCredential(input: OrganizationCredential): boolean {
    return startOrganizationCredential(this.ctx.storage, input, this.#organizationIssuer);
  }

  verifiedSessionEmail(actor: ActorId, digest: CredentialDigest): string | undefined {
    return verifiedSessionEmail(this.ctx.storage, actor, digest);
  }

  endSession(digest: CredentialDigest): void {
    endSession(this.ctx.storage, digest);
  }

  actorForSession(digest: CredentialDigest): ActorRecord | undefined {
    return actorForSession(this.ctx.storage, digest);
  }

  issueEntryTicket(
    ticket: Parameters<typeof issueEntryTicket>[1],
  ): ReturnType<typeof issueEntryTicket> {
    return issueEntryTicket(this.ctx.storage, ticket);
  }

  redeemEntryTicket(
    digest: CredentialDigest,
    artifact: ArtifactId,
  ): ReturnType<typeof redeemEntryTicket> {
    return redeemEntryTicket(this.ctx.storage, digest, artifact);
  }

  startArtifactSession(
    session: Parameters<typeof startArtifactSession>[1],
  ): ReturnType<typeof startArtifactSession> {
    return startArtifactSession(this.ctx.storage, session);
  }

  actorForArtifactSession(
    digest: CredentialDigest,
    artifact: ArtifactId,
  ): ReturnType<typeof actorForArtifactSession> {
    return actorForArtifactSession(this.ctx.storage, digest, artifact);
  }

  /** Which of an artifact's stream credentials are alive now: one call per delivery. */
  liveProofs(artifact: ArtifactId, proofs: readonly CredentialProof[]): LiveProof[] {
    return liveProofs(this.ctx.storage, artifact, proofs);
  }

  /** Accepts a create once its body has arrived, reserving its request key. */
  acceptCreate(by: Creator, requestKey: string | undefined, proposed: ArtifactId, bytes: number) {
    const quota =
      this.env.MANAGED_DOMAIN === undefined
        ? undefined
        : { defaults: deploymentQuota(this.env.MANAGED_MONTHLY_QUOTA), bytes };
    return acceptCreate(this.ctx.storage, by, requestKey, proposed, quota);
  }

  workspaceQuota(change?: QuotaChange | null) {
    if (!this.env.MANAGED_DOMAIN) throw new Error("Only managed hosts have quotas");
    return workspaceQuota(
      this.ctx.storage,
      deploymentQuota(this.env.MANAGED_MONTHLY_QUOTA),
      change,
    );
  }

  admitWrite(admission: WriteAdmission) {
    if (!this.env.MANAGED_DOMAIN) throw new Error("Only managed hosts have quotas");
    const { storage } = this.ctx;
    const defaults = deploymentQuota(this.env.MANAGED_MONTHLY_QUOTA);
    return storage.transactionSync(() => charge(storage.kv, defaults, admission));
  }

  /** Spends one app run from the month and the minute together, or neither. */
  admitRun() {
    if (!this.env.MANAGED_DOMAIN) throw new Error("Only managed hosts have quotas");
    const { storage } = this.ctx;
    const defaults = deploymentQuota(this.env.MANAGED_MONTHLY_QUOTA);
    const perMinute = deploymentRunsPerMinute(this.env.MANAGED_APP_RUNS_PER_MINUTE);
    return storage.transactionSync(() => chargeRun(storage.kv, defaults, perMinute));
  }

  getProperty(key: string) {
    return getProperty(this.ctx.storage.sql, key);
  }
  listProperties(actor: ActorId) {
    return listProperties(this.ctx.storage.sql, actor);
  }
  defineProperty(definition: Parameters<typeof defineProperty>[1], by: Acting) {
    return defineProperty(this.ctx.storage, definition, by);
  }

  applyListing(display: ListedDisplay, memberships: readonly MembershipUpdate[]): void {
    applyListing(this.ctx.storage, display, memberships);
  }

  /** A backfill's resend, as `by` acting with host.maintain, checked in the write's transaction. */
  applyResend(
    display: ListedDisplay,
    memberships: readonly MembershipUpdate[],
    by: Acting,
  ): Result<void, CredentialEnded | NotPermitted> {
    return applyResend(this.ctx.storage, display, memberships, by);
  }

  hideDeletedArtifact(artifact: ArtifactId): void {
    const { storage } = this.ctx;
    storage.transactionSync(() => {
      storage.sql.exec("INSERT OR IGNORE INTO deleted_artifacts (id) VALUES (?)", artifact);
      storage.sql.exec("UPDATE memberships SET role = NULL WHERE artifact = ?", artifact);
      storage.sql.exec(clearProperties, artifact);
      storage.sql.exec(clearListingGrants, artifact);
    });
  }

  /** Every artifact the directory has known, deleted ones included, in ID order (host.maintain). */
  listKnownArtifacts(by: Acting, after: ArtifactId | undefined, count: number) {
    return listKnownArtifacts(this.ctx.storage, by, after, count);
  }

  removeMembership(artifact: ArtifactId, actor: ActorId, seq: number, at: string): void {
    removeMembership(this.ctx.storage, artifact, actor, seq, at);
  }

  searchArtifacts(actor: ActorId, title: string, after: ListingRead["after"], count: number) {
    return searchArtifacts(this.ctx.storage, actor, title, after, count);
  }

  listArtifacts(actor: ActorId, reads: readonly ListingRead[]): ListingRows[] {
    return listArtifacts(this.ctx.storage, actor, reads);
  }

  /**
   * `actor`'s listing as the page of `from` may read it: refused unless `actor` is a
   * member of `from` and a grant allows the page, then only within the grant's scope, never `from`.
   */
  listForPage(
    actor: ActorId,
    from: ArtifactId,
    reads: readonly ListingRead[],
    served: readonly string[] | null,
  ) {
    return listForPage(this.ctx.storage, actor, from, reads, served);
  }

  /** What the bar above `artifact`'s page shows `actor` of its listing request and grant. */
  listingAccess(of: Parameters<typeof listingAccess>[1]) {
    return listingAccess(this.ctx.storage.sql, of);
  }

  /** The grants on `actor`'s settings: its own, and the host's on artifacts it is a member of. */
  listingGrantsOf(of: Parameters<typeof listingGrantsOf>[1]) {
    return listingGrantsOf(this.ctx.storage.sql, of);
  }

  /** The viewer's Allow on a page's bar, for everyone with `everyone` (listing.grant). */
  allowListing(viewer: Viewer, artifact: ArtifactId, scope: readonly string[], everyone: boolean) {
    return allowListing(this.ctx.storage, viewer, artifact, scope, everyone);
  }

  /** The viewer's Stop allowing, of the host's grant with `everyone` (listing.grant). */
  revokeListing(viewer: Viewer, artifact: ArtifactId, everyone: boolean) {
    return revokeListing(this.ctx.storage, viewer, artifact, everyone);
  }

  listHostListingGrants(by: Acting) {
    return listHostListingGrants(this.ctx.storage, by);
  }

  setHostListingGrant(artifact: ArtifactId, by: Acting, served: readonly string[] | null) {
    return setHostListingGrant(this.ctx.storage, artifact, by, served);
  }

  removeHostListingGrant(artifact: ArtifactId, by: Acting) {
    return removeHostListingGrant(this.ctx.storage, artifact, by);
  }

  /** Records a person's consent to an app as a new connection. */
  recordConnection(
    connection: NewConnection,
  ): Result<ConnectionId, NoSuchActor | ActorDisabled | CredentialEnded | NotMember> {
    return recordConnection(this.ctx.storage, connection, this.#organizationIssuer);
  }

  /** The person's live connections, for their own Connected agents page. */
  listConnections(actor: ActorId): ConnectionListing[] {
    return listConnections(
      this.ctx.storage,
      actor,
      limitsOf(this.env).lifetimes.oauthRefreshIdleSeconds,
    );
  }

  /** Every connection the actor ever had, revoked ones included: the admin's audit view. */
  listAllConnections(
    actor: ActorId,
    by: Acting,
  ): Result<ConnectionListing[], NoSuchActor | CredentialEnded | NotPermitted> {
    return listAllConnections(this.ctx.storage, actor, by);
  }

  /** Revokes one of the actor's connections, by the person's live session or an admin. */
  revokeConnection(
    actor: ActorId,
    connection: ConnectionId,
    by: Revoker,
  ): Result<ConnectionListing, NoSuchActor | CredentialEnded | NotPermitted | NoSuchConnection> {
    return revokeConnection(this.ctx.storage, actor, connection, by);
  }

  /** Revokes every connection the actor still has, answering the ones revoked now. */
  revokeConnections(
    actor: ActorId,
    by: Revoker,
  ): Result<ConnectionListing[], NoSuchActor | CredentialEnded | NotPermitted> {
    return revokeConnections(this.ctx.storage, actor, by);
  }

  /** Offboards the actor: every credential stops, and nothing new starts until it is enabled. */
  disableActor(
    actor: ActorId,
    by: Acting,
  ): Result<DisabledActor, NoSuchActor | CredentialEnded | NotPermitted | LastAdmin> {
    return disableActor(this.ctx.storage, actor, by);
  }

  /** Lets a disabled actor sign in again; nothing the disable revoked comes back. */
  enableActor(
    actor: ActorId,
    by: Acting,
  ): Result<ActorListing, NoSuchActor | CredentialEnded | NotPermitted> {
    return enableActor(this.ctx.storage, actor, by);
  }

  /** The connection's person and scopes while it works at `resource`; asked on every delegated use. */
  liveConnection(id: ConnectionId, actor: ActorId, resource: string): LiveConnection | undefined {
    return liveConnection(this.ctx.storage, id, actor, resource);
  }

  /** Records a minted publish credential's digest and answers its expiry. */
  issuePublishCredential(credential: NewPublishCredential): Result<string, CredentialEnded> {
    return issuePublishCredential(
      this.ctx.storage,
      credential,
      limitsOf(this.env).lifetimes.publishCredentialSeconds * 1000,
    );
  }

  /** The publish credential's person, scopes and connection while it works on `artifact`; asked on every use. */
  livePublishCredential(
    digest: CredentialDigest,
    artifact: ArtifactId,
  ): LivePublishCredential | undefined {
    return livePublishCredential(this.ctx.storage, digest, artifact);
  }

  /** An artifact's title and owners, as a consent page names it to `viewer`, who must hold a role there. */
  consentArtifact(
    artifact: ArtifactId,
    viewer: ActorId,
    admitted = false,
  ): ConsentArtifact | undefined {
    return consentArtifact(this.ctx.storage, artifact, viewer, admitted);
  }

  /** The host's own CLI client ID, or undefined until the first `GET /oauth/cli` recorded one. */
  cliClient(): string | undefined {
    return cliClient(this.ctx.storage);
  }

  /** The CLI client's ID, or the lease that makes the caller the one request to create it. */
  claimCliClient(): CliClientClaim {
    return claimCliClient(this.ctx.storage);
  }

  /** Records the CLI client created under `lease`; undefined when the lease was taken over. */
  recordCliClient(lease: string, clientId: string): string | undefined {
    return recordCliClient(this.ctx.storage, lease, clientId);
  }

  /** The one decision on a consent handle, by its digest: true for the first answer only. */
  decideConsent(digest: CredentialDigest): boolean {
    return decideConsent(this.ctx.storage, digest);
  }
}
