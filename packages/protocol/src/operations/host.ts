import { maxEmailChars } from "../constants";
import { z } from "zod";
import {
  Actor,
  ActorLabel,
  ActorListing,
  AgentTokenListing,
  ConnectionListing,
  DisabledActor,
  HostRole,
  RevokedAgentToken,
} from "../actors";
import { ActorId, AgentToken, ArtifactId, ConnectionId, TokenId } from "../ids";
import { ListingBackfillRequest } from "../listing";
import { PropertyFilters } from "../properties";
import { define } from "./definition";

// The host operations: provisioning people and credentials, gated by host actions, so they
// reach HTTP, MCP and describe like every other, attributed to the actor who called them.

// POST /api/host/actors. hostRole defaults to member only when it is absent.
export const CreateActorBody = z.object({
  label: ActorLabel,
  hostRole: HostRole.default("member"),
});
export type CreateActorBody = z.infer<typeof CreateActorBody>;

// PUT /api/host/actors/{actor}/role.
export const SetHostRoleRequest = z.object({ role: HostRole });
export type SetHostRoleRequest = z.infer<typeof SetHostRoleRequest>;

// What issuing a token answers: the secret once, and the tok_ ID that names it after.
export const IssuedToken = z.object({ actor: Actor, token: AgentToken, tokenId: TokenId });
export type IssuedToken = z.infer<typeof IssuedToken>;

// What a listing backfill answers, each artifact in exactly one list.
export const ListingBackfillReport = z.object({
  delivered: z.array(ArtifactId).readonly(),
  memberships: z.number().int().nonnegative(),
  notFound: z.array(ArtifactId).readonly(),
  failed: z.array(ArtifactId).readonly(),
});
export type ListingBackfillReport = z.infer<typeof ListingBackfillReport>;

// A grant for everyone on the host to let a page list their artifacts: `scope` is the
// canonical filters it lists within, [] for the whole listing. title is null unless the caller holds
// a role on the artifact, so granting never names one it cannot open. grantedBy is null for the
// operator.
export const ListingGrant = z.object({
  artifact: ArtifactId,
  title: z.string().nullable(),
  scope: PropertyFilters,
  grantedBy: ActorId.nullable(),
  grantedAt: z.iso.datetime(),
});
export type ListingGrant = z.infer<typeof ListingGrant>;

// The host's email admission: under invite, only the addresses listed here, those at a listed
// @domain, and a few others the sign-in route knows request a code; under open, anyone. An entry is
// one lowercase address or "@" and a domain, which admits every address at exactly that domain.
export const AdmissionMode = z.enum(["invite", "open"]);
export type AdmissionMode = z.infer<typeof AdmissionMode>;

// Checked after trimming and lowercasing, with the same z.email() the identity Worker checks an
// address with, so no entry admits an address that could never be sent a code. A domain is checked
// as the domain of such an address.
export const AdmissionEntry = z
  .string()
  .trim()
  .toLowerCase()
  .max(maxEmailChars, `an entry is at most ${maxEmailChars} characters`)
  .refine(
    (entry) => z.email().safeParse(entry.startsWith("@") ? `a${entry}` : entry).success,
    'an entry is one address, such as "sam@example.com", or "@" and a domain, such as "@example.com"',
  );
export type AdmissionEntry = z.infer<typeof AdmissionEntry>;

// One admitted entry. addedBy is the actor who added it, by hand or by sending an artifact
// invitation, and null for the operator.
export const Admission = z.object({
  entry: AdmissionEntry,
  addedBy: ActorId.nullable(),
  addedAt: z.iso.datetime(),
});
export type Admission = z.infer<typeof Admission>;

// GET /api/host/admission: the mode and every entry, oldest first.
export const HostAdmission = z.object({ mode: AdmissionMode, entries: z.array(Admission) });
export type HostAdmission = z.infer<typeof HostAdmission>;

// PUT /api/host/admission/mode.
export const SetAdmissionModeRequest = z.object({ mode: AdmissionMode });
export type SetAdmissionModeRequest = z.infer<typeof SetAdmissionModeRequest>;

// POST /api/host/admission/entries.
export const AdmitEmailRequest = z.object({ entry: AdmissionEntry });
export type AdmitEmailRequest = z.infer<typeof AdmitEmailRequest>;

const actor = z.object({ actor: ActorId });
const refusals = [
  "unauthenticated",
  "insufficient_scope",
  "forbidden",
  "invalid-request",
  "unavailable",
] as const;
const writeRefusals = [...refusals, "csrf"] as const;
const json = <S extends z.ZodType>(schema: S) => ({ kind: "json", schema }) as const;
const actorsManage = { kind: "host", action: "actors.manage" } as const;
const credentialsManage = { kind: "host", action: "credentials.manage" } as const;

