import {
  maxLabelChars,
  platformChannel,
  presenceLimits,
  PresenceFrame,
  utf8Length,
  type ActorId,
  type ArtifactId,
  type PresenceEvent,
  type PresenceSender,
  type Result,
  type Role,
} from "@bricole/protocol";
import { effectiveActions } from "../../domain/actions";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import { actorRole, readHead, roleOf } from "../operations/stored";
import type { ActorCaller, Denied } from "../rpc";
import { headBindings } from "../operations/stored-bundles";
import { closes, end, liveProofs, proofKey, toSubscriber, type Subscriber } from "./subscriber";

// Presence: a subscriber may send a small ephemeral message on its stream, and the
// holder relays it to every other socket on the artifact that may read it. App code never runs for
// it and nothing is stored: the holder stamps who sent it, from the credential the edge checked,
// and delivers it at most once. A directory call per message at pointer rates would cost more than
// the message, so each socket's credential is confirmed at most every presenceLimits.recheckMs:
// a socket whose last confirmation is older neither sends nor receives until the directory
// confirms it again, and a fresh one relays without awaiting anything.

/** What the holder keeps on a socket for presence, beside its subscriber, so it survives hibernation. */
type Seat = {
  /** Names this socket to the others: one person's two tabs are two senders. */
  readonly connection: string;
  readonly label: string;
  /** When the credential was last confirmed: the edge's check at the upgrade, then the directory's. */
  readonly checkedAt: number;
  /** Whether this socket has sent a message, so the others are told when it closes. */
  readonly sent?: true;
  /**
   * When its last presence message was relayed, to within heardStep, apart from checkedAt: who is
   * here lists only sockets heard within presenceLimits.expiryMs.
   */
  readonly heardAt?: number;
};

/** How far heardAt may lag the last message, so a socket sending at pointer rates is not rewritten each time. */
const heardStep = 5_000;

type Peer = { readonly socket: WebSocket; readonly subscriber: Subscriber; readonly seat: Seat };

/**
 * The attachment for a socket the holder is about to accept: its subscriber and its seat. The
 * display name is read once, here, from the directory; an upgrade it cannot name fails, and the
 * client reconnects as after any drop.
 */
export async function attachmentFor(
  context: ObjectContext,
  subscriber: Subscriber,
): Promise<Subscriber & { presence: Seat }> {
  // Stamped before the lookup, so the bound counts from the edge's check, not from the answer.
  const checkedAt = Date.now();
  const actor = await context.directory.actor(subscriber.actor);
  const presence: Seat = {
    connection: crypto.randomUUID(),
    // The attachment holds at most 2 KiB: a label set through sign-in rather than ActorLabel is cut.
    label: Array.from(actor?.label ?? subscriber.actor)
      .slice(0, maxLabelChars)
      .join(""),
    checkedAt,
  };
  return { ...subscriber, presence };
}

function toSeat(value: unknown): Seat | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const connection: unknown = Reflect.get(value, "connection");
  const label: unknown = Reflect.get(value, "label");
  const checkedAt: unknown = Reflect.get(value, "checkedAt");
  const sent: unknown = Reflect.get(value, "sent");
  const heardAt: unknown = Reflect.get(value, "heardAt");
  if (typeof connection !== "string" || typeof label !== "string") return undefined;
  if (typeof checkedAt !== "number" || (sent !== undefined && sent !== true)) return undefined;
  // An attachment written before heardAt existed has none, and its socket waits for its next send.
  const heard = typeof heardAt === "number" ? { heardAt } : {};
  return { connection, label, checkedAt, ...(sent ? { sent } : {}), ...heard };
}

function peerOf(socket: WebSocket): Peer | undefined {
  const raw: unknown = socket.deserializeAttachment();
  const subscriber = toSubscriber(raw);
  // An alarm can run late. A recent presence check must not extend the credential.
  if (subscriber?.expiresAt !== undefined && !(Date.parse(subscriber.expiresAt) > Date.now()))
    return undefined;
  const seat =
    typeof raw === "object" && raw !== null ? toSeat(Reflect.get(raw, "presence")) : undefined;
  return subscriber && seat && { socket, subscriber, seat };
}

/** Rewrites one socket's seat from its current attachment, which a closed socket may refuse. */
function update(socket: WebSocket, change: (seat: Seat) => Seat): void {
  const peer = peerOf(socket);
  if (peer === undefined) return;
  try {
    socket.serializeAttachment({ ...peer.subscriber, presence: change(peer.seat) });
  } catch {
    // Closed: nothing more is sent to or about it.
  }
}

/**
 * Each connection's allowance and what it dropped, in memory: a socket idle long enough to
 * hibernate starts again with a full burst, and a count lost to eviction was already logged.
 */
