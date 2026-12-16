import { maxLabelChars } from "./constants";
import { z } from "zod";
import { ActorId, ConnectionId, TokenId } from "./ids";
import { Scope, Text } from "./primitives";

// An actor's role at host scope, beside its roles on artifacts: every actor is at least
// a member, a creator may create artifacts, and an admin also manages actors and credentials.
export const HostRole = z.enum(["member", "creator", "admin"]);
export type HostRole = z.infer<typeof HostRole>;

// An actor as the directory knows it and the host operations answer. `label` is what the reader
// shows as "Signed in as"; canCreate says whether its host role holds artifacts.create, derived
// from hostRole and never stored apart from it.
export const Actor = z.object({
  id: ActorId,
  label: z.string(),
  canCreate: z.boolean(),
  hostRole: HostRole,
});
export type Actor = z.infer<typeof Actor>;

// Whether another actor is a person or an agent. Today an agent is an actor that was issued a
// service-agent token, revoked or not, and has never signed in through Access; every other actor
// reads as a person.
export const ActorKind = z.enum(["person", "agent"]);
export type ActorKind = z.infer<typeof ActorKind>;

// Another actor as someone sharing an artifact with it may see it: no canCreate, no credentials.
export const NamedActor = z.object({ id: ActorId, label: z.string(), kind: ActorKind });
export type NamedActor = z.infer<typeof NamedActor>;

// GET /admin/actors lists each actor with these facts. accessLinked says a person signed in
// through Access as this actor; createdAt is ISO 8601 UTC. disabledAt is when the operator
// disabled it, or null while it is enabled. Credentials and digests never appear.
export const ActorListing = Actor.extend({
  accessLinked: z.boolean(),
  createdAt: z.iso.datetime(),
  disabledAt: z.iso.datetime().nullable(),
});
export type ActorListing = z.infer<typeof ActorListing>;

// An actor's label as it is created: checked as sent, then trimmed.
export const ActorLabel = Text.max(
  maxLabelChars,
  `a label is at most ${maxLabelChars} characters, such as "Sam Rivera"`,
)
  .regex(/\S/, 'a label needs some text, such as "Sam Rivera"')
  .trim();

// POST /admin/actors, the operator's bootstrap body: canCreate true creates a creator. It defaults
// to false only when it is absent; null or any other non-boolean is refused.
export const CreateActorRequest = z.object({
  label: ActorLabel,
  canCreate: z.boolean().default(false),
});
export type CreateActorRequest = z.infer<typeof CreateActorRequest>;

// An operator-issued agent token as GET /admin/actors/:actorId/tokens lists it: its ID and when it
// was issued, ISO 8601 UTC. The secret and its digest never appear.
export const AgentTokenListing = z.object({ id: TokenId, issuedAt: z.iso.datetime() });
export type AgentTokenListing = z.infer<typeof AgentTokenListing>;

// What DELETE /admin/actors/:actorId/tokens/:tokenId answers: the token and when it stopped working.
export const RevokedAgentToken = AgentTokenListing.extend({ revokedAt: z.iso.datetime() });
export type RevokedAgentToken = z.infer<typeof RevokedAgentToken>;

// What POST /admin/actors/:actorId/disable answers: the actor as listed now, and the connections
// and tokens the disable revoked. Its sessions and publish credentials ended with it.
export const DisabledActor = z.object({
  actor: ActorListing,
  revokedConnections: z.array(ConnectionId),
  revokedTokens: z.array(TokenId),
});
export type DisabledActor = z.infer<typeof DisabledActor>;

// One connection: a person's approval of an app acting for them at one resource, as
// the person's own list and the operator's routes show it. The client's name and domain are what
// its Client ID Metadata Document says of itself; the host's own CLI client has no domain.
// scopes are the approved ones; resource is <origin>/mcp, <origin>/api or <origin>/a/{id}/mcp. lastUsedAt moves at most once an hour. revokedBy is the
// person who disconnected it or the admin who revoked it, or null when the operator token
// revoked it. Times are ISO
// 8601 UTC. No token, grant or digest ever appears.
export const ConnectionListing = z.object({
  id: ConnectionId,
  clientId: z.string(),
  clientDomain: z.string().nullable(),
  clientName: z.string(),
  redirectHost: z.string(),
  scopes: z.array(Scope),
  resource: z.string(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  revokedBy: ActorId.nullable(),
});
export type ConnectionListing = z.infer<typeof ConnectionListing>;