const who =
  "Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.";

export const listActors = define({
  name: "listActors",
  tool: "list_actors",
  gate: actorsManage,
  scope: null,
  http: { method: "GET", path: "/api/host/actors" },
  input: {},
  responses: [
    {
      when: "every actor",
      status: 200,
      body: json(z.object({ actors: z.array(ActorListing) })),
    },
  ],
  errors: [...refusals],
  description: `List every actor on this host, oldest first: {id, label, canCreate, hostRole, accessLinked, createdAt, disabledAt}. This is how to find the act_ ID a first sign-in created. No token or digest is listed. ${who}`,
});

export const createActor = define({
  name: "createActor",
  tool: "create_actor",
  gate: actorsManage,
  scope: null,
  http: { method: "POST", path: "/api/host/actors" },
  input: { body: CreateActorBody },
  responses: [{ when: "created", status: 201, body: json(z.object({ actor: Actor })) }],
  errors: [...writeRefusals],
  description: `Create an actor with a label and a host role, member unless you name creator or admin. hostRole is member, creator or admin. It has no grants and no credentials: issue it a token for a service agent, or let a person sign in. ${who}`,
});

export const setHostRole = define({
  name: "setHostRole",
  tool: "set_host_role",
  gate: actorsManage,
  scope: null,
  http: { method: "PUT", path: "/api/host/actors/{actor}/role" },
  input: { path: actor, body: SetHostRoleRequest },
  responses: [
    { when: "the role now held", status: 200, body: json(z.object({ actor: ActorListing })) },
  ],
  errors: [...writeRefusals, "not-found"],
  description: `Set the actor's host role: member, creator (may create artifacts) or admin (also manages actors, credentials and the host). It replaces the role the actor had and holds from its next request. Its grants on artifacts are untouched. Demoting the last enabled admin is forbidden; the operator token may. ${who}`,
});

export const disableActor = define({
  name: "disableActor",
  tool: "disable_actor",
  gate: actorsManage,
  scope: null,
  http: { method: "POST", path: "/api/host/actors/{actor}/disable" },
  input: { path: actor },
  responses: [{ when: "disabled", status: 200, body: json(DisabledActor) }],
  errors: [...writeRefusals, "not-found"],
  description: `Offboard the actor: from its next request on, none of its sessions, tokens, connections or publish credentials works, and no sign-in, consent or token issue starts anything for it. Its grants stay. Answers the revoked connection and token IDs; disabling again keeps the first time. Disabling the last enabled admin is forbidden; the operator token may. ${who}`,
});

export const enableActor = define({
  name: "enableActor",
  tool: "enable_actor",
  gate: actorsManage,
  scope: null,
  http: { method: "POST", path: "/api/host/actors/{actor}/enable" },
  input: { path: actor },
  responses: [{ when: "enabled", status: 200, body: json(z.object({ actor: ActorListing })) }],
  errors: [...writeRefusals, "not-found"],
  description: `Let a disabled actor sign in again. Nothing the disable revoked comes back: its agents connect again through consent, and a service agent needs a new token. ${who}`,
});

export const issueToken = define({
  name: "issueToken",
  tool: "issue_token",
  gate: credentialsManage,
  scope: null,
  http: { method: "POST", path: "/api/host/actors/{actor}/tokens" },
  input: { path: actor },
  responses: [{ when: "issued", status: 201, body: json(IssuedToken) }],
  errors: [...writeRefusals, "not-found"],
  description: `Issue a pat_ service-agent token for the actor. The token is in this answer once and only its digest is kept: store it now. tokenId names it for listing and revoking, and is not a secret. A disabled actor is forbidden. ${who}`,
});

export const listTokens = define({
  name: "listTokens",
  tool: "list_tokens",
  gate: credentialsManage,
  scope: null,
  http: { method: "GET", path: "/api/host/actors/{actor}/tokens" },
  input: { path: actor },
  responses: [
    {
      when: "the live tokens",
      status: 200,
      body: json(z.object({ tokens: z.array(AgentTokenListing) })),
    },
  ],
  errors: [...refusals, "not-found"],
  description: `List the actor's tokens that still work, oldest first: {id, issuedAt}, never the secret. ${who}`,
});

