import { describe, expect, test } from "bun:test";
import { BricoleError, failureOf } from "./errors";
import { openLive, type Reconciled, type Socket } from "./live";
import { read } from "./read";

// The rule for a dropped stream, run against a socket the test drives: reconnect with
// backoff, reconcile only once the new socket is open, then tell the app to refetch.

class TestSocket implements Socket {
  readonly listeners = new Map<string, ((event: never) => void)[]>();
  closedWith: number | undefined;
  readonly sent: string[] = [];
  addEventListener(type: string, listener: (event: never) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(code?: number): void {
    this.closedWith = code ?? 1000;
  }
  send(data: string): void {
    this.sent.push(data);
  }
  emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event as never);
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function harness(answers: (() => Reconciled | Promise<Reconciled>)[]) {
  const sockets: TestSocket[] = [];
  const log: string[] = [];
  const live = openLive({
    url: "wss://art-x.example.invalid/__bricole/events",
    revision: 3,
    reconcile: async () => {
      log.push(`context after ${sockets.length} sockets`);
      const next = answers.shift();
      if (next === undefined) throw new Error("no answer left");
      return next();
    },
    connect: () => {
      const socket = new TestSocket();
      sockets.push(socket);
      log.push(`socket ${sockets.length}`);
      return socket;
    },
    delay: () => 0,
  });
  return { live, sockets, log };
}

const published = (revision: number) =>
  JSON.stringify({ channel: "bricole", event: { type: "published", revision } });

const moved = (revision: number, base: number) =>
  JSON.stringify({
    channel: "bricole",
    event: { type: "published", revision, base: { artifact: "art-base", revision: base } },
  });

const base = (revision: number) => ({ artifact: "art-base", revision });

describe("after a dropped stream", () => {
  test("reconciles once the new socket is open, delivers a moved revision, then asks for a refresh", async () => {
    // Before the reopen the head is 4; a publish lands before the new socket opens, so it is 5 after.
    const { live, sockets, log } = harness([
      () => ({ live: true, revision: 4 }),
      () => ({ live: true, revision: 5 }),
    ]);
    const events: unknown[] = [];
    let refreshed = 0;
    live.subscribe("bricole", (event) => events.push(event));
    live.onReconnect(() => {
      refreshed++;
      log.push("refresh");
    });
    sockets[0]!.emit("open");
    sockets[0]!.emit("close", { code: 1006 });
    await tick();
    expect(sockets).toHaveLength(2);
    expect(refreshed).toBe(0);
    sockets[1]!.emit("open");
    await tick();
    expect(events).toEqual([{ type: "published", revision: 5 }]);
    expect(refreshed).toBe(1);
    expect(log).toEqual([
      "socket 1",
      "context after 1 sockets",
      "socket 2",
      "context after 2 sockets",
      "refresh",
    ]);
  });

  test("stays on backoff through a transient failure, and stops when access has ended", async () => {
    const { live, sockets } = harness([
      () => {
        throw new BricoleError("unavailable", "The host is restarting.");
      },
      () => ({ live: true, revision: 3 }),
      () => {
        throw new BricoleError("unauthenticated", "Sign in again.");
      },
    ]);
    live.subscribe("bricole", () => {});
    sockets[0]!.emit("open");
    sockets[0]!.emit("close", { code: 1006 });
    await tick();
    await tick();
    expect(sockets).toHaveLength(2);
    sockets[1]!.emit("open");
    await tick();
    // The context refused after the reopen: the page's access ended, so the stream closes for good.
    expect(sockets[1]!.closedWith).toBe(1000);
    sockets[1]!.emit("close", { code: 1000 });
    await tick();
    expect(sockets).toHaveLength(2);
  });

  test("a reconcile still pending when the stream ends is dropped: no retry, no result, no refresh", async () => {
    for (const end of ["last subscriber leaves", "socket closes for good"] as const) {
      // The read after the reopen stalls; the stream ends meanwhile; then the read fails, or answers.
      const settle: ((outcome: "fail" | "answer") => void)[] = [];
      const pending = () =>
        new Promise<Reconciled>((resolve, reject) =>
          settle.push((outcome) =>
            outcome === "fail"
              ? reject(new BricoleError("unavailable", "The host didn't answer within 8 s."))
              : resolve({ live: true, revision: 9 }),
          ),
        );
      for (const outcome of ["fail", "answer"] as const) {
        const { live, sockets, log } = harness([() => ({ live: true, revision: 3 }), pending]);
        const events: unknown[] = [];
        let refreshed = 0;
        const leave = live.subscribe("bricole", (event) => events.push(event));
        live.onReconnect(() => void refreshed++);
        sockets[0]!.emit("open");
        sockets[0]!.emit("close", { code: 1006 });
        await tick();
        sockets[1]!.emit("open");
        await tick();
        const reads = log.filter((line) => line.startsWith("context")).length;
        expect(reads).toBe(2);
        if (end === "last subscriber leaves") leave();
        else sockets[1]!.emit("close", { code: 4401 });
        settle.shift()!(outcome);
        await tick();
        await tick();
        expect(log.filter((line) => line.startsWith("context")).length).toBe(reads);
        expect(sockets).toHaveLength(2);
        expect(events).toEqual([]);
        expect(refreshed).toBe(0);
      }
    }
  });

  test("a publish announced on the stream is not announced again by the reconcile, nor the other way round", async () => {
    const { live, sockets } = harness([
      () => ({ live: true, revision: 4 }),
      () => ({ live: true, revision: 5 }),
    ]);
    const events: unknown[] = [];
    live.subscribe("bricole", (event) => events.push(event));
    sockets[0]!.emit("open");
    // Revision 4 is announced live, then the stream drops: the reconcile finds 4, already told.
    sockets[0]!.emit("message", { data: published(4) });
    sockets[0]!.emit("close", { code: 1006 });
    await tick();
    sockets[1]!.emit("open");
    await tick();
    // Revision 5 lands just after the reopen: the reconcile tells it first, then the stream.
    sockets[1]!.emit("message", { data: published(5) });
    expect(events).toEqual([
      { type: "published", revision: 4 },
      { type: "published", revision: 5 },
    ]);
  });

  test("a base move keeps the revision and is announced once per base revision it serves", async () => {
    const { live, sockets } = harness([]);
    const events: unknown[] = [];
    live.subscribe("bricole", (event) => events.push(event));
    sockets[0]!.emit("open");
    // The page runs revision 3; its base moves to 7, the notice comes twice, then back to 6.
    sockets[0]!.emit("message", { data: moved(3, 7) });
    sockets[0]!.emit("message", { data: moved(3, 7) });
    sockets[0]!.emit("message", { data: moved(3, 6) });
    // A notice without a base at the same revision, as an older host sends, says nothing new.
    sockets[0]!.emit("message", { data: published(3) });
    // A publish then moves the revision; its base is the next one heard.
    sockets[0]!.emit("message", { data: published(4) });
    sockets[0]!.emit("message", { data: moved(4, 6) });
    expect(events).toEqual([
      { type: "published", revision: 3, base: { artifact: "art-base", revision: 7 } },
      { type: "published", revision: 3, base: { artifact: "art-base", revision: 6 } },
      { type: "published", revision: 4 },
      { type: "published", revision: 4, base: { artifact: "art-base", revision: 6 } },
    ]);
  });

  test("a base that moved while the stream was down is announced by the reconcile, once", async () => {
    const sockets: TestSocket[] = [];
    const answers: Reconciled[] = [
      { live: true, revision: 3, base: base(7) },
      { live: true, revision: 3, base: base(8) },
    ];
    const live = openLive({
      url: "wss://art-x.example.invalid/__bricole/events",
      revision: 3,
      base: base(7),
      reconcile: async () => answers.shift() ?? { live: true, revision: 3, base: base(8) },
      connect: () => {
        const socket = new TestSocket();
        sockets.push(socket);
        return socket;
      },
      delay: () => 0,
    });
    const events: unknown[] = [];
    live.subscribe("bricole", (event) => events.push(event));
    sockets[0]!.emit("open");
    sockets[0]!.emit("close", { code: 1006 });
    await tick();
    sockets[1]!.emit("open");
    await tick();
    // The stream's own notice of the same move, arriving late, is not told again.
    sockets[1]!.emit("message", { data: moved(3, 8) });
    expect(events).toEqual([{ type: "published", revision: 3, base: base(8) }]);
  });

  test("a read before the reopen that settles after the last subscriber left leaves nothing behind", async () => {
    for (const outcome of ["fail", "answer"] as const) {
      // The read before the reopen stalls; the last subscriber leaves; then the read settles.
      let settle: (() => void) | undefined;
      const sockets: TestSocket[] = [];
      const live = openLive({
        url: "wss://art-x.example.invalid/__bricole/events",
        revision: 3,
        reconcile: () =>
          new Promise<Reconciled>((resolve, reject) => {
            settle = () =>
              outcome === "fail"
                ? reject(new BricoleError("unavailable", "The host didn't answer within 8 s."))
                : resolve({ live: true, revision: 3 });
          }),
        connect: () => {
          const socket = new TestSocket();
          sockets.push(socket);
          return socket;
        },
        // The first reconnect is immediate; any retry after it would wait far past this test.
        delay: (attempt) => (attempt === 0 ? 0 : 60_000),
      });
      const leave = live.subscribe("bricole", () => {});
      sockets[0]!.emit("open");
      sockets[0]!.emit("close", { code: 1006 });
      await tick();
      leave();
      settle!();
      await tick();
      expect(sockets).toHaveLength(1);
      // A new subscriber opens the stream at once, on one socket only.
      live.subscribe("bricole", () => {});
      expect(sockets).toHaveLength(2);
      await tick();
      expect(sockets).toHaveLength(2);
      sockets[1]!.emit("close", { code: 4401 });
    }
  });

  test("a read before the reopen that answers after a new subscriber opened the stream opens no second socket", async () => {
    let settle: (() => void) | undefined;
    const sockets: TestSocket[] = [];
    const live = openLive({
      url: "wss://art-x.example.invalid/__bricole/events",
      revision: 3,
      reconcile: () =>
        new Promise<Reconciled>((resolve) => {
          settle = () => resolve({ live: true, revision: 3 });
        }),
      connect: () => {
        const socket = new TestSocket();
        sockets.push(socket);
        return socket;
      },
      delay: () => 0,
    });
    const leave = live.subscribe("bricole", () => {});
    sockets[0]!.emit("open");
    sockets[0]!.emit("close", { code: 1006 });
    await tick();
    leave();
    live.subscribe("bricole", () => {});
    expect(sockets).toHaveLength(2);
    settle!();
    await tick();
    expect(sockets).toHaveLength(2);
    expect(sockets[1]!.closedWith).toBeUndefined();
  });

  test("a read before the reopen that settles after its replacement opened and dropped schedules nothing more", async () => {
    for (const outcome of ["fail", "answer"] as const) {
      const settle: ((outcome: "fail" | "answer") => void)[] = [];
      const sockets: TestSocket[] = [];
      let reads = 0;
      const live = openLive({
        url: "wss://art-x.example.invalid/__bricole/events",
        revision: 3,
        reconcile: () =>
          new Promise<Reconciled>((resolve, reject) => {
            reads++;
            settle.push((how) =>
              how === "fail"
                ? reject(new BricoleError("unavailable", "The host didn't answer within 8 s."))
                : resolve({ live: true, revision: 3 }),
            );
          }),
        connect: () => {
          const socket = new TestSocket();
          sockets.push(socket);
          return socket;
        },
        delay: () => 0,
      });
      // Socket 1 drops; its read before the reopen stalls.
      const leave = live.subscribe("bricole", () => {});
      sockets[0]!.emit("open");
      sockets[0]!.emit("close", { code: 1006 });
      await tick();
      expect(reads).toBe(1);
      // The last subscriber leaves, a new one opens socket 2, and socket 2 drops in turn.
      leave();
      live.subscribe("bricole", () => {});
      expect(sockets).toHaveLength(2);
      sockets[1]!.emit("open");
      sockets[1]!.emit("close", { code: 1006 });
      await tick();
      expect(reads).toBe(2);
      // The first read settles late: it belongs to a stream that is gone.
      settle[0]!(outcome);
      await tick();
      await tick();
      expect(reads).toBe(2);
      expect(sockets).toHaveLength(2);
      // The current read answers, and the stream reopens once.
      settle[1]!("answer");
      await tick();
      expect(sockets).toHaveLength(3);
      sockets[2]!.emit("close", { code: 4401 });
    }
  });

  test("stops without reopening once live is gone", async () => {
    const { live, sockets } = harness([() => ({ live: false })]);
    live.subscribe("bricole", () => {});
    sockets[0]!.emit("open");
    sockets[0]!.emit("close", { code: 1006 });
    await tick();
    expect(sockets).toHaveLength(1);
  });
});

/** Polls until `done`, so a test waits on what happened, not on a guessed duration. */
async function until(done: () => boolean, within = 2000): Promise<void> {
  const start = performance.now();
  while (!done()) {
    if (performance.now() - start > within) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** An answer whose headers and partial JSON go out, then nothing more arrives. */
const stalled = (status: number) =>
  new Response(
    new ReadableStream({
      start: (controller) => controller.enqueue(new TextEncoder().encode('{"error":')),
    }),
    { status, headers: { "Content-Type": "application/json" } },
  );

// A real server that stops answering, as a paused or wedged runtime does after completing TLS: the
// context read gives up at its deadline and the stream stays on backoff until the host is back.
describe("when the host stops answering", () => {
  const deadline = 50;
  const head = { live: true, revision: 4 } as const;

  test("a read that hangs past the deadline fails as unavailable, before and after the reopen, and the stream retries on backoff", async () => {
    let answering = false;
    const reads: { ok: boolean; ms: number; code?: string }[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: () => (answering ? Response.json(head) : new Promise<Response>(() => {})),
    });
    try {
      const url = new URL("/__bricole/context", server.url).href;
      const sockets: TestSocket[] = [];
      const attempts: number[] = [];
      let refreshed = 0;
      const live = openLive({
        url: "wss://art-x.example.invalid/__bricole/events",
        revision: 3,
        reconcile: async () => {
          const start = performance.now();
          try {
            const body = (await read(url, deadline)) as { revision: number };
            reads.push({ ok: true, ms: performance.now() - start });
            return { live: true, revision: body.revision };
          } catch (error) {
            const code = error instanceof BricoleError ? error.code : String(error);
            reads.push({ ok: false, ms: performance.now() - start, code });
            throw error;
          }
        },
        connect: () => {
          const socket = new TestSocket();
          sockets.push(socket);
          return socket;
        },
        delay: (attempt) => {
          attempts.push(attempt);
          return 0;
        },
      });
      const events: unknown[] = [];
      live.subscribe("bricole", (event) => events.push(event));
      live.onReconnect(() => void refreshed++);
      sockets[0]!.emit("open");
      sockets[0]!.emit("close", { code: 1006 });

      // Before the reopen: two reads time out, each a backoff step, then the host answers.
      await until(() => reads.length >= 2);
      expect(sockets).toHaveLength(1);
      answering = true;
      await until(() => sockets.length === 2);
      expect(reads.slice(0, 2).every((r) => !r.ok && r.ms >= deadline - 5)).toBe(true);
      expect(attempts.slice(0, 3)).toEqual([0, 1, 2]);

      // After the reopen: the read that reconciles times out too, and is retried on backoff.
      answering = false;
      const before = reads.length;
      const stepsBefore = attempts.length;
      sockets[1]!.emit("open");
      await until(() => reads.length >= before + 1);
      expect(reads[before]!.ok).toBe(false);
      expect(refreshed).toBe(0);
      answering = true;
      await until(() => refreshed === 1);
      // The open reset the backoff, so the retry after it starts again from the first step.
      expect(attempts[stepsBefore]).toBe(0);
      expect(events).toEqual([{ type: "published", revision: 4 }]);
      expect(sockets).toHaveLength(2);
      // Every read that gave up did so as transient, never as a refusal that ends the stream.
      expect(new Set(reads.filter((r) => !r.ok).map((r) => r.code))).toEqual(
        new Set(["unavailable"]),
      );
    } finally {
      await server.stop(true);
    }
  });

  test("a body that stalls after the status line is unavailable, never a refusal that ends the stream", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (request) => stalled(new URL(request.url).pathname === "/missing" ? 404 : 200),
    });
    try {
      for (const path of ["/missing", "/ok"]) {
        const failure = await read(new URL(path, server.url).href, deadline).catch(
          (error) => error,
        );
        expect(failure).toBeInstanceOf(BricoleError);
        expect((failure as BricoleError).code).toBe("unavailable");
      }
    } finally {
      await server.stop(true);
    }
  });
});

describe("failureOf", () => {
  test("keeps a 5xx without JSON transient, and reads a 404 without JSON as no Bricole host", () => {
    expect(failureOf(503, undefined).code).toBe("unavailable");
    expect(failureOf(502, undefined).code).toBe("unavailable");
    expect(failureOf(404, undefined).code).toBe("disconnected");
    expect(failureOf(401, { error: "unauthenticated", message: "Sign in." }).code).toBe(
      "unauthenticated",
    );
  });
});
