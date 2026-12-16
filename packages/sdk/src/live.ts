import { closeCodes, platformChannel } from "@bricole/protocol/constants";
import { BricoleError, type ErrorCode } from "./errors";
import { openPresenceHub, type Clock, type Presence, type PresenceHandlers } from "./presence";
import type { Json } from "./types";

// The browser's end of an artifact's event stream: one WebSocket for every channel
// the page subscribes to, opened on the first subscription and closed with the last. Delivery is
// at most once and nothing is replayed, so after a drop the SDK reconnects with backoff, and once
// the new socket is open it reconciles what it owns, the revision, and tells the app to refetch
// the rest through its own routes.

/** What a close tells the client to do. */
export type AfterClose = "reconnect" | "stop";

/**
 * 4401 (the credential ended), 4403 (the grant is gone) and 4410 (live was removed) stop the
 * stream; anything else, 1006 included, is a drop to reconnect from. A page cannot authenticate
 * again by itself: the shell runs the entry again when the reader reloads.
 */
export function afterClose(code: number): AfterClose {
  return code === closeCodes.credentialEnded ||
    code === closeCodes.grantGone ||
    code === closeCodes.liveOff
    ? "stop"
    : "reconnect";
}

/** The wait before reconnect attempt `attempt` (0, 1, …): 1 s doubling to 60 s, with jitter. */
export function retryDelay(attempt: number, random: number = Math.random()): number {
  const ceiling = Math.min(60_000, 1000 * 2 ** attempt);
  return Math.round(ceiling / 2 + (ceiling / 2) * random);
}

/** What the context says about the stream now. */
export type Reconciled =
  /**
   * live is still declared; `revision` is the head the context now reports, and `base`, for an
   * instance, the base revision it serves.
   */
  | { readonly live: true; readonly revision: number; readonly base?: Base }
  /** The head no longer declares live, or the viewer reads no stream: stay closed, as after 4410. */
  | { readonly live: false };

/** Refusals that mean this page's access ended: stay closed, as after 4401 or 4403. */
const ended: ReadonlySet<ErrorCode> = new Set([
  "unauthenticated",
  "not-found",
  "forbidden",
  "disconnected",
]);

/** The part of a WebSocket the stream uses. */
export type Socket = {
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number }) => void): void;
  close(code?: number, reason?: string): void;
  send(data: string): void;
};

export type LiveOptions = {
  readonly url: string;
  /** The revision this page runs. */
  readonly revision: number;
  /** For an instance, the base revision it served when the page connected. */
  readonly base?: Base;
  /** Reads the context again: the revision and whether live is still declared. Throws a BricoleError. */
  readonly reconcile: () => Promise<Reconciled>;
  readonly connect?: (url: string) => Socket;
  readonly delay?: (attempt: number) => number;
  /** Times presence sends; the real clock unless a test drives it. */
  readonly clock?: Clock;
};

export type Live = {
  subscribe(channel: string, onEvent: (event: Json) => void): () => void;
  /**
   * Called after the stream came back from a drop and the SDK reconciled the revision: events may
   * have been missed meanwhile, so the app reads again, through its own routes, the state it
   * watches. Returns a function that removes the handler.
   */
  onReconnect(handler: () => void): () => void;
  /** Shares a state of this page's with everyone else on the artifact (presence.ts). */
  presence(handlers?: PresenceHandlers): Presence;
};

/**
 * The stream for this page. Before reopening after a drop it asks the context whether access and
 * live still hold; once the new socket is open it reconciles again, so a publish that landed
 * between the two still reaches subscribers of the platform's channel as `{type: "published"}`.
 */
