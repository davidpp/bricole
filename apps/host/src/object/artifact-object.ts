import {
  uploadBlobPart,
  type UploadBlobPartInput,
  type UploadBlobPartResult,
} from "./operations/blob-part";
import { second } from "@bricole/protocol/constants";
import {
  pendingInvitations,
  offerInvitation,
  cancelInvitation,
  recipientInvitation,
  claimInvitation,
  invitationPending,
  type InviteRole,
} from "./operations/invitations";
import type { ActorId, PageErrorReport } from "@bricole/protocol";
import { DurableObject } from "cloudflare:workers";
import { limitsOf } from "../domain/limits";
import { publicWebsites } from "../domain/public-websites";
import { decideServe } from "../domain/serve";
import { facetRuntime } from "../runtime/facets";
import type { DueWork, ObjectContext } from "./context";
import { deliverListing, hasPendingDelivery, resendListing, type ResendResult } from "./deliver";
import { artifactEnvironment, directory } from "../hosting/scope";
import type { Acting } from "./directory/rpc";
import { accept, expireStreams, notify, onClose, onMessage, publish as publishLive } from "./live";
import { listPresence, type ListPresenceResult } from "./live/presence";
import {
  readPreview,
  serveAsset,
  servePinned,
  type ReadPreviewResult,
  type ServePinnedInput,
} from "./operations/assets";
import {
  cleanUnlistedBlobs,
  readBlob,
  uploadBlob,
  type ReadBlobInput,
  type ReadBlobResult,
  type UploadBlobInput,
  type UploadBlobResult,
} from "./operations/blob";
import {
  comment,
  listComments,
  resolveComment,
  type CommentInput,
  type CommentResult,
  type ListCommentsInput,
  type ListCommentsResult,
  type ResolveCommentInput,
  type ResolveCommentResult,
} from "./operations/comments";
import { create, type CreateInput, type CreateResult } from "./operations/create";
import {
  deleteArtifact,
  deletionForOwner,
  deletionState,
  deliverDeletion,
} from "./operations/deletion";
import { discover, type DiscoverInput, type DiscoverResult } from "./operations/discover";
import { listEvents, type ListEventsInput, type ListEventsResult } from "./operations/event-log";
import { publishEvent, type PublishEventInput, type PublishEventResult } from "./operations/events";
import {
  grant,
  removeGrant,
  retryRemovals,
  type GrantInput,
  type GrantResult,
  type RemoveGrantInput,
  type RemoveGrantResult,
} from "./operations/grants";
import {
  inspectStorage,
  readRows,
  type InspectStorageInput,
  type InspectStorageResult,
  type ReadRowsInput,
  type ReadRowsResult,
} from "./operations/inspect";
import { readLogs, type ReadLogsInput, type ReadLogsResult } from "./operations/logs";
import { reportPageError, type ReportPageErrorResult } from "./operations/page-errors";
import { listPeople, type ListPeopleInput, type ListPeopleResult } from "./operations/people";
import {
  mintPublishCredential,
  type MintPublishCredentialInput,
  type MintPublishCredentialResult,
} from "./operations/publish-credential";
import { publish, type PublishInput, type PublishResult } from "./operations/publish";
import { hasPendingHistory, reconcileHistory } from "./operations/stored-history";
import {
  listingAsked,
  read,
  readListing,
  readRevision,
  type ReadInput,
  type ReadListingResult,
  type ReadResult,
  type ReadRevisionInput,
  type ReadRevisionResult,
} from "./operations/read";
import {
  serveServer,
  serveTool,
  type CallToolInput,
  type CallToolResult,
} from "./operations/serve";
import { readHead } from "./operations/stored";
import { readServable } from "./operations/stored-bundles";
import { noGrant, refuseWithoutGrant } from "./operations/stored-origin";
import {
  decideToolCall,
  listTools,
  readSkill,
  type DecideToolInput,
  type DecideToolResult,
  type ListToolsInput,
  type ListToolsResult,
  type ReadSkillResult,
} from "./operations/tools";
import { setProperty } from "./operations/properties";
import { getWebsite, setWebsite, serveWebsite } from "./operations/website";
import {
  enterVisit,
  exchangeLink,
  getShareLink,
  mintVisitTicket,
  resetShareLink,
  setLinkPassword,
  setShareLink,
  sweepShareLink,
  visitEnds,
  type ExchangeInput,
  type SetShareLinkInput,
} from "./operations/share-link";
import type { Digest, ReleaseChannel, Revision, WorkspaceAccess } from "@bricole/protocol";
import {
  baseBytes,
  listReleases,
  offerBase,
  releaseTarget,
  setRelease,
} from "./operations/releases";
import { getWorkspaceAccess, setWorkspaceAccess } from "./operations/workspace-access";
import { settleBase } from "./operations/stored-advance";
import { basePending, basePendingResponse } from "./operations/stored-origin";
import type { ActorCaller, Caller } from "./rpc";
import { hasSchema, migrate } from "./storage/migrate";
import { retryMs, startupAlarm } from "./wake";