export const revokeToken = define({
  name: "revokeToken",
  tool: "revoke_token",
  gate: credentialsManage,
  scope: null,
  http: { method: "DELETE", path: "/api/host/actors/{actor}/tokens/{token}" },
  input: { path: actor.extend({ token: TokenId }) },
  responses: [{ when: "revoked", status: 200, body: json(z.object({ token: RevokedAgentToken })) }],
  errors: [...writeRefusals, "not-found"],
  description: `Revoke one of the actor's tokens: its next request is refused. The actor's other tokens, grants and sessions are untouched. Revoking again is not-found, like an unknown ID. ${who}`,
});

export const listConnections = define({
  name: "listConnections",
  tool: "list_connections",
  gate: credentialsManage,
  scope: null,
  http: { method: "GET", path: "/api/host/actors/{actor}/connections" },
  input: { path: actor },
  responses: [
    {
      when: "every connection",
      status: 200,
      body: json(z.object({ connections: z.array(ConnectionListing) })),
    },
  ],
  errors: [...refusals, "not-found"],
  description: `List every connection the actor's consents made, revoked ones included, oldest first. revokedBy is who revoked it, or null when the operator token or a disable did. Never a token or grant. ${who}`,
});

export const revokeConnection = define({
  name: "revokeConnection",
  tool: "revoke_connection",
  gate: credentialsManage,
  scope: null,
  http: { method: "DELETE", path: "/api/host/actors/{actor}/connections/{connection}" },
  input: { path: actor.extend({ connection: ConnectionId }) },
  responses: [
    { when: "revoked", status: 200, body: json(z.object({ connection: ConnectionListing })) },
  ],
  errors: [...writeRefusals, "not-found"],
  description: `Revoke one of the actor's connections: its access and refresh tokens are refused from their next use, and revokedBy names you. One already revoked is answered as it stands, its first revocation kept. ${who}`,
});

export const revokeConnections = define({
  name: "revokeConnections",
  tool: "revoke_connections",
  gate: credentialsManage,
  scope: null,
  http: { method: "DELETE", path: "/api/host/actors/{actor}/connections" },
  input: { path: actor },
  responses: [
    {
      when: "the connections revoked now",
      status: 200,
      body: json(z.object({ connections: z.array(ConnectionListing) })),
    },
  ],
  errors: [...writeRefusals, "not-found"],
  description: `Revoke every connection the actor still has, idle ones included, and answer those revoked now. ${who}`,
});

export const backfillListing = define({
  name: "backfillListing",
  tool: "backfill_listing",
  gate: { kind: "host", action: "host.maintain" },
  scope: null,
  http: { method: "POST", path: "/api/host/listing/backfill" },
  input: { body: ListingBackfillRequest },
  responses: [{ when: "asked", status: 200, body: json(ListingBackfillReport) }],
  errors: [...writeRefusals],
  description: `Ask each listed artifact to re-send its listing state, to recover one missing from people's lists. It takes up to 1,000 art_ IDs. Idempotent: running it again also retries any failed. ${who}`,
});

// GET /api/host/artifact-objects: one page of every artifact the host has known, in ID order.
export const ArtifactObjectsQuery = z.object({
  cursor: ArtifactId.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type ArtifactObjectsQuery = z.infer<typeof ArtifactObjectsQuery>;

// An artifact and the ID the runtime stores it under, which the provider's own analytics name it
// by. title is null for an artifact deleted before the directory listed it.
export const ArtifactObjectEntry = z.object({
  artifact: ArtifactId,
  objectId: z.string(),
  title: z.string().nullable(),
  deleted: z.boolean(),
});
export type ArtifactObjectEntry = z.infer<typeof ArtifactObjectEntry>;

export const listArtifactObjects = define({
  name: "listArtifactObjects",
  tool: "list_artifact_objects",
  gate: { kind: "host", action: "host.maintain" },
  scope: null,
  http: { method: "GET", path: "/api/host/artifact-objects" },
  input: { query: ArtifactObjectsQuery },
  responses: [
    {
      when: "one page",
      status: 200,
      body: json(
        z.object({ artifacts: z.array(ArtifactObjectEntry), nextCursor: ArtifactId.nullable() }),
      ),
    },
  ],
  errors: [...refusals],
  description: `List every artifact the host has known, deleted ones included and marked, in ID order: {artifact, objectId, title, deleted}. objectId is the ID the runtime stores the artifact under, which the provider's per-object analytics name it by. title is null for one deleted before it was listed. limit is 1 to 1,000, default 500; while nextCursor is not null, ask again with cursor set to it. ${who}`,
});

// GET /api/host/usage: Cloudflare's figures for the host over whole UTC days, priced.
export const HostUsageQuery = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});
export type HostUsageQuery = z.infer<typeof HostUsageQuery>;

