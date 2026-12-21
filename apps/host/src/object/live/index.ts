import {
  errorStatus,
  platformChannel,
  type Action,
  type EventEnvelope,
  type Json,
  type PlatformEvent,
} from "@bricole/protocol";
import { effectiveActions } from "../../domain/actions";
import { decideArtifact } from "../../domain/gate";
import { lookupHost } from "../../hosting/registry";
import type { DueWork, ObjectContext } from "../context";
import { actorRole, readHead } from "../operations/stored";
import { headBindings } from "../operations/stored-bundles";
import { attachmentFor, confirmedAt, leave, relay } from "./presence";
import {
  closes,
  end,
  liveProofs,
  proofKey,
  subscriberOf,
  subscriberOfSocket,
  type Subscriber,
} from "./subscriber";

// The stream holder: the supervisor accepts every upgrade, remembers each socket's
// subscriber, checks its credential and its grant again before each event's delivery, and stamps
// every envelope, so no publisher can forge a platform notice. Presence messages a subscriber sends
// are relayed by ./presence, which confirms each credential at most every presenceLimits.recheckMs. Each function takes
// the supervisor's context: its state holds the sockets, and its directory answers the credential
// check. Nothing is stored and nothing is replayed: a message reaches whoever is eligible then.

/**
 * An accepted socket outlives the request that resolved its host. Recheck managed
 * traffic here, including presence, which can otherwise skip the directory.
 */
async function streamsAllowed(context: ObjectContext): Promise<boolean> {
  const { env } = context;
  if (env.MANAGED_DOMAIN === undefined && env.HOST_REGISTRY === undefined) return true;
  const id = env.MANAGED_HOST_ID;
  if (id) {
    const host = await lookupHost(env, { id }).catch(() => undefined);
    if (host?.id === id && host.status === "active") return true;
  }
  for (const socket of context.state.getWebSockets()) end(socket, closes.grantGone);
  return false;
}

/** Whether the head declares `live`, without which there is no stream at all. */
function declaresLive(sql: SqlStorage): boolean {
  return headBindings(sql).includes("live");
}

/**
 * Delivers one envelope to every socket still eligible for it: a dead credential closes with 4401,
 * a grant without artifact.read with 4403, and a subscriber without `needs` is skipped and stays
 * open. The grant is read after the credential check, so a change applies from this delivery on.
 */
async function deliver(
  context: ObjectContext,
  envelope: EventEnvelope,
  needs: Action,
): Promise<void> {
  const held = context.state
    .getWebSockets()
    .map((socket) => ({ socket, subscriber: subscriberOfSocket(socket) }));
  const subscribed = held.flatMap(({ subscriber }) => (subscriber ? [subscriber] : []));
  const head = readHead(context.storage.sql);
  if (subscribed.length === 0 || head === undefined || !(await streamsAllowed(context))) return;
  let alive: ReadonlySet<string>;
  // Stamped before the call, so a seat's checkedAt counts from the question, not the answer.
  const asked = Date.now();
  try {
    alive = await liveProofs(context, head.id, subscribed);
  } catch (error) {
    // Without the credential check nothing may be delivered. Delivery is at most once, so the
    // event is dropped, and the publish that handed it over stands.
    console.error(
      `an event on ${envelope.channel} was dropped: the directory did not answer`,
      error,
    );
    return;
  }
  const text = JSON.stringify(envelope);
  for (const { socket, subscriber } of held) {
    if (subscriber === undefined) continue;
    if (!alive.has(proofKey(subscriber.proof))) {
      end(socket, closes.credentialEnded);
      continue;
    }
    confirmedAt(socket, asked);
    const actions = effectiveActions(
      actorRole(context.storage.sql, subscriber.actor),
      subscriber.credential,
    );
    if (!actions.has("artifact.read")) end(socket, closes.grantGone);
    else if (actions.has(needs))
      try {
        socket.send(text);
      } catch {
        // The socket is closing; the runtime forgets it once closed.
      }
  }
}

/**
 * Hands the platform's own event to every eligible subscriber on the `bricole` channel. A publish
 * that moves the head to a revision without `live` ends every stream with 4410 instead. A comment
 * notice needs comments.read as well.
 */
export async function notify(context: ObjectContext, event: PlatformEvent): Promise<void> {
  if (!declaresLive(context.storage.sql)) {
    if (event.type === "published")
      for (const socket of context.state.getWebSockets()) end(socket, closes.liveOff);
    return;
  }
  const envelope = { channel: platformChannel, event, at: new Date().toISOString() };
  await deliver(context, envelope, event.type === "comment" ? "comments.read" : "artifact.read");
}