const notFound = { ok: false, error: { error: "not-found" } } as const;

/**
 * One instance per Bricole artifact, in its own host: the supervisor of its
 * bundle store, revisions, publish, migration history, grants, comments, logs and event streams.
 * Every method takes a caller the edge resolved, and each is one call into its own
 * operation, which checks that caller's current grant inside itself. Expected failures come back
 * as `Result`; a throw is a bug.
 */
export class ArtifactObject extends DurableObject<Env> {
  // False until create runs: an object for an unknown ID answers not-found and writes nothing.
  #created: boolean;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#created = hasSchema(ctx.storage.sql);
    if (!this.#created) return;
    this.env = artifactEnvironment(env, ctx, undefined, () => readHead(ctx.storage.sql)?.id);
    migrate(ctx.storage);
    // Updates and migration claims left pending by a lost alarm are retried when the object starts.
    const lifecycle = deletionState(ctx.storage.sql);
    if (
      lifecycle === "pending" ||
      (lifecycle === "active" &&
        (hasPendingDelivery(ctx.storage) || hasPendingHistory(ctx.storage.sql)))
    )
      void ctx.blockConcurrencyWhile(async () => {
        const at = startupAlarm(await ctx.storage.getAlarm(), Date.now());
        if (at !== undefined) await ctx.storage.setAlarm(at);
      });
  }

