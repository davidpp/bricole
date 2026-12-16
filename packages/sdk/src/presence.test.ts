import { describe, expect, test } from "bun:test";
import { presenceLimits } from "@bricole/protocol/constants";
import { BricoleError } from "./errors";
import { openLive, type Socket } from "./live";
import { keepAliveGap, peerExpiry, sendGap, type Clock, type Peer } from "./presence";

// Presence over the page's stream, against a socket and a clock the test drives: what reaches the
// wire, when, and what the page learns of the others.

class TestSocket implements Socket {
  readonly listeners = new Map<string, ((event: never) => void)[]>();
  readonly sent: unknown[] = [];
  closedWith: number | undefined;
  addEventListener(type: string, listener: (event: never) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(code?: number): void {
    this.closedWith = code ?? 1000;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
  /** What the host would deliver on the platform's channel. */
  deliver(event: unknown): void {
    this.emit("message", {
      data: JSON.stringify({ channel: "bricole", event }),
    });
  }
}

class TestClock implements Clock {
  time = 0;
  private timers: { at: number; run: () => void }[] = [];
  now = () => this.time;
  later = (run: () => void, ms: number) => {
    const timer = { at: this.time + ms, run };
    this.timers.push(timer);
    return () => void (this.timers = this.timers.filter((t) => t !== timer));
  };
  advance(ms: number): void {
    const until = this.time + ms;
    for (;;) {
      const next = this.timers.filter((t) => t.at <= until).toSorted((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      this.timers = this.timers.filter((t) => t !== next);
      this.time = next.at;
      next.run();
    }
    this.time = until;
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function harness() {
  const sockets: TestSocket[] = [];
  const clock = new TestClock();
  const live = openLive({
    url: "wss://art-x.example.invalid/__bricole/events",
    revision: 3,
    reconcile: async () => ({ live: true, revision: 3 }),
    connect: () => {
      const socket = new TestSocket();
      sockets.push(socket);
      return socket;
    },
    delay: () => 0,
    clock,
  });
  const seen: string[] = [];
  const presence = live.presence({
    onPeer: (peer) => seen.push(`peer ${peer.label} ${JSON.stringify(peer.state)}`),
    onLeave: (peer) => seen.push(`leave ${peer.label}`),
  });
  return { live, presence, sockets, clock, seen };
}

const ada = { actor: "act_ada", label: "Ada Fictional", connection: "c-ada" };
const bo = { actor: "act_bo", label: "Bo Example", connection: "c-bo" };
const frame = (data: unknown) => ({ type: "presence", data });

/** A peer that sends its state, then the same state again a gap later, as a keep-alive does. */
function keptAlive(socket: TestSocket, clock: TestClock, from: typeof ada, data: unknown): void {
  socket.deliver({ type: "presence", from, data });
  clock.advance(keepAliveGap);
  socket.deliver({ type: "presence", from, data });
}

describe("sending this page's state", () => {
  test("waits for the socket to open, then sends the latest state set before it", () => {
    const { presence, sockets } = harness();
    presence.set({ at: 1 });
    presence.set({ at: 2 });
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.sent).toEqual([]);
    sockets[0]!.emit("open");
    expect(sockets[0]!.sent).toEqual([frame({ at: 2 })]);
  });

  test("throttles to the host's rate and coalesces a burst to its latest state", () => {
    const { presence, sockets, clock } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    presence.set(1);
    for (let i = 2; i <= 10; i++) {
      clock.advance(5);
      presence.set(i);
    }
    // The first goes at once; the nine after it within one gap collapse to the last.
    expect(socket.sent).toEqual([frame(1)]);
    clock.advance(sendGap);
    expect(socket.sent).toEqual([frame(1), frame(10)]);
    clock.advance(sendGap * 10);
    expect(socket.sent).toHaveLength(2);
  });

  test("a page setting its state continuously stays within the host's sustained rate", () => {
    const { presence, sockets, clock } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    for (let ms = 0; ms < 5000; ms++) {
      presence.set(ms);
      clock.advance(1);
    }
    expect(socket.sent.length).toBeLessThanOrEqual(5 * presenceLimits.perSecond + 1);
    expect(socket.sent.length).toBeGreaterThanOrEqual(5 * presenceLimits.perSecond - 1);
    // The last state set reaches the others once the gap passes.
    clock.advance(sendGap);
    expect(socket.sent.at(-1)).toEqual(frame(4999));
  });

  test("refuses a state over the byte cap or not JSON, and sends nothing", () => {
    const { presence, sockets } = harness();
    sockets[0]!.emit("open");
    const big = "x".repeat(presenceLimits.bytes);
    expect(() => presence.set(big)).toThrow(BricoleError);
    expect(() => presence.set(undefined as never)).toThrow(BricoleError);
    // The cap counts UTF-8 bytes of the whole frame, not characters.
    const accents = "é".repeat(Math.floor((presenceLimits.bytes - 30) / 2) + 20);
    expect(() => presence.set(accents)).toThrow(BricoleError);
    expect(sockets[0]!.sent).toEqual([]);
    presence.set("ok");
    expect(sockets[0]!.sent).toEqual([frame("ok")]);
  });

  test("one presence per page, until it stops", () => {
    const { live, presence } = harness();
    expect(() => live.presence()).toThrow(BricoleError);
    presence.stop();
    expect(() => live.presence().stop()).not.toThrow();
  });
});

describe("the others", () => {
  test("a peer appears with its first message, updates, and leaves; the list follows", () => {
    const { presence, sockets, seen } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    socket.deliver({ type: "presence", from: ada, data: { x: 1 } });
    socket.deliver({ type: "presence", from: ada, data: { x: 2 } });
    socket.deliver({ type: "presence", from: bo, data: null });
    expect(presence.peers().map((p: Peer) => [p.label, p.state])).toEqual([
      ["Ada Fictional", { x: 2 }],
      ["Bo Example", null],
    ]);
    socket.deliver({ type: "leave", from: ada });
    socket.deliver({
      type: "leave",
      from: { ...ada, connection: "c-unknown" },
    });
    expect(presence.peers().map((p) => p.label)).toEqual(["Bo Example"]);
    expect(seen).toEqual([
      'peer Ada Fictional {"x":1}',
      'peer Ada Fictional {"x":2}',
      "peer Bo Example null",
      "leave Ada Fictional",
    ]);
  });

  test("a peer sending the same state again is no change to this page", () => {
    const { sockets, seen } = harness();
    sockets[0]!.emit("open");
    sockets[0]!.deliver({ type: "presence", from: ada, data: { x: 1 } });
    sockets[0]!.deliver({ type: "presence", from: ada, data: { x: 1 } });
    sockets[0]!.deliver({ type: "presence", from: ada, data: { x: 2 } });
    expect(seen).toEqual(['peer Ada Fictional {"x":1}', 'peer Ada Fictional {"x":2}']);
  });

  test("one person's two tabs are two peers", () => {
    const { presence, sockets } = harness();
    sockets[0]!.emit("open");
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    sockets[0]!.deliver({
      type: "presence",
      from: { ...ada, connection: "c-ada-2" },
      data: 2,
    });
    expect(presence.peers()).toHaveLength(2);
  });

  test("a newcomer gets this page's state again, once, and an update from a known peer sends nothing", () => {
    const { presence, sockets, clock } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    presence.set({ here: true });
    clock.advance(1000);
    socket.deliver({ type: "presence", from: ada, data: 1 });
    clock.advance(sendGap);
    expect(socket.sent).toEqual([frame({ here: true }), frame({ here: true })]);
    socket.deliver({ type: "presence", from: ada, data: 2 });
    clock.advance(1000);
    expect(socket.sent).toHaveLength(2);
  });

  test("a page that never set a state stays silent when someone appears", () => {
    const { sockets, clock } = harness();
    sockets[0]!.emit("open");
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    clock.advance(1000);
    expect(sockets[0]!.sent).toEqual([]);
  });

  test("ignores the platform's other events and malformed senders", () => {
    const { presence, sockets, seen } = harness();
    sockets[0]!.emit("open");
    sockets[0]!.deliver({ type: "published", revision: 4 });
    sockets[0]!.deliver({
      type: "presence",
      from: { actor: "act_x" },
      data: 1,
    });
    sockets[0]!.deliver({
      type: "presence",
      from: { ...ada, connection: "" },
      data: 1,
    });
    expect(presence.peers()).toEqual([]);
    expect(seen).toEqual([]);
  });
});

describe("after a dropped stream", () => {
  test("forgets the peers, sends the state on the new socket, and hears the others again", async () => {
    const { presence, sockets, clock, seen } = harness();
    sockets[0]!.emit("open");
    presence.set({ here: 1 });
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    clock.advance(1000);
    sockets[0]!.emit("close", { code: 1006 });
    expect(presence.peers()).toEqual([]);
    expect(seen.at(-1)).toBe("leave Ada Fictional");
    // A state set while the stream is down is the one the new socket sends.
    presence.set({ here: 2 });
    await tick();
    expect(sockets).toHaveLength(2);
    sockets[1]!.emit("open");
    expect(sockets[1]!.sent).toEqual([frame({ here: 2 })]);
    // To Ada this page is a new connection, so she sends hers again. To this page she is new too,
    // so it answers once; to her it is known by then, so the exchange ends there.
    sockets[1]!.deliver({ type: "presence", from: ada, data: 1 });
    sockets[1]!.deliver({ type: "presence", from: ada, data: 2 });
    clock.advance(1000);
    expect(presence.peers().map((p) => [p.label, p.state])).toEqual([["Ada Fictional", 2]]);
    expect(sockets[1]!.sent).toEqual([frame({ here: 2 }), frame({ here: 2 })]);
  });

  test("stop keeps the stream for other subscribers but sends nothing more", () => {
    const { live, presence, sockets, clock } = harness();
    const events: unknown[] = [];
    live.subscribe("app", (event) => events.push(event));
    sockets[0]!.emit("open");
    presence.set(1);
    presence.stop();
    presence.set(2);
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    clock.advance(1000);
    expect(sockets[0]!.sent).toEqual([frame(1)]);
    expect(presence.peers()).toEqual([]);
    expect(sockets[0]!.closedWith).toBeUndefined();
  });
});

describe("stopping and starting again on an open socket", () => {
  // To the others this page is the same connection, so none of them speaks again for it: what was
  // heard on the socket has to outlive the presence that heard it.
  test("the new presence knows the peers already heard, and those heard while stopped", async () => {
    const { live, presence, sockets } = harness();
    live.subscribe("app", () => {});
    sockets[0]!.emit("open");
    presence.set(1);
    sockets[0]!.deliver({ type: "presence", from: ada, data: "a" });
    presence.stop();
    sockets[0]!.deliver({ type: "presence", from: bo, data: "b" });
    const seen: string[] = [];
    const again = live.presence({
      onPeer: (peer) => seen.push(`peer ${peer.label}`),
      onLeave: (peer) => seen.push(`leave ${peer.label}`),
    });
    expect(again.peers().map((p) => [p.label, p.state])).toEqual([
      ["Ada Fictional", "a"],
      ["Bo Example", "b"],
    ]);
    await tick();
    expect(seen).toEqual(["peer Ada Fictional", "peer Bo Example"]);
    sockets[0]!.deliver({ type: "leave", from: ada });
    expect(seen.at(-1)).toBe("leave Ada Fictional");
    expect(again.peers().map((p) => p.label)).toEqual(["Bo Example"]);
    expect(sockets).toHaveLength(1);
  });

  test("restarting in a loop sends within the host's rate, and the last state still goes", () => {
    const { live, presence, sockets, clock } = harness();
    live.subscribe("app", () => {});
    const socket = sockets[0]!;
    socket.emit("open");
    presence.stop();
    let last = presence;
    for (let ms = 0; ms < 2000; ms++) {
      last = live.presence();
      last.set(ms);
      if (ms < 1999) last.stop();
      clock.advance(1);
    }
    // Restarts never refill the budget: at most one send per gap, as for a single presence.
    expect(socket.sent.length).toBeLessThanOrEqual(2 * presenceLimits.perSecond + 1);
    clock.advance(sendGap);
    expect(socket.sent.at(-1)).toEqual(frame(1999));
  });

  test("a stopped presence sends nothing it had pending", () => {
    const { live, presence, sockets, clock } = harness();
    live.subscribe("app", () => {});
    sockets[0]!.emit("open");
    presence.set(1);
    presence.set(2);
    presence.stop();
    clock.advance(1000);
    // Nor does a newcomer make the stopped page answer.
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    clock.advance(1000);
    expect(sockets[0]!.sent).toEqual([frame(1)]);
  });
});

describe("no handler runs after stop", () => {
  test("handlers reused across a stop and a start hear each peer once", async () => {
    const { live, presence, sockets } = harness();
    live.subscribe("app", () => {});
    sockets[0]!.emit("open");
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    sockets[0]!.deliver({ type: "presence", from: bo, data: 1 });
    presence.stop();
    const seen: string[] = [];
    const handlers = { onPeer: (peer: Peer) => seen.push(peer.label) };
    live.presence(handlers).stop();
    live.presence(handlers);
    await tick();
    expect(seen).toEqual(["Ada Fictional", "Bo Example"]);
  });

  test("a drop while stopped leaves the next presence with nobody", () => {
    const { live, presence, sockets } = harness();
    live.subscribe("app", () => {});
    sockets[0]!.emit("open");
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    presence.stop();
    sockets[0]!.emit("close", { code: 1006 });
    expect(live.presence().peers()).toEqual([]);
  });

  test("a handler that stops presence during a drop is the last one called", () => {
    const { live, presence, sockets } = harness();
    live.subscribe("app", () => {});
    presence.stop();
    const calls: string[] = [];
    const own = live.presence({
      onLeave: (peer) => {
        calls.push(peer.label);
        own.stop();
      },
    });
    sockets[0]!.emit("open");
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    sockets[0]!.deliver({ type: "presence", from: bo, data: 1 });
    sockets[0]!.emit("close", { code: 1006 });
    expect(calls).toEqual(["Ada Fictional"]);
  });

  test("peers replayed on start are not told once the presence stopped", async () => {
    const { live, presence, sockets } = harness();
    live.subscribe("app", () => {});
    sockets[0]!.emit("open");
    sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
    presence.stop();
    const seen: string[] = [];
    live.presence({ onPeer: (peer) => seen.push(peer.label) }).stop();
    await tick();
    expect(seen).toEqual([]);
  });
});

test("set serializes the state once", () => {
  const { presence, sockets } = harness();
  sockets[0]!.emit("open");
  let reads = 0;
  presence.set({ toJSON: () => ++reads } as never);
  expect(reads).toBe(1);
  expect(sockets[0]!.sent).toEqual([frame(1)]);
});

describe("keeping alive and expiring", () => {
  // A leave the host could not deliver must not keep a peer forever: a page with a state sends it
  // again when quiet, and a peer silent for longer than several of those gaps is dropped.
  test("a quiet page sends its state again every gap, well within the host's rate", () => {
    const { presence, sockets, clock } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    presence.set({ here: true });
    clock.advance(keepAliveGap - 1);
    expect(socket.sent).toHaveLength(1);
    clock.advance(1);
    expect(socket.sent).toEqual([frame({ here: true }), frame({ here: true })]);
    clock.advance(keepAliveGap * 3);
    expect(socket.sent).toHaveLength(5);
    expect(keepAliveGap).toBeGreaterThan(1000 / presenceLimits.perSecond);
  });

  test("a page that keeps setting its state sends no extra frame", () => {
    const { presence, sockets, clock } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    for (let i = 0; i < 5; i++) {
      presence.set(i);
      clock.advance(keepAliveGap - 1);
    }
    expect(socket.sent).toEqual([0, 1, 2, 3, 4].map(frame));
  });

  test("sends nothing to keep alive without a state, after stop, or while the socket is down", async () => {
    const quiet = harness();
    quiet.sockets[0]!.emit("open");
    quiet.clock.advance(keepAliveGap * 3);
    expect(quiet.sockets[0]!.sent).toEqual([]);

    const stopped = harness();
    stopped.live.subscribe("app", () => {});
    stopped.sockets[0]!.emit("open");
    stopped.presence.set(1);
    stopped.presence.stop();
    stopped.clock.advance(keepAliveGap * 3);
    expect(stopped.sockets[0]!.sent).toEqual([frame(1)]);

    const down = harness();
    down.sockets[0]!.emit("open");
    down.presence.set(1);
    down.sockets[0]!.emit("close", { code: 1006 });
    down.clock.advance(keepAliveGap * 3);
    expect(down.sockets[0]!.sent).toEqual([frame(1)]);
    await tick();
    // The new socket sends the state on open, and keeps it alive from there.
    down.sockets[1]!.emit("open");
    down.clock.advance(keepAliveGap);
    expect(down.sockets[1]!.sent).toEqual([frame(1), frame(1)]);
  });

  test("a peer heard from again, even with the same state, stays", () => {
    const { presence, sockets, clock, seen } = harness();
    sockets[0]!.emit("open");
    for (let ms = 0; ms < peerExpiry * 3; ms += keepAliveGap) {
      sockets[0]!.deliver({ type: "presence", from: ada, data: 1 });
      clock.advance(keepAliveGap);
    }
    expect(presence.peers().map((p) => p.label)).toEqual(["Ada Fictional"]);
    expect(seen).toEqual(["peer Ada Fictional 1"]);
  });

  test("a peer that kept alive and fell silent leaves, and a late leave for it changes nothing", () => {
    const { presence, sockets, clock, seen } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    keptAlive(socket, clock, ada, 1);
    socket.deliver({ type: "presence", from: bo, data: 1 });
    clock.advance(keepAliveGap);
    socket.deliver({ type: "presence", from: bo, data: 1 });
    clock.advance(peerExpiry - keepAliveGap - 1);
    expect(presence.peers()).toHaveLength(2);
    clock.advance(1);
    expect(presence.peers().map((p) => p.label)).toEqual(["Bo Example"]);
    expect(seen.at(-1)).toBe("leave Ada Fictional");
    socket.deliver({ type: "leave", from: ada });
    expect(seen.filter((line) => line === "leave Ada Fictional")).toHaveLength(1);
    clock.advance(peerExpiry);
    expect(presence.peers()).toEqual([]);
    expect(seen.at(-1)).toBe("leave Bo Example");
  });

  test("a peer that never kept alive stays until its leave, as on an older SDK", () => {
    const { presence, sockets, clock, seen } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    // Sent once, then changes, then the same state again at once for a newcomer: none of it is a
    // keep-alive.
    socket.deliver({ type: "presence", from: ada, data: 1 });
    clock.advance(peerExpiry);
    socket.deliver({ type: "presence", from: ada, data: 2 });
    clock.advance(1000);
    socket.deliver({ type: "presence", from: ada, data: 2 });
    clock.advance(peerExpiry * 3);
    expect(presence.peers().map((p) => [p.label, p.state])).toEqual([["Ada Fictional", 2]]);
    socket.deliver({ type: "leave", from: ada });
    expect(seen).toEqual(["peer Ada Fictional 1", "peer Ada Fictional 2", "leave Ada Fictional"]);
  });

  test("an expired peer that speaks again is a newcomer, and this page answers it", () => {
    const { presence, sockets, clock, seen } = harness();
    const socket = sockets[0]!;
    socket.emit("open");
    presence.set("me");
    keptAlive(socket, clock, ada, 1);
    clock.advance(peerExpiry);
    expect(presence.peers()).toEqual([]);
    const sends = socket.sent.length;
    socket.deliver({ type: "presence", from: ada, data: 1 });
    clock.advance(sendGap);
    expect(seen).toEqual(["peer Ada Fictional 1", "leave Ada Fictional", "peer Ada Fictional 1"]);
    expect(socket.sent.length).toBe(sends + 1);
  });

  test("a peer that expires while presence is stopped is not replayed to the next one", async () => {
    const { live, presence, sockets, clock } = harness();
    live.subscribe("app", () => {});
    sockets[0]!.emit("open");
    keptAlive(sockets[0]!, clock, ada, 1);
    presence.stop();
    clock.advance(peerExpiry);
    const seen: string[] = [];
    const again = live.presence({ onPeer: (peer) => seen.push(peer.label) });
    await tick();
    expect(again.peers()).toEqual([]);
    expect(seen).toEqual([]);
  });

  test("a dropped stream forgets which peers kept alive and cancels their expiries", async () => {
    const { presence, sockets, clock, seen } = harness();
    sockets[0]!.emit("open");
    keptAlive(sockets[0]!, clock, ada, 1);
    sockets[0]!.emit("close", { code: 1006 });
    clock.advance(peerExpiry * 2);
    expect(seen).toEqual(["peer Ada Fictional 1", "leave Ada Fictional"]);
    // On the new socket Ada has to show it keeps alive again before she can expire.
    await tick();
    sockets[1]!.emit("open");
    sockets[1]!.deliver({ type: "presence", from: ada, data: 1 });
    clock.advance(peerExpiry * 2);
    expect(presence.peers().map((p) => p.label)).toEqual(["Ada Fictional"]);
  });
});
