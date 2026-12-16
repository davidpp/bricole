import { ActorId, closeCodes, Scope, type ArtifactId } from "@bricole/protocol";
import type { Credential } from "../../domain/actions";
import type { ObjectContext } from "../context";
import type { CredentialProof } from "../directory/rpc";

// Who holds each socket on the supervisor, and how its stream ends. The edge decides
// that a credential fits the stream's route, then builds a fresh upgrade request naming the
// subscriber in one header of its own; nothing the client sent reaches the object. Each accepted
// socket keeps that subscriber as its attachment, so it survives hibernation, and the holder checks
// the credential and the grant again before each event's delivery, and periodically while the
// socket sends presence messages.

/**
 * What a subscriber proved with, which the holder asks the directory about before each delivery: a
 * pat_ token on `/a/{id}/events`, or the artifact cookie on `/__bricole/events`, by its digest.
 */
export type StreamProof = CredentialProof;

export type Subscriber = {
  readonly actor: ActorId;
  readonly credential: Credential;
  readonly proof: StreamProof;
  /** When the credential ends at the latest, for an idle socket's alarm; a token has none. */
  readonly expiresAt?: string;
};

/** The header that carries the subscriber from the edge to the supervisor's fetch. */
const subscriberHeader = "bricole-subscriber";

/**
 * The upgrade request the edge sends the supervisor: only the upgrade and the subscriber it
 * authenticated. Authorization, cookies and every other header the client sent stay at the edge.
 */
export function upgradeRequest(url: string, subscriber: Subscriber): Request {
  return new Request(url, {
    headers: { Upgrade: "websocket", [subscriberHeader]: JSON.stringify(subscriber) },
  });
}

/** A field of an object read back from JSON or an attachment, still unknown. */
function field(value: object, name: string): unknown {
  const read: unknown = Reflect.get(value, name);
  return read;
}

export const proofKey = (proof: StreamProof) => `${proof.kind}:${proof.digest}`;

/**
 * Which of these subscribers' credentials are alive now, in one directory call for the whole
 * delivery: a token must not be revoked, and an artifact cookie must not have ended, nor its parent
 * session. Each must still name the subscriber's actor.
 */
export async function liveProofs(
  context: ObjectContext,
  artifact: ArtifactId,
  subscribers: readonly Subscriber[],
): Promise<ReadonlySet<string>> {
  const distinct = new Map(subscribers.map((s) => [proofKey(s.proof), s.proof] as const));
  const alive = await context.directory.liveProofs(artifact, [...distinct.values()]);
  const actors = new Map(alive.map((proof) => [proofKey(proof), proof.actor] as const));
  return new Set(
    subscribers
      .filter((s) => actors.get(proofKey(s.proof)) === s.actor)
      .map((s) => proofKey(s.proof)),
  );
}

/** Parses a subscriber the edge or an earlier attachment wrote; undefined for anything else. */
export function toSubscriber(value: unknown): Subscriber | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const actor = ActorId.safeParse(field(value, "actor"));
  const credential = toCredential(field(value, "credential"));
  const proof = field(value, "proof");
  const expiresAt = field(value, "expiresAt");
  if (!actor.success || credential === undefined) return undefined;
  if (typeof proof !== "object" || proof === null) return undefined;
  const kind = field(proof, "kind");
  const digest = field(proof, "digest");
  if ((kind !== "token" && kind !== "artifact-cookie") || typeof digest !== "string")
    return undefined;
  if (expiresAt !== undefined && typeof expiresAt !== "string") return undefined;
  return {
    actor: actor.data,
    credential,
    proof: { kind, digest },
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

function toCredential(value: unknown): Credential | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const kind = field(value, "kind");
  if (kind === "session" || kind === "service-token") return { kind };
  if (kind !== "delegated") return undefined;
  const token = Scope.array().safeParse(field(value, "tokenScopes"));
  const connection = Scope.array().safeParse(field(value, "connectionScopes"));
  return token.success && connection.success
    ? { kind, tokenScopes: token.data, connectionScopes: connection.data }
    : undefined;
}

/** The subscriber on the upgrade request the edge built. */
export function subscriberOf(request: Request): Subscriber | undefined {
  const header = request.headers.get(subscriberHeader);
  if (header === null) return undefined;
  try {
    return toSubscriber(JSON.parse(header));
  } catch {
    return undefined;
  }
}

/** The subscriber a socket was accepted for; undefined only for a socket this module never kept. */
export function subscriberOfSocket(socket: WebSocket): Subscriber | undefined {
  return toSubscriber(socket.deserializeAttachment());
}

/** Each close the holder makes, with the sentence the client is given. */
export const closes = {
  credentialEnded: {
    code: closeCodes.credentialEnded,
    reason: "Your sign-in or token ended. Authenticate again, then reconnect.",
  },
  grantGone: { code: closeCodes.grantGone, reason: "Your access to this artifact ended." },
  liveOff: {
    code: closeCodes.liveOff,
    reason: "This artifact no longer has live updates; poll instead.",
  },
} as const;

export type Close = (typeof closes)[keyof typeof closes];

/** Closes a socket, which may already be closing. */
export function end(socket: WebSocket, close: Close): void {
  try {
    socket.close(close.code, close.reason);
  } catch {
    // Already closed or closing: the client has its answer.
  }
}

/** Ends every stream `actor` holds here, as a grant removal does once access ends. */
export function endStreamsOf(context: ObjectContext, actor: ActorId): void {
  for (const socket of context.state.getWebSockets())
    if (subscriberOfSocket(socket)?.actor === actor) end(socket, closes.grantGone);
}