  #context(): ObjectContext {
    // The stream holder's functions take this same context, so they reach the sockets in the
    // state and the directory for each delivery's credential check.
    const context: ObjectContext = {
      state: this.ctx,
      storage: this.ctx.storage,
      runtime: facetRuntime(this.ctx, this.env, (channel, event) =>
        publishLive(context, channel, event),
      ),
      directory: directory(this.env),
      notify: (event) => notify(context, event),
      publish: (channel, event) => publishLive(context, channel, event),
      wake: () => this.ctx.storage.setAlarm(Date.now()),
      env: this.env,
    };
    return context;
  }

  /** Runs `run` on an object create has laid; one never created answers `missing`. */
  async #ifCreated<T, M>(
    missing: M,
    run: (context: ObjectContext) => T | Promise<T>,
  ): Promise<T | M> {
    return this.#created ? run(this.#context()) : missing;
  }

  /** The common case: an operation whose never-created answer is not-found. */
  #call<T>(run: (context: ObjectContext) => T | Promise<T>) {
    return this.#ifCreated(notFound, run);
  }

  /** The only method that may run on an object never created: it lays the schema first. */
  async create(caller: ActorCaller, input: CreateInput): Promise<CreateResult> {
    this.env = artifactEnvironment(this.env, this.ctx, input.id);
    migrate(this.ctx.storage);
    this.#created = true;
    return create(this.#context(), caller, input);
  }

  deletionForOwner(actor: ActorId) {
    return this.#ifCreated(undefined, (context) => deletionForOwner(context.storage.sql, actor));
  }

  async softDelete(actor: ActorId): Promise<"deleted" | "pending" | "not-found" | "forbidden"> {
    return this.#ifCreated("not-found" as const, (context) => deleteArtifact(context, actor));
  }

  async setProperty(
    caller: ActorCaller,
    definition: Parameters<typeof setProperty>[2],
    change: Parameters<typeof setProperty>[3],
  ) {
    return this.#call(async (context) => {
      const result = setProperty(context.storage, caller, definition, change);
      if (result.ok) await this.ctx.storage.setAlarm(Date.now());
      return result;
    });
  }

  getWebsite(caller: ActorCaller) {
    return this.#call((context) => getWebsite(context.storage.sql, caller));
  }

  setWebsite(caller: ActorCaller, revision: Revision | null) {
    return this.#call((context) =>
      setWebsite(
        context.storage,
        caller,
        revision,
        publicWebsites(context.env.MANAGED_PUBLIC_WEBSITES) === true,
      ),
    );
  }

  serveWebsite(request: Request) {
    return this.#ifCreated(
      new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } }),
      (context) => serveWebsite(context, request),
    );
  }

  getWorkspaceAccess(caller: ActorCaller) {
    return this.#call((context) => getWorkspaceAccess(context.storage.sql, caller));
  }

  setWorkspaceAccess(caller: ActorCaller, access: WorkspaceAccess) {
    return this.#call((context) => setWorkspaceAccess(context, caller, access));
  }

  getShareLink(caller: ActorCaller) {
    return this.#call((context) => getShareLink(context.storage.sql, caller));
  }

  setShareLink(caller: ActorCaller, input: SetShareLinkInput) {
    return this.#call((context) =>
      setShareLink(context.storage, caller, input, limitsOf(context.env).lifetimes),
    );
  }

  resetShareLink(caller: ActorCaller) {
    return this.#call((context) => resetShareLink(context.storage, caller));
  }

  setLinkPassword(caller: ActorCaller, password: string | null) {
    return this.#call((context) => setLinkPassword(context.storage, caller, password));
  }

  /**
   * A browser's exchange of the link's secret, and password, for an anonymous visit.
   * It sets the sweep's alarm for each row it writes.
   */
  exchangeLink(input: ExchangeInput) {
    return this.#call((context) => exchangeLink(context.storage, input, limitsOf(context.env)));
  }

  /** When the visit a host-origin cookie names ends, while it is live. */
  visitEnds(visit: string) {
    return this.#ifCreated(undefined, (context) => visitEnds(context.storage.sql, visit));
  }

  mintVisitTicket(visit: string, ticket: string) {
    return this.#ifCreated(false, (context) => mintVisitTicket(context.storage, visit, ticket));
  }

  enterVisit(ticket: string, origin: string, presented: string | undefined) {
    return this.#call((context) => enterVisit(context.storage, ticket, origin, presented));
  }

  async read(caller: ActorCaller, input: ReadInput): Promise<ReadResult> {
    return this.#call((context) => read(context, caller, input));
  }

  /** The listing the head asks for as it serves, for the Allow form. */
  async readListing(caller: ActorCaller): Promise<ReadListingResult> {
    return this.#call((context) => readListing(context, caller));
  }

  /** The same for an admin's host-wide grant, which the edge gates first; undefined if never created. */
  listingAsked() {
    return this.#ifCreated(undefined, (context) => listingAsked(context.storage.sql));
  }

  async readRevision(caller: ActorCaller, input: ReadRevisionInput): Promise<ReadRevisionResult> {
    return this.#call((context) => readRevision(context, caller, input));
  }

  async uploadBlob(caller: ActorCaller, input: UploadBlobInput): Promise<UploadBlobResult> {
    return this.#call((context) => uploadBlob(context, caller, input));
  }

  async uploadBlobPart(
    caller: ActorCaller,
    input: UploadBlobPartInput,
  ): Promise<UploadBlobPartResult> {
    return this.#call((context) => uploadBlobPart(context, caller, input));
  }

  async readBlob(caller: ActorCaller, input: ReadBlobInput): Promise<ReadBlobResult> {
    return this.#call((context) => readBlob(context, caller, input));
  }

  async readPreview(caller: ActorCaller): Promise<ReadPreviewResult> {
    return this.#call((context) => readPreview(context, caller));
  }

  async publish(caller: ActorCaller, input: PublishInput): Promise<PublishResult> {
    return this.#call((context) => publish(context, caller, input));
  }

  async mintPublishCredential(
    caller: ActorCaller,
    input: MintPublishCredentialInput,
  ): Promise<MintPublishCredentialResult> {
    return this.#call((context) => mintPublishCredential(context, caller, input));
  }

  async discover(caller: Caller, input: DiscoverInput): Promise<DiscoverResult> {
    return this.#call(async (context) => {
      if (input.settle) await this.#settleFor(context, caller);
      return discover(context, caller, input);
    });
  }

  /**
   * Moves a based head to the base revision it should serve, as serveApp does, for a caller the
   * artifact is shared with, so the tools listed and decided are the ones a call runs.
   */
  async #settleFor(context: ObjectContext, caller: Caller): Promise<void> {
    if (refuseWithoutGrant(context.storage.sql, caller) === undefined) await settleBase(context);
  }

  async listPeople(caller: ActorCaller, input: ListPeopleInput): Promise<ListPeopleResult> {
    return this.#call((context) => listPeople(context, caller, input));
  }

  pendingInvitations(owner: ActorId) {
    return this.#ifCreated(undefined, (context) => pendingInvitations(context.storage.sql, owner));
  }

  /**
   * Records the owner's invitation and, when it is to be sent, admits its address to email
   * sign-in before the caller mails it, so the recipient can sign in to accept.
   */
  async offerInvitation(owner: ActorId, email: string, role: InviteRole, pendingId?: string) {
    const outcome = await this.#ifCreated("missing" as const, (context) =>
      offerInvitation(
        context.storage,
        owner,
        email,
        role,
        limitsOf(context.env).lifetimes.invitationSeconds * second,
        pendingId,
      ),
    );
    if (outcome === "send") await directory(this.env).admitInvited(email, owner);
    return outcome;
  }

  cancelInvitation(owner: ActorId, id: string) {
    return this.#ifCreated("missing" as const, (context) =>
      cancelInvitation(context.storage, owner, id),
    );
  }

  invitationPending(email: string) {
    return this.#ifCreated(false, (context) => invitationPending(context.storage.sql, email));
  }

  recipientInvitation(email: string) {
    return this.#ifCreated(undefined, (context) => recipientInvitation(context.storage.sql, email));
  }

  async claimInvitation(actor: ActorId, email: string, id: string) {
    return this.#ifCreated(false, (context) => claimInvitation(context, actor, email, id));
  }

  async grant(caller: ActorCaller, input: GrantInput): Promise<GrantResult> {
    return this.#call((context) => grant(context, caller, input));
  }

  async removeGrant(caller: ActorCaller, input: RemoveGrantInput): Promise<RemoveGrantResult> {
    return this.#call((context) => removeGrant(context, caller, input));
  }

  async comment(caller: ActorCaller, input: CommentInput): Promise<CommentResult> {
    return this.#call((context) => comment(context, caller, input));
  }

  async listComments(caller: ActorCaller, input: ListCommentsInput): Promise<ListCommentsResult> {
    return this.#call((context) => listComments(context, caller, input));
  }

  async listEvents(caller: ActorCaller, input: ListEventsInput): Promise<ListEventsResult> {
    return this.#call((context) => listEvents(context, caller, input));
  }

  async resolveComment(
    caller: ActorCaller,
    input: ResolveCommentInput,
  ): Promise<ResolveCommentResult> {
    return this.#call((context) => resolveComment(context, caller, input));
  }

  async publishEvent(caller: ActorCaller, input: PublishEventInput): Promise<PublishEventResult> {
    return this.#call((context) => publishEvent(context, caller, input));
  }

  async listPresence(caller: ActorCaller): Promise<ListPresenceResult> {
    return this.#call((context) => listPresence(context, caller));
  }

  async inspectStorage(
    caller: ActorCaller,
    input: InspectStorageInput,
  ): Promise<InspectStorageResult> {
    return this.#call((context) => inspectStorage(context, caller, input));
  }

  async readRows(caller: ActorCaller, input: ReadRowsInput): Promise<ReadRowsResult> {
    return this.#call((context) => readRows(context, caller, input));
  }

  async readLogs(caller: ActorCaller, input: ReadLogsInput): Promise<ReadLogsResult> {
    return this.#call((context) => readLogs(context, caller, input));
  }

  /** A page's uncaught error, from the browser SDK on the artifact's origin. */
  async reportPageError(
    caller: ActorCaller,
    input: PageErrorReport,
  ): Promise<ReportPageErrorResult> {
    return this.#call((context) => reportPageError(context, caller, input));
  }

  /** The head's tool registry as this caller may see it. */
  async listTools(caller: ActorCaller, input: ListToolsInput): Promise<ListToolsResult> {
    return this.#call(async (context) => {
      await this.#settleFor(context, caller);
      return listTools(context, caller, input);
    });
  }

  /** The head's skill file and its bytes, for the artifact's own MCP surface. */
  async readSkill(caller: ActorCaller): Promise<ReadSkillResult> {
    return this.#call((context) => readSkill(context, caller));
  }

  /** Whether a tools/call would pass, decided without entering app code. */
  async decideTool(caller: ActorCaller, input: DecideToolInput): Promise<DecideToolResult> {
    return this.#call(async (context) => {
      await this.#settleFor(context, caller);
      return decideToolCall(context, caller, input);
    });
  }

  async callTool(caller: ActorCaller, input: CallToolInput): Promise<CallToolResult> {
    return this.#call(async (context) => {
      await settleBase(context);
      return serveTool(context, caller, input);
    });
  }

  /** Points a release channel at one of this artifact's revisions, or removes it. */
  setRelease(caller: ActorCaller, channel: ReleaseChannel, revision: Revision | null) {
    return this.#call((context) => setRelease(context, caller, channel, revision));
  }

  listReleases(caller: ActorCaller) {
    return this.#call((context) => listReleases(context, caller));
  }

  /**
   * An instance resolving its base here: as `caller` at create and publish, who must hold
   * artifact.base, or as the platform for a lazy move with none. Only another
   * artifact's object calls these three.
   */
  offerBase(
    caller: ActorCaller | undefined,
    ref: { readonly revision?: Revision; readonly channel?: ReleaseChannel },
  ) {
    return this.#call((context) => offerBase(context.storage.sql, caller, ref));
  }

  releaseTarget(channel: ReleaseChannel) {
    return this.#ifCreated(undefined, (context) => releaseTarget(context.storage.sql, channel));
  }

  baseBytes(revision: Revision, digests: readonly Digest[]) {
    return this.#ifCreated([], (context) => baseBytes(context.storage.sql, revision, digests));
  }

  /**
   * One request on the artifact's origin. The one method that composes: the caller's grant first,
   * before the path is looked at, so a caller without one gets the same refusal for every path;
   * then domain/serve.ts says whether the head answers it with an asset, its server code, its
   * fallback or 404, and the asset store or the runtime answers, each checking the grant again.
   */
  async serveApp(caller: Caller, request: Request): Promise<Response> {
    return this.#ifCreated(noGrant(), async (context) => {
      const { sql } = context.storage;
      const refusal = refuseWithoutGrant(sql, caller);
      if (refusal !== undefined) return refusal;
      // A based head first moves to the base revision it should serve, and every request waits
      // behind that one move.
      await settleBase(context);
      const stillRefused = refuseWithoutGrant(sql, caller);
      if (stillRefused !== undefined) return stillRefused;
      if (basePending(sql)) return basePendingResponse();
      const head = readServable(sql);
      if (head === undefined) return new Response(null, { status: 404 });
      const decision = decideServe(head, request.method, new URL(request.url).pathname);
      switch (decision.kind) {
        case "asset":
        case "fallback":
          return serveAsset(context, caller, { path: decision.path, request });
        case "server":
          return serveServer(context, caller, { request });
        case "not-found":
          return new Response(null, { status: 404 });
      }
    });
  }

  /** An asset of an earlier revision, inert, for the shell's "Open revision n". */
  async servePinned(caller: ActorCaller, input: ServePinnedInput): Promise<Response> {
    return this.#ifCreated(noGrant(), (context) => servePinned(context, caller, input));
  }

  /**
   * A subscriber's WebSocket upgrade, the one request that reaches the object through fetch rather
   * than RPC. The edge has judged the credential against the route and names the caller on the
   * request; object/live decides the rest.
   */
  override async fetch(request: Request): Promise<Response> {
    return this.#ifCreated(new Response(null, { status: 404 }), (context) =>
      accept(context, request),
    );
  }

  /**
   * Sends the directory this artifact's whole listing state now, for a backfill. It releases
   * nothing about the artifact but how many memberships it sent, and writes only the derived
   * index, which the directory lets `by` do only while it holds host.maintain.
   */
  async resendListing(by: Acting): Promise<ResendResult> {
    return this.#call(async (context): Promise<ResendResult> => {
      if (deletionState(context.storage.sql) !== "active") return notFound;
      const sent = await resendListing(context.storage, context.directory, by);
      if (sent === undefined) return notFound;
      return sent.ok ? { ok: true, value: { memberships: sent.value } } : sent;
    });
  }

  /**
   * Runs each area's due work and sets the alarm for the earliest next time any asks for. The
   * create, grant or publish that recorded the work never waits on it.
   */
  override async alarm(): Promise<void> {
    if (!this.#created) return;
    const context = this.#context();
    if (deletionState(context.storage.sql) !== "active") {
      if (!(await deliverDeletion(context))) await this.ctx.storage.setAlarm(Date.now() + retryMs);
      return;
    }
    let next: number | undefined;
    for (const [name, work] of dueWork) {
      let at: number | undefined;
      try {
        at = await work(context);
      } catch (error) {
        console.error(`${name} failed; retrying`, error);
        at = Date.now() + retryMs;
      }
      if (at !== undefined) next = next === undefined ? at : Math.min(next, at);
    }
    // A grant, publish or delete during the run may have woken the alarm meanwhile: keep the earlier.
    const meanwhile = await this.ctx.storage.getAlarm();
    if (next !== undefined && (meanwhile === null || next < meanwhile))
      await this.ctx.storage.setAlarm(next);
  }

  override async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await this.#ifCreated(undefined, (context) => onMessage(context, socket, message));
  }

  override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    await onClose(this.#context(), socket, code, reason);
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    await onClose(this.#context(), socket);
  }
}

/** Delivers the head and pending membership updates to the directory's listing index, then again at once while a backlog remains. */
const deliverDue: DueWork = async (context) =>
  (await deliverListing(context.storage, context.directory)) ? Date.now() : undefined;

/** Every area's due work, by name for the log. */
const dueWork: readonly (readonly [string, DueWork])[] = [
  ["listing delivery", deliverDue],
  ["history reconciliation", reconcileHistory],
  ["grant-removal retry", retryRemovals],
  ["stream expiry", expireStreams],
  ["unlisted-blob cleanup", cleanUnlistedBlobs],
  ["share-link sweep", sweepShareLink],
];