// What some Durable Objects used: billed requests, CPU ms, GB-s and SQLite rows.
export const ObjectUseFigures = z.object({
  requests: z.number().nonnegative(),
  cpuMs: z.number().nonnegative(),
  duration: z.number().nonnegative(),
  rowsRead: z.number().nonnegative(),
  rowsWritten: z.number().nonnegative(),
});
export type ObjectUseFigures = z.infer<typeof ObjectUseFigures>;

const UseTotal = z.object({
  objects: z.number().int().nonnegative(),
  use: ObjectUseFigures,
  usd: z.number().nonnegative(),
});

export const UsageProduct = z.enum(["workers", "durable-objects", "kv"]);
export type UsageProduct = z.infer<typeof UsageProduct>;

export const HostUsage = z.discriminatedUnion("configured", [
  z.object({ configured: z.literal(false) }),
  z.object({
    configured: z.literal(true),
    from: z.iso.date(),
    to: z.iso.date(),
    usd: z.number().nonnegative(),
    requestsByDay: z.array(z.object({ day: z.iso.date(), requests: z.number().nonnegative() })),
    prices: z.array(
      z.object({
        price: z.string(),
        product: UsageProduct,
        unit: z.string(),
        quantity: z.number().nonnegative(),
        usd: z.number().nonnegative(),
      }),
    ),
    artifacts: z.array(
      z.object({
        artifact: ArtifactId,
        title: z.string().nullable(),
        deleted: z.boolean(),
        use: ObjectUseFigures,
        usd: z.number().nonnegative(),
      }),
    ),
    unmapped: UseTotal,
    host: UseTotal,
  }),
]);
export type HostUsage = z.infer<typeof HostUsage>;

export const readCloudflareUsage = define({
  name: "readCloudflareUsage",
  tool: "read_cloudflare_usage",
  gate: { kind: "host", action: "host.maintain" },
  scope: null,
  http: { method: "GET", path: "/api/host/usage" },
  input: { query: HostUsageQuery },
  responses: [{ when: "read", status: 200, body: json(HostUsage) }],
  errors: [...refusals],
  description: `Read what the host used on Cloudflare over whole UTC days, priced at overage rates with no allowance subtracted. The figures are Cloudflare's own analytics at the time of the call. The answer holds requestsByDay (the host Worker's requests on each day that had any), prices (each product's quantities and $), then one row per artifact the host has known, deleted ones included, with its Durable Object's use (requests, cpuMs, duration in GB-s, rowsRead, rowsWritten, usd), zero when it did not run, most expensive first, the objects no artifact maps to (unmapped), and the host's own directory (host). Dynamic Workers are not included: Cloudflare counts them for the whole account. from and to are YYYY-MM-DD, both inclusive, at most 31 days, ending before today; the default is the last 7 closed days. configured is false when the operator has not set up the host's Cloudflare analytics. Cloudflare's figures are sampled estimates; only the invoice is exact. unavailable when Cloudflare refuses or times out: a partial answer is never given. ${who}`,
});

const listingGrant = { kind: "host", action: "listing.grant" } as const;
const listed = z.object({ artifact: ArtifactId });

export const listListingGrants = define({
  name: "listListingGrants",
  tool: "list_listing_grants",
  gate: listingGrant,
  scope: null,
  http: { method: "GET", path: "/api/host/listing-grants" },
  input: {},
  responses: [
    {
      when: "every host-wide grant",
      status: 200,
      body: json(z.object({ grants: z.array(ListingGrant) })),
    },
  ],
  errors: [...refusals],
  description: `List every host-wide grant that lets an artifact's page list the artifacts each viewer can open, oldest first. Each is {artifact, title, scope, grantedBy, grantedAt}. title is null for an artifact the caller holds no role on. scope holds the property filters the page lists within, [] for all of a viewer's artifacts. A viewer's own grant, made from the bar above the page, wins over this one and is not listed. ${who}`,
});

export const setListingGrant = define({
  name: "setListingGrant",
  tool: "set_listing_grant",
  gate: listingGrant,
  scope: null,
  http: { method: "PUT", path: "/api/host/listing-grants/{artifact}" },
  // No body, or an empty object: a scope sent here is refused rather than ignored, so no caller
  // believes it restricted a grant the head's scope decides.
  input: { path: listed, body: z.strictObject({}), bodyBytes: 1024 * 1024 },
  responses: [
    { when: "the grant now held", status: 200, body: json(z.object({ grant: ListingGrant })) },
  ],
  errors: [...writeRefusals, "not-found"],
  description: `Let the artifact's page list, for each of its members on the host, the artifacts each can open within its head's scope. The scope is what the head asks for in listing.property as it serves, which for an instance on a base is the base revision's request: the artifacts matching every filter, or all of them for none. A head that asks for no listing is invalid-request, and so is any body but none or {}: the scope is always the head's. The scope is copied: once a publish or a base move asks for any other scope, the grant lists nothing until it is set again or the head asks for the copied scope again. It replaces any host-wide grant on the artifact; a viewer's own grant still wins. The page itself is never listed. The answer's title is null unless the caller holds a role on the artifact. ${who}`,
});