type Meter = { tokens: number; at: number; dropped: number };
const meters = new Map<string, Meter>();

function meterOf(connection: string, now: number): Meter {
  let meter = meters.get(connection);
  if (meter === undefined) {
    meter = { tokens: presenceLimits.burst, at: now, dropped: 0 };
    meters.set(connection, meter);
  }
  return meter;
}

/** Takes one message from the connection's allowance, refilled at perSecond up to burst. */
function take(meter: Meter, now: number): boolean {
  const refilled = ((now - meter.at) / 1000) * presenceLimits.perSecond;
  meter.tokens = Math.min(presenceLimits.burst, meter.tokens + refilled);
  meter.at = now;
  if (meter.tokens < 1) return false;
  meter.tokens -= 1;
  return true;
}

/** Counts a dropped message, and logs the first and every hundredth so a flood stays visible. */
function drop(peer: Peer, meter: Meter, why: string): void {
  meter.dropped += 1;
  if (meter.dropped === 1 || meter.dropped % 100 === 0)
    console.warn(
      `presence: connection ${peer.seat.connection} of ${peer.subscriber.actor} has dropped ${meter.dropped} message(s); the last ${why}`,
    );
}

function frameOf(message: string | ArrayBuffer): PresenceFrame | undefined {
  // UTF-8 takes at least one byte per UTF-16 code unit, so a longer string is refused unmeasured.
  if (typeof message !== "string" || message.length > presenceLimits.bytes) return undefined;
  if (utf8Length(message) > presenceLimits.bytes) return undefined;
  try {
    const frame = PresenceFrame.safeParse(JSON.parse(message));
    return frame.success ? frame.data : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a subscriber's grant gives artifact.read now, reading each actor's role once. */
function reader(sql: SqlStorage): (subscriber: Subscriber) => boolean {
  const roles = new Map<ActorId, Role | undefined>();
  return (subscriber) => {
    if (!roles.has(subscriber.actor)) roles.set(subscriber.actor, actorRole(sql, subscriber.actor));
    return effectiveActions(roles.get(subscriber.actor), subscriber.credential).has(
      "artifact.read",
    );
  };
}

const senderOf = ({ subscriber, seat }: Peer): PresenceSender => ({
  actor: subscriber.actor,
  label: seat.label,
  connection: seat.connection,
});

/** The open sockets on the artifact; one the holder or its client is closing takes no part. */
function peersOf(context: ObjectContext): Peer[] {
  return context.state
    .getWebSockets()
    .flatMap((socket) => (socket.readyState === WebSocket.OPEN ? (peerOf(socket) ?? []) : []));
}

/** Whether a socket's credential was last confirmed long enough ago that it must be again. */
const overdue = (seat: Seat, now: number) => now - seat.checkedAt >= presenceLimits.recheckMs;

/**
 * The directory check each connection waits on while one runs, in memory: a message that finds its
 * sender or a recipient already being checked waits for that answer instead of asking again.
 */
const checking = new Map<string, Promise<void>>();

/**
 * Confirms with the directory, in one call, the credentials of these sockets that no check is
 * already running for, and waits until every one has its answer. A confirmed socket's checkedAt
 * moves to when it was asked; a dead credential ends with 4401. A directory that does not answer
 * moves nothing, so the socket stays overdue and gets nothing until a later check succeeds.
 */
async function confirm(context: ObjectContext, peers: readonly Peer[], now: number): Promise<void> {
  const head = readHead(context.storage.sql);
  if (head === undefined) return;
  const asking = peers.filter((peer) => !checking.has(peer.seat.connection));
  if (asking.length > 0) {
    const check = ask(context, head.id, asking, now);
    for (const peer of asking) checking.set(peer.seat.connection, check);
  }
  await Promise.all(peers.map((peer) => checking.get(peer.seat.connection)));
}

async function ask(
  context: ObjectContext,
  artifact: ArtifactId,
  peers: readonly Peer[],
  now: number,
): Promise<void> {
  try {
    const alive = await liveProofs(
      context,
      artifact,
      peers.map((peer) => peer.subscriber),
    );
    for (const { socket, subscriber } of peers)
      if (alive.has(proofKey(subscriber.proof)))
        update(socket, (seat) => ({ ...seat, checkedAt: Math.max(seat.checkedAt, now) }));
      else end(socket, closes.credentialEnded);
  } catch (error) {
    console.error("presence: the directory did not answer a credential check", error);
  } finally {
    for (const peer of peers) checking.delete(peer.seat.connection);
  }
}

/**
 * Brings every reader on the artifact, but the one that left, within the credential bound before a
 * message goes out: the overdue ones are confirmed first, and the fresh ones cost no directory call.
 */
async function confirmDue(context: ObjectContext, now: number, left?: string): Promise<void> {
  const reads = reader(context.storage.sql);
  const due = peersOf(context).filter(
    (peer) => peer.seat.connection !== left && overdue(peer.seat, now) && reads(peer.subscriber),
  );
  if (due.length > 0) await confirm(context, due, now);
}

/**
 * Sends a presence event to every other socket that may read the artifact and whose credential was
 * confirmed within recheckMs; one whose grant is gone ends, and one still overdue gets nothing.
 */
function broadcast(context: ObjectContext, from: Peer, event: PresenceEvent): void {
  const { sql } = context.storage;
  if (!headBindings(sql).includes("live")) return;
  const reads = reader(sql);
  const now = Date.now();
  const text = JSON.stringify({ channel: platformChannel, event, at: new Date(now).toISOString() });
  for (const peer of peersOf(context)) {
    if (peer.seat.connection === from.seat.connection) continue;
    if (!reads(peer.subscriber)) {
      end(peer.socket, closes.grantGone);
      continue;
    }
    if (overdue(peer.seat, now)) continue;
    try {
      peer.socket.send(text);
    } catch {
      // The socket is closing; the runtime forgets it once closed.
    }
  }
}

/** Whether a sender may send now: the head declares `live` and its grant gives artifact.read. */
function mayRelay(context: ObjectContext, sender: Peer): boolean {
  const { sql } = context.storage;
  if (!headBindings(sql).includes("live")) return false;
  if (reader(sql)(sender.subscriber)) return true;
  end(sender.socket, closes.grantGone);
  return false;
}

/**
 * Each sender's messages still on their way, in memory, oldest first: a later message from the same
 * socket goes after the one being forwarded, so one that waits on a directory check is never
 * overtaken by one that does not. While a check is slow the waiting messages are bounded, and a
 * closed socket's are discarded. A sender with nothing on its way relays at once. Only the call that
 * started the queue awaits it; a message put behind it returns once queued, so a stalled check holds
 * no handler per message.
 */
const queues = new Map<string, PresenceFrame[]>();

/** How many messages wait behind the one being forwarded; presence is ephemeral, so the oldest goes. */
export const waitingLimit = 8;

/**
 * Relays one message a socket sent to every other reader on the artifact, stamped with its sender.
 * Anything but a presence frame within the limits is dropped and counted, as is the oldest waiting
 * message when more than waitingLimit wait. A sender whose grant no longer gives artifact.read ends
 * with 4403, as on a delivery. A sender or recipient not confirmed within recheckMs is confirmed
 * with the directory before the message goes from or to it.
 */
export async function relay(
  context: ObjectContext,
  socket: WebSocket,
  message: string | ArrayBuffer,
): Promise<void> {
  const sender = peerOf(socket);
  if (sender === undefined) return;
  const now = Date.now();
  const meter = meterOf(sender.seat.connection, now);
  if (!take(meter, now))
    return drop(sender, meter, `went past ${presenceLimits.perSecond} per second`);
  const frame = frameOf(message);
  if (frame === undefined)
    return drop(sender, meter, `was not a presence frame of at most ${presenceLimits.bytes} bytes`);
  const { connection } = sender.seat;
  const ahead = queues.get(connection);
  if (ahead !== undefined) {
    ahead.push(frame);
    if (ahead.length > waitingLimit) {
      ahead.shift();
      drop(sender, meter, `was the oldest of ${waitingLimit} waiting on a credential check`);
    }
    return;
  }
  const waiting: PresenceFrame[] = [];
  queues.set(connection, waiting);
  await drain(context, socket, connection, frame, waiting);
}

/** Forwards a sender's messages in order until none waits, then forgets its queue. */
async function drain(
  context: ObjectContext,
  socket: WebSocket,
  connection: string,
  first: PresenceFrame,
  waiting: PresenceFrame[],
): Promise<void> {
  try {
    for (let frame: PresenceFrame | undefined = first; frame !== undefined; frame = waiting.shift())
      await forward(context, socket, frame).catch((error: unknown) =>
        console.error("presence: a message could not be relayed", error),
      );
  } finally {
    if (queues.get(connection) === waiting) queues.delete(connection);
  }
}

async function forward(context: ObjectContext, socket: WebSocket, frame: PresenceFrame) {
  const sender = peerOf(socket);
  if (sender === undefined || !mayRelay(context, sender)) return;
  await confirmDue(context, Date.now());
  // Read again after any wait: the check moved checkedAt, a grant or the head may have changed, and
  // the sender may have closed, after which its leave has gone out or never will.
  if (socket.readyState !== WebSocket.OPEN) return;
  const checked = peerOf(socket);
  if (checked === undefined || overdue(checked.seat, Date.now()) || !mayRelay(context, checked))
    return;
  broadcast(context, checked, { type: "presence", from: senderOf(checked), data: frame.data });
  const now = Date.now();
  if (checked.seat.sent === undefined || now - (checked.seat.heardAt ?? 0) >= heardStep)
    update(socket, (seat) => ({ ...seat, sent: true, heardAt: now }));
}

/**
 * The connections whose leave was told while their attachment refused the cleared marker, so the
 * second of an error and a close does not tell it again. A close that never comes a second time
 * leaves its entry behind, so only the latest toldLimit are kept, oldest forgotten first.
 */
const told = new Set<string>();
const toldLimit = 64;

/**
 * A socket closed: the others that may read the artifact learn that its sender left, once, if it
 * ever sent, under the same credential bound as a message; its allowance is forgotten.
 */
export async function leave(context: ObjectContext, socket: WebSocket): Promise<void> {
  const peer = peerOf(socket);
  if (peer === undefined) return;
  const { connection } = peer.seat;
  // What still waits would go out after the leave, or never; the one being forwarded sees the close.
  queues.get(connection)?.splice(0);
  queues.delete(connection);
  const meter = meters.get(connection);
  meters.delete(connection);
  if (meter !== undefined && meter.dropped > 0)
    console.warn(
      `presence: connection ${connection} of ${peer.subscriber.actor} closed after dropping ${meter.dropped} message(s)`,
    );
  if (peer.seat.sent === undefined) return;
  // An error then a close reaches here twice: only the first tells the others.
  if (told.delete(connection)) return;
  const { label, checkedAt } = peer.seat;
  try {
    socket.serializeAttachment({ ...peer.subscriber, presence: { connection, label, checkedAt } });
  } catch {
    told.add(connection);
    for (const oldest of told) {
      if (told.size <= toldLimit) break;
      told.delete(oldest);
    }
  }
  if (!headBindings(context.storage.sql).includes("live")) return;
  await confirmDue(context, Date.now(), connection);
  broadcast(context, peer, { type: "leave", from: senderOf(peer) });
}

/** Whether a socket sent presence within presenceLimits.expiryMs. */
const heard = (seat: Seat, now: number) =>
  seat.heardAt !== undefined && now - seat.heardAt < presenceLimits.expiryMs;

/** Each actor here now, once, by name; the edge names them. */
export type ListPresenceResult = Result<readonly ActorId[], Denied>;

/**
 * Who has the artifact open now, for whoever may list its people (a visit may not: labels are often
 * emails). Here means an open socket that sent a presence message within presenceLimits.expiryMs,
 * whose credential holds, and that may still read the artifact. A page that never shares presence,
 * such as an agent's idle stream, is not listed, and a page gone quiet drops out as it does from
 * the SDK's peers. A candidate whose credential was last confirmed more than recheckMs ago is
 * confirmed now, in one directory call, as the relay confirms a recipient; one the directory ends
 * closes with 4401, and one it does not answer for is left out until a later check succeeds.
 */
export async function listPresence(
  context: ObjectContext,
  caller: ActorCaller,
): Promise<ListPresenceResult> {
  const { sql } = context.storage;
  const gate = () =>
    decideArtifact(
      "people.list",
      roleOf(sql, caller),
      caller.credential,
      headBindings(sql),
      "live",
    );
  const decision = gate();
  if (!decision.ok) return decision;
  const asked = Date.now();
  const readsBefore = reader(sql);
  const due = peersOf(context).filter(
    ({ seat, subscriber }) => heard(seat, asked) && overdue(seat, asked) && readsBefore(subscriber),
  );
  if (due.length > 0) await confirm(context, due, asked);
  // Decided again after the wait: the caller's grant, a reader's or the head may have changed, a
  // confirmation moved checkedAt, and a socket may have closed.
  const after = gate();
  if (!after.ok) return after;
  const reads = reader(sql);
  const now = Date.now();
  const present = new Map<ActorId, string>();
  for (const { seat, subscriber } of peersOf(context))
    if (heard(seat, now) && !overdue(seat, now) && reads(subscriber))
      present.set(subscriber.actor, seat.label);
  // The runtime hands sockets back in no promised order, so the list is sorted, and a bar that
  // reads it again does not shuffle its faces.
  const sorted = [...present].toSorted(
    ([a, one], [b, other]) => one.localeCompare(other) || (a < b ? -1 : a > b ? 1 : 0),
  );
  return { ok: true, value: sorted.map(([actor]) => actor) };
}

/**
 * A delivery confirmed this socket's credential with the directory at `at`: its seat counts as
 * checked from then on, as after the relay's own check.
 */
export function confirmedAt(socket: WebSocket, at: number): void {
  update(socket, (seat) => ({ ...seat, checkedAt: Math.max(seat.checkedAt, at) }));
}
