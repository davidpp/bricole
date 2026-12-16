import { keepAliveGap, second, presenceLimits } from "@bricole/protocol/constants";
import { BricoleError } from "./errors";
import type { Json, PresenceSender } from "./types";

// Presence on top of the page's stream: the page holds one small state of
// its own, and the host relays it to everyone else on the artifact, stamped with who sent it. The
// SDK keeps sends under the host's rate limit by sending only the latest state, at most once per
// interval, and sends it again whenever the others could have missed it: on every socket open, and
// when a connection it has not heard from before speaks, since the host has no join event.
//
// A leave the host could not deliver (a directory check that failed, a client gone off the network
// unnoticed) must not keep a peer forever. So a page with a state sends it again after a quiet
// `keepAliveGap`, and a peer this page has heard nothing from for `peerExpiry` is dropped as if it
// had left. The expiry spans several gaps because a hidden tab's timers may run only once a minute;
// a tab the browser freezes for longer still drops, and comes back as a newcomer when it wakes.
//
// Only a peer that has shown it keeps alive can expire: pages of one artifact may run an older
// bundle whose SDK never re-sends, and those would drop while still open. Nothing on the wire says
// which SDK a peer runs, so the sign is its state arriving unchanged after a quiet spell, as a
// keep-alive does. A peer without that sign stays until its leave, as before keep-alives.
//
// What the host ties to a socket lives here as long as the stream does, not as long as one
// presence: the peers heard on the open socket, which a presence started again on it cannot hear
// again because to the others this page is no newcomer, and the send budget, since the host's
// bucket for the socket does not refill when a presence stops.

/** Someone else on this artifact, as the host named them, with the last state they sent. */
export type Peer = PresenceSender & { readonly state: Json };

export type PresenceHandlers = {
  /** A peer appeared or sent a new state; on start, once for each peer already heard. */
  readonly onPeer?: (peer: Peer) => void;
  /**
   * A peer's page closed its stream, it kept alive and then fell silent for `peerExpiry`, or this
   * page's stream dropped and the list started again.
   */
  readonly onLeave?: (peer: Peer) => void;
};

export type Presence = {
  /**
   * Shares this page's state with everyone else on the artifact, replacing the last one. Sends are
   * coalesced: a burst of calls sends the latest. Throws `invalid-request` when the state is not
   * JSON or the message would exceed the host's byte cap; nothing is sent then.
   */
  set(state: Json): void;
  /** Everyone else heard from, one entry per page: one person's two tabs are two peers. */
  peers(): readonly Peer[];
  /**
   * Stops listening and sharing. Others keep this page's last state until its stream closes, or
   * until `peerExpiry` passes without a send once they have seen it keep alive.
   */
  stop(): void;
};

/** What the stream hands presence for its whole life; `live.ts` calls each as the socket goes. */
export type PresenceHub = {
  /** Every event the open socket brought on the platform's channel. */
  receive(event: Json): void;
  /** A socket opened: a new connection to the others. */
  opened(): void;
  /** The open socket closed, for any reason. */
  dropped(): void;
  /** Starts this page's one presence; throws `invalid-request` while another runs. */
  start(handlers: PresenceHandlers): Presence;
};

export type Clock = {
  now(): number;
  later(run: () => void, ms: number): () => void;
};