export function openLive(options: LiveOptions): Live {
  const connect: (url: string) => Socket = options.connect ?? ((url) => new WebSocket(url));
  const delay = options.delay ?? ((attempt: number) => retryDelay(attempt));
  const handlers = new Map<string, Set<(event: Json) => void>>();
  const reconnected = new Set<() => void>();
  let socket: Socket | undefined;
  /** The socket once its open event came, until it is replaced or closes: the one to send on. */
  let ready: Socket | undefined;
  // Presence lives as long as the stream: the peers heard and the send budget belong to the socket.
  const hub = openPresenceHub((text) => {
    if (ready === undefined) return false;
    try {
      ready.send(text);
      return true;
    } catch {
      return false;
    }
  }, options.clock);
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  // Each socket opened, and each time the last subscriber leaves, starts a new generation: a read
  // before a reopen belongs to the generation that started it, and does nothing once it has passed.
  let generation = 0;
  let seen = options.revision;
  // The base revision an instance serves at `seen`, as the context or a notice last named it.
  let seenBase: Base | undefined = options.base;

  const deliver = (channel: string, event: Json) => {
    for (const handler of handlers.get(channel) ?? []) call(() => handler(event));
  };
  /**
   * A revision past the last one announced, whether the stream or a reconcile saw it first, or at
   * that revision a base revision other than the last one heard, since an instance's own revision
   * stays put when its base moves: each publish and each move reaches the platform's
   * channel once. The base moves either way, as a channel moved back does, so only its
   * difference counts.
   */
  const announce = (revision: number, base?: Base) => {
    const later = revision > seen;
    const moved =
      revision === seen &&
      base !== undefined &&
      (seenBase?.artifact !== base.artifact || seenBase.revision !== base.revision);
    if (!later && !moved) return;
    seen = revision;
    seenBase = base;
    deliver(platformChannel, {
      type: "published",
      revision,
      ...(base === undefined ? {} : { base: { artifact: base.artifact, revision: base.revision } }),
    });
  };
  const wanted = () => !stopped && handlers.size > 0;
  /** The socket is gone, by a close or by this page: whoever was told it opened hears it dropped. */
  const lost = () => {
    const was = ready;
    socket = undefined;
    ready = undefined;
    if (was !== undefined) call(hub.dropped);
  };
  const closeCurrent = (reason: string) => {
    const current = socket;
    lost();
    current?.close(1000, reason);
  };
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    timer = undefined;
    closeCurrent("This page's stream ended.");
  };
  const retryLater = (run: () => void) => {
    timer = setTimeout(() => {
      timer = undefined;
      run();
    }, delay(attempt++));
  };

  /** What a refusal or a failure to answer means: stop when access ended, else try again later. */
  const failed = (error: unknown, again: () => void) => {
    if (error instanceof BricoleError && ended.has(error.code)) return stop();
    retryLater(again);
  };

  const open = (afterDrop: boolean) => {
    generation++;
    const next = connect(options.url);
    socket = next;
    next.addEventListener("open", () => {
      if (socket !== next) return;
      attempt = 0;
      ready = next;
      call(hub.opened);
      if (afterDrop && socket === next) void resync(next);
    });
    next.addEventListener("message", (message) => {
      if (socket !== next || typeof message.data !== "string") return;
      const envelope = parsed(message.data);
      if (envelope === undefined) return;
      const notice = publishedNotice(envelope);
      if (notice !== undefined) return announce(notice.revision, notice.base);
      // Presence hears the platform's channel whether or not a presence runs, as the socket does.
      if (envelope.channel === platformChannel) call(() => hub.receive(envelope.event));
      deliver(envelope.channel, envelope.event);
    });
    next.addEventListener("close", (closed) => {
      if (socket !== next) return;
      lost();
      if (!wanted()) return;
      if (afterClose(closed.code) === "stop") return void (stopped = true);
      retryLater(() => void reopen());
    });
  };

  /**
   * Before reopening: open only while access and live still hold. A read that settles once its
   * generation has passed, because nobody listens or a new subscriber opened the stream since,
   * whether or not that stream has dropped again, neither retries nor opens.
   */
  const reopen = async () => {
    if (!wanted()) return;
    const started = generation;
    const current = () => wanted() && generation === started;
    let state: Reconciled;
    try {
      state = await options.reconcile();
    } catch (error) {
      if (!current()) return;
      return failed(error, () => void reopen());
    }
    if (!current()) return;
    if (!state.live) return stop();
    open(true);
  };

  /**
   * Once reopened: the revision, then the app's own state, so nothing missed while closed is lost. It
   * belongs to the socket that opened: if that socket is no longer current when the read settles,
   * because the last subscriber left or the stream closed, the read neither retries nor delivers.
   */
  const resync = async (from: Socket) => {
    if (socket !== from) return;
    let state: Reconciled;
    try {
      state = await options.reconcile();
    } catch (error) {
      if (socket !== from) return;
      return failed(error, () => void resync(from));
    }
    if (socket !== from) return;
    if (!state.live) return stop();
    announce(state.revision, state.base);
    for (const handler of reconnected) call(handler);
  };

  const live: Live = {
    subscribe(channel, onEvent) {
      const set = handlers.get(channel) ?? new Set();
      set.add(onEvent);
      handlers.set(channel, set);
      if (socket === undefined && timer === undefined && !stopped) open(false);
      return () => {
        set.delete(onEvent);
        if (set.size === 0) handlers.delete(channel);
        if (handlers.size > 0) return;
        generation++;
        clearTimeout(timer);
        timer = undefined;
        closeCurrent("No subscriber is left.");
      };
    },
    onReconnect(handler) {
      reconnected.add(handler);
      return () => void reconnected.delete(handler);
    },
    presence(presenceHandlers = {}) {
      const presence = hub.start(presenceHandlers);
      // Presence keeps the stream open while it runs, as any subscriber does.
      const unsubscribe = live.subscribe(platformChannel, () => {});
      let done = false;
      return {
        ...presence,
        stop() {
          if (done) return;
          done = true;
          presence.stop();
          unsubscribe();
        },
      };
    },
  };
  return live;
}

/** Runs an app's handler; one that throws never stops the others or the stream. */
function call(run: () => void): void {
  try {
    run();
  } catch (error) {
    console.error("a live subscriber failed", error);
  }
}

/** The base revision an instance serves, as a `published` notice or the context names it. */
export type Base = { readonly artifact: string; readonly revision: number };

/**
 * The revision of a `published` event on the platform's channel, and its base when it names a
 * well-formed one, else undefined.
 */
function publishedNotice({
  channel,
  event,
}: {
  channel: string;
  event: Json;
}): { revision: number; base?: Base } | undefined {
  if (channel !== platformChannel || typeof event !== "object" || event === null) return undefined;
  if (Array.isArray(event) || event["type"] !== "published") return undefined;
  const revision = event["revision"];
  if (typeof revision !== "number" || !Number.isSafeInteger(revision)) return undefined;
  const base = event["base"];
  if (typeof base !== "object" || base === null || Array.isArray(base)) return { revision };
  const artifact = base["artifact"];
  const baseRevision = base["revision"];
  return typeof artifact === "string" &&
    typeof baseRevision === "number" &&
    Number.isSafeInteger(baseRevision)
    ? { revision, base: { artifact, revision: baseRevision } }
    : { revision };
}

function parsed(data: string): { channel: string; event: Json } | undefined {
  try {
    const value: unknown = JSON.parse(data);
    if (typeof value !== "object" || value === null) return undefined;
    if (!("channel" in value) || typeof value.channel !== "string" || !("event" in value))
      return undefined;
    return { channel: value.channel, event: value.event as Json };
  } catch {
    return undefined;
  }
}