/**
 * Hands an app's event on its channel to every subscriber whose credential and grant still hold,
 * and answers the envelope it delivered. The holder stamps `at`; no publisher sets it.
 */
export async function publish(
  context: ObjectContext,
  channel: string,
  event: Json,
): Promise<EventEnvelope> {
  // Both publishers refuse it first (the protocol, the facet wrapper); the holder they both reach
  // refuses it again, so no app path can forge a platform notice.
  if (channel === platformChannel)
    throw new Error(`only the platform publishes on ${platformChannel}`);
  const envelope = { channel, event, at: new Date().toISOString() };
  // An app's event carries what its running app keeps, so it reaches the readers of its records.
  await deliver(context, envelope, "data.read");
  return envelope;
}

/** The stream's gate: artifact.read now, and a head that declares `live`. */
function streamGate(sql: SqlStorage, subscriber: Subscriber) {
  return decideArtifact(
    "artifact.read",
    actorRole(sql, subscriber.actor),
    subscriber.credential,
    headBindings(sql),
    "live",
  );
}

/**
 * Accepts one subscriber's upgrade, for `/a/{id}/events` or `/__bricole/events`, after the edge
 * decided the credential fits the route and named the subscriber on the request it built. The gate
 * is the stream's, decided again after the directory names the subscriber, so a grant removal or a
 * publish without `live` that lands during that call still shuts the socket out. A refusal answers
 * the gate's decision as JSON with its status, for the edge to render.
 */
export async function accept(context: ObjectContext, request: Request): Promise<Response> {
  const subscriber = subscriberOf(request);
  if (subscriber === undefined || request.headers.get("Upgrade") !== "websocket")
    throw new Error("the stream holder got an upgrade the edge did not build");
  const { sql } = context.storage;
  const before = streamGate(sql, subscriber);
  if (!before.ok) return Response.json(before.error, { status: errorStatus(before.error.error) });
  const attachment = await attachmentFor(context, subscriber);
  // Nothing is awaited between this decision and the accept, so no change can land between them.
  const decision = streamGate(sql, subscriber);
  if (!decision.ok)
    return Response.json(decision.error, { status: errorStatus(decision.error.error) });
  const [client, server] = Object.values(new WebSocketPair());
  if (client === undefined || server === undefined) throw new Error("no WebSocket pair");
  context.state.acceptWebSocket(server);
  server.serializeAttachment(attachment);
  if (subscriber.expiresAt !== undefined)
    await armExpiry(context, Date.parse(subscriber.expiresAt));
  return new Response(null, { status: 101, webSocket: client });
}

/** Sets the alarm for `at` unless it already runs sooner, so an idle socket ends on time. */
async function armExpiry(context: ObjectContext, at: number): Promise<void> {
  const current = await context.storage.getAlarm();
  if (current === null || current > at) await context.storage.setAlarm(at);
}

/** A message a subscriber sent on its socket: a presence message for the others, or nothing. */
export async function onMessage(
  context: ObjectContext,
  socket: WebSocket,
  message: string | ArrayBuffer,
): Promise<void> {
  if (await streamsAllowed(context)) await relay(context, socket, message);
}

/**
 * A socket closed or failed: the others learn its sender left, the holder completes the close, and
 * the runtime forgets the socket.
 */
export async function onClose(
  context: ObjectContext,
  socket: WebSocket,
  code?: number,
  reason?: string,
): Promise<void> {
  // 1005 and 1006 name a close without a frame, which cannot be sent back.
  if (await streamsAllowed(context)) await leave(context, socket);
  const answer = code === undefined || code === 1005 || code === 1006 ? 1000 : code;
  try {
    socket.close(answer, reason);
  } catch {
    // Already closed.
  }
}

/**
 * Due work: closes with 4401 each socket whose credential has expired, and asks to run again at
 * the earliest expiry among the rest. A revoked token or an ended session is caught at the next
 * delivery instead, since only the directory knows of it.
 */
export const expireStreams: DueWork = async (context) => {
  const now = Date.now();
  let next: number | undefined;
  for (const socket of context.state.getWebSockets()) {
    const expiresAt = subscriberOfSocket(socket)?.expiresAt;
    if (expiresAt === undefined) continue;
    const at = Date.parse(expiresAt);
    if (at <= now) end(socket, closes.credentialEnded);
    else next = next === undefined ? at : Math.min(next, at);
  }
  return next;
};