const realClock: Clock = {
  // Elapsed time only, so a clock that never steps back.
  now: () => performance.now(),
  later: (run, ms) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/** The gap between two sends: the host's sustained rate, which its burst absorbs any jitter of. */
export const sendGap = Math.ceil(second / presenceLimits.perSecond);

/** How long a page with a state stays quiet before sending it again, for the others' expiry. */
export { keepAliveGap };

/** How long a peer may stay silent before this page drops it: several keep-alives missed. */
export const peerExpiry = presenceLimits.expiryMs;

const encoder = new TextEncoder();

/** The presence of one stream; `send` writes on its open socket, false when none is open. */
export function openPresenceHub(
  send: (text: string) => boolean,
  clock: Clock = realClock,
): PresenceHub {
  // The socket's: the others heard on it, cleared when it drops.
  const peers = new Map<string, Peer>();
  /** Each peer's state as it arrived, to tell a re-send from a change. */
  const sentAs = new Map<string, string>();
  /** When each peer last spoke, to tell a keep-alive from a re-send to a newcomer. */
  const heardAt = new Map<string, number>();
  /** The peers seen keeping alive: only these expire. */
  const keepsAlive = new Set<string>();
  /** Each such peer's expiry, pushed back whenever it speaks. */
  const expiries = new Map<string, () => void>();
  // The stream's: one budget across every presence started on it.
  let lastSent = -Infinity;
  // The running presence's: its own token, since an app may hand the same handlers to the next.
  let running: { readonly handlers: PresenceHandlers } | undefined;
  /** The last state set, as the frame that carries it; undefined until the page sets one. */
  let frame: string | undefined;
  /** Whether the open socket has not yet received the current frame. */
  let pending = false;
  let cancel: (() => void) | undefined;
  /** The keep-alive, due `keepAliveGap` after the last send. */
  let cancelKeepAlive: (() => void) | undefined;

  const flush = () => {
    cancel = undefined;
    if (!pending || frame === undefined) return;
    const wait = lastSent + sendGap - clock.now();
    if (wait > 0) {
      cancel = clock.later(flush, wait);
      return;
    }
    // With no socket open the frame stays pending, and the next open sends it.
    if (!send(frame)) return;
    pending = false;
    lastSent = clock.now();
    cancelKeepAlive?.();
    cancelKeepAlive = clock.later(() => {
      cancelKeepAlive = undefined;
      if (frame !== undefined) sendSoon();
    }, keepAliveGap);
  };
  const sendSoon = () => {
    pending = true;
    if (cancel === undefined) flush();
  };

  /** Tells a presence while it still runs: a handler before may have stopped it. */
  const tell = (
    to: { readonly handlers: PresenceHandlers } | undefined,
    run: (handlers: PresenceHandlers) => void,
  ) => {
    if (to !== undefined && running === to) call(() => run(to.handlers));
  };

  const forget = (connection: string) => {
    peers.delete(connection);
    sentAs.delete(connection);
    heardAt.delete(connection);
    keepsAlive.delete(connection);
    expiries.get(connection)?.();
    expiries.delete(connection);
  };
  /** A presence message from a peer; `unchanged` when it repeats the state last heard. */
  const heardFrom = (connection: string, unchanged: boolean) => {
    const now = clock.now();
    const before = heardAt.get(connection);
    heardAt.set(connection, now);
    // The keep-alive comes a full gap after a send, or later; half a gap leaves room for jitter.
    if (unchanged && before !== undefined && now - before >= keepAliveGap / 2)
      keepsAlive.add(connection);
    if (!keepsAlive.has(connection)) return;
    expiries.get(connection)?.();
    expiries.set(
      connection,
      clock.later(() => {
        const peer = peers.get(connection);
        expiries.delete(connection);
        if (peer === undefined) return;
        forget(connection);
        tell(running, (handlers) => handlers.onLeave?.(peer));
      }, peerExpiry),
    );
  };

  return {
    receive(event) {
      const message = presenceEvent(event);
      if (message === undefined) return;
      const { connection } = message.from;
      const to = running;
      if (message.type === "leave") {
        const peer = peers.get(connection);
        if (peer === undefined) return;
        forget(connection);
        tell(to, (handlers) => handlers.onLeave?.(peer));
        return;
      }
      const known = peers.has(connection);
      const text = JSON.stringify(message.data);
      const unchanged = known && sentAs.get(connection) === text;
      heardFrom(connection, unchanged);
      // A peer sends its state again for newcomers and to stay alive; to this page that is no change.
      if (unchanged) return;
      const peer: Peer = { ...message.from, state: message.data };
      peers.set(connection, peer);
      sentAs.set(connection, text);
      tell(to, (handlers) => handlers.onPeer?.(peer));
      // A page this one has not heard from may have opened after this page last sent.
      if (!known && frame !== undefined) sendSoon();
    },
    opened() {
      if (frame !== undefined) sendSoon();
    },
    dropped() {
      // Leaves sent while the socket was down are never replayed, so the list starts again.
      const gone = [...peers.values()];
      for (const peer of gone) forget(peer.connection);
      cancelKeepAlive?.();
      cancelKeepAlive = undefined;
      const to = running;
      for (const peer of gone) tell(to, (handlers) => handlers.onLeave?.(peer));
    },
    start(handlers) {
      // One state per page: the host knows a page by its socket, and two would overwrite each other.
      if (running !== undefined)
        throw new BricoleError(
          "invalid-request",
          "This page already shares a presence state. Stop it before starting another.",
        );
      const self = { handlers };
      running = self;
      let stopped = false;
      // The peers already heard on this socket will not speak again for this page: tell them now,
      // once the caller holds the presence.
      const already = [...peers.values()];
      if (already.length > 0)
        queueMicrotask(() => {
          for (const peer of already)
            if (peers.get(peer.connection) === peer) tell(self, (to) => to.onPeer?.(peer));
        });
      return {
        set(state) {
          if (stopped) return;
          let data: string | undefined;
          try {
            data = JSON.stringify(state);
          } catch {
            data = undefined;
          }
          // A state that serializes to nothing, as undefined does, would leave the frame without data.
          if (data === undefined)
            throw new BricoleError("invalid-request", "A presence state must be a JSON value.");
          const text = `{"type":"presence","data":${data}}`;
          const bytes = encoder.encode(text).length;
          if (bytes > presenceLimits.bytes)
            throw new BricoleError(
              "invalid-request",
              `This presence state is ${bytes} bytes once sent; the host takes at most ${presenceLimits.bytes}. Share less, or keep the rest in the app's data.`,
            );
          frame = text;
          sendSoon();
        },
        peers: () => (stopped ? [] : [...peers.values()]),
        stop() {
          if (stopped) return;
          stopped = true;
          running = undefined;
          frame = undefined;
          pending = false;
          cancel?.();
          cancel = undefined;
          cancelKeepAlive?.();
          cancelKeepAlive = undefined;
        },
      };
    },
  };
}

type PresenceMessage =
  | {
      readonly type: "presence";
      readonly from: PresenceSender;
      readonly data: Json;
    }
  | { readonly type: "leave"; readonly from: PresenceSender };

/** A presence or leave event on the platform's channel, else undefined. */
function presenceEvent(event: Json): PresenceMessage | undefined {
  if (typeof event !== "object" || event === null || Array.isArray(event)) return undefined;
  const from = senderOf(event["from"]);
  if (from === undefined) return undefined;
  if (event["type"] === "leave") return { type: "leave", from };
  if (event["type"] === "presence" && "data" in event)
    return { type: "presence", from, data: event["data"] as Json };
  return undefined;
}

function senderOf(value: Json | undefined): PresenceSender | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { actor, label, connection } = value;
  if (typeof actor !== "string" || typeof label !== "string" || typeof connection !== "string")
    return undefined;
  if (connection === "") return undefined;
  return { actor: actor as PresenceSender["actor"], label, connection };
}

function call(run: () => void): void {
  try {
    run();
  } catch (error) {
    console.error("a presence handler failed", error);
  }
}