export const removeListingGrant = define({
  name: "removeListingGrant",
  tool: "remove_listing_grant",
  gate: listingGrant,
  scope: null,
  http: { method: "DELETE", path: "/api/host/listing-grants/{artifact}" },
  input: { path: listed },
  responses: [{ when: "removed", status: 200, body: json(z.object({ grant: ListingGrant })) }],
  errors: [...writeRefusals, "not-found"],
  description: `Remove the host-wide grant on the artifact's page, answering it: from the next listing it asks for, a viewer without their own grant is refused. Viewers' own grants stay. None is not-found. The answer's title is null unless the caller holds a role on the artifact. ${who}`,
});

const admissionWho = `Admission decides who may ask for a sign-in code on a host whose sign-in provider is email; under Access or OIDC the identity provider decides and admission changes nothing. Under invite, the default, an address gets a code when any of these holds: it, or its @domain, is an entry here; it is on the host's CREATORS list; it has signed in on this host by email before; it signs in to accept an artifact invitation still pending for it; or the host has never had an admin, so its first admin can sign in to claim it. Under open, any address gets one. Sending an artifact invitation adds its address here. ${who}`;
const entryPath = z.object({ entry: AdmissionEntry });

export const getAdmission = define({
  name: "getAdmission",
  tool: "get_admission",
  gate: actorsManage,
  scope: null,
  http: { method: "GET", path: "/api/host/admission" },
  input: {},
  responses: [{ when: "the admission", status: 200, body: json(HostAdmission) }],
  errors: [...refusals],
  description: `Read the host's email admission: mode (invite or open) and every entry, oldest first: {entry, addedBy, addedAt}. An entry is one address or an @domain; addedBy is null for the operator. People who have signed in by email before and CREATORS addresses get a code without an entry, so they are not listed. ${admissionWho}`,
});

export const setAdmissionMode = define({
  name: "setAdmissionMode",
  tool: "set_admission_mode",
  gate: actorsManage,
  scope: null,
  http: { method: "PUT", path: "/api/host/admission/mode" },
  input: { body: SetAdmissionModeRequest },
  responses: [
    {
      when: "the mode now held",
      status: 200,
      body: json(z.object({ mode: AdmissionMode })),
    },
  ],
  errors: [...writeRefusals],
  description: `Set the host's email admission mode: invite lets only admitted addresses ask for a sign-in code, open lets any address ask. It holds from the next code asked for; the entries are kept either way, and nobody already signed in is signed out. ${admissionWho}`,
});

export const admitEmail = define({
  name: "admitEmail",
  tool: "admit_email",
  gate: actorsManage,
  scope: null,
  http: { method: "POST", path: "/api/host/admission/entries" },
  input: { body: AdmitEmailRequest },
  responses: [
    { when: "added", status: 201, body: json(z.object({ entry: Admission })) },
    {
      when: "already admitted",
      status: 200,
      body: json(z.object({ entry: Admission })),
    },
  ],
  errors: [...writeRefusals],
  description: `Admit an address or every address at a domain, so it may ask for a sign-in code under invite. An address reads like "sam@example.com" and a domain like "@example.com", which admits that domain only, not its subdomains. The entry is trimmed and lowercased. An entry already admitted is answered unchanged, with its first addedBy and addedAt. It grants no host role and no artifact: the person signs in as a member. ${admissionWho}`,
});

export const removeAdmission = define({
  name: "removeAdmission",
  tool: "remove_admission",
  gate: actorsManage,
  scope: null,
  http: { method: "DELETE", path: "/api/host/admission/entries/{entry}" },
  input: { path: entryPath },
  responses: [{ when: "removed", status: 200, body: json(z.object({ entry: Admission })) }],
  errors: [...writeRefusals, "not-found"],
  description: `Remove an admission entry, answering it: from then on, under invite, an address it alone admitted is refused a code unless that person has signed in by email before. Removing disables nobody and ends no session: use disable_actor for that. An entry not listed is not-found. ${admissionWho}`,
});
