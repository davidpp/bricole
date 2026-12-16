import { expect, test } from "bun:test";
import { channelVersion } from "@bricole/protocol";
import { Failure, type RelayApi } from "./api";
import { bindFrame, relayLimit, type FrameEvents, type View } from "./frame";

// The shell's side of a real MessageChannel. The iframe double stands in for the browser only in
// what decides where a port goes: postMessage delivers it only when the target origin is exactly
// the frame document's, as the browser does, and `load` swaps in a new document. The browser's own
// frame checks are on the manual list.

const artifact = `art_${"a".repeat(26)}`;
const appOrigin = "https://art-a.localhost:8801";

function framed(relay?: RelayApi, more: Partial<FrameEvents> = {}) {
  /** Each document the frame has held, with the ports that reached it. */
  const documents: { origin: string; ports: MessagePort[] }[] = [{ origin: appOrigin, ports: [] }];
  const loads: (() => void)[] = [];
  const frame = {
    addEventListener: (type: string, listener: () => void) => {
      if (type === "load") loads.push(listener);
    },
    contentWindow: {
      postMessage: (_message: unknown, origin: string, transfer: MessagePort[]) => {
        const current = documents.at(-1)!;
        if (origin === current.origin) current.ports.push(...transfer);
      },
    },
  } as unknown as HTMLIFrameElement;
  const hellos: number[] = [];
  const events: FrameEvents = {
    connected: (revision) => void hellos.push(revision),
    refused() {},
    view() {},
    propose() {},
    anchored() {},
    select() {},
    revealed() {},
    ...more,
  };
  const bound = bindFrame(frame, appOrigin, artifact, () => {}, events, relay);
  /** The frame navigates to a new document on `origin`, and fires load. */
  const navigate = (origin: string) => {
    documents.push({ origin, ports: [] });
    for (const listener of loads) listener();
    return documents.at(-1)!;
  };
  return { app: documents[0]!.ports[0]!, hellos, documents, navigate, bound };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a port that has said hello is connected once: a repeated hello is ignored", async () => {
  const { app, hellos } = framed();
  // A port's postMessage takes no target origin: its second argument is the transfer list.
  const hello = (revision: number) =>
    app.postMessage({ type: "hello", version: channelVersion, artifact, revision }, []);
  hello(3);
  hello(3);
  hello(9);
  await settle();
  expect(hellos).toEqual([3]);
  app.close();
});

const other = `art_${"b".repeat(26)}`;

/** A relay whose calls wait until the test releases them, counting how many run at once. */
function heldRelay() {
  const released: (() => void)[] = [];
  const calls: string[] = [];
  const relay: RelayApi = {
    callTool: (target, name) => {
      calls.push(`${target}/${name}`);
      return new Promise((resolve) =>
        released.push(() =>
          resolve({
            ok: true,
            value: { content: [], structuredContent: { name }, revision: 2 as never },
          }),
        ),
      );
    },
    listArtifacts: async () => ({ ok: true, value: [{ id: other as never, title: "Other" }] }),
  };
  return { relay, calls, released };
}

function replies(app: MessagePort) {
  const seen: Record<string, unknown>[] = [];
  app.addEventListener("message", (event) => void seen.push(event.data));
  app.start();
  return seen;
}

const call = (request: string, target = other) => ({
  type: "tools.call",
  request,
  artifact: target,
  name: "read_items",
  arguments: {},
});

test("a relayed call is answered only after hello, and never relayed to the calling artifact", async () => {
  const { relay, calls, released } = heldRelay();
  const { app } = framed(relay);
  const seen = replies(app);
  app.postMessage(call("early"), []);
  await settle();
  expect(calls).toEqual([]);
  app.postMessage({ type: "hello", version: channelVersion, artifact, revision: 1 }, []);
  app.postMessage(call("self", artifact), []);
  app.postMessage(call("one"), []);
  app.postMessage({ type: "artifacts.list", request: "list" }, []);
  await settle();
  expect(calls).toEqual([`${other}/read_items`]);
  released.forEach((release) => release());
  await settle();
  expect(seen).toContainEqual(
    expect.objectContaining({
      type: "tools.result",
      request: "self",
      ok: false,
      error: "invalid-request",
    }),
  );
  expect(seen).toContainEqual({
    type: "tools.result",
    request: "one",
    ok: true,
    result: { content: [], structuredContent: { name: "read_items" }, revision: 2 },
  });
  expect(seen).toContainEqual({
    type: "artifacts.result",
    request: "list",
    ok: true,
    artifacts: [{ id: other, title: "Other" }],
  });
  expect(seen.some((message) => message["request"] === "early")).toBe(false);
  app.close();
});

test("past the limit, relayed calls queue until one in flight answers", async () => {
  const { relay, calls, released } = heldRelay();
  const { app } = framed(relay);
  const seen = replies(app);
  app.postMessage({ type: "hello", version: channelVersion, artifact, revision: 1 }, []);
  for (let index = 0; index < relayLimit + 2; index++) app.postMessage(call(`r${index}`), []);
  await settle();
  expect(calls.length).toBe(relayLimit);
  released.shift()!();
  await settle();
  expect(calls.length).toBe(relayLimit + 1);
  while (released.length > 0) {
    released.shift()!();
    await settle();
  }
  expect(calls.length).toBe(relayLimit + 2);
  expect(seen.filter((message) => message["type"] === "tools.result").length).toBe(relayLimit + 2);
  app.close();
});

test("a hello naming another artifact gets no relay", async () => {
  const { relay, calls } = heldRelay();
  const { app } = framed(relay);
  app.postMessage({ type: "hello", version: channelVersion, artifact: other, revision: 1 }, []);
  app.postMessage(call("one", `art_${"c".repeat(26)}`), []);
  await settle();
  expect(calls).toEqual([]);
});

test("a port goes only to the artifact's exact origin, never to another document in the frame", () => {
  const { documents, navigate } = framed();
  expect(documents[0]!.ports.length).toBe(1);
  // The host's entry page, or a look-alike origin, gets no port when the frame loads it.
  expect(navigate("https://localhost:8801").ports).toEqual([]);
  expect(navigate("https://art-a.localhost:8801.example").ports).toEqual([]);
  expect(navigate(appOrigin).ports.length).toBe(1);
});

test("a reply still outstanding when the frame loads a new document reaches neither port", async () => {
  const { relay, released } = heldRelay();
  const { app, navigate } = framed(relay);
  const seen = replies(app);
  app.postMessage({ type: "hello", version: channelVersion, artifact, revision: 1 }, []);
  app.postMessage(call("before"), []);
  await settle();
  expect(released.length).toBe(1);
  const next = navigate(appOrigin).ports[0]!;
  const later = replies(next);
  next.postMessage({ type: "hello", version: channelVersion, artifact, revision: 1 }, []);
  released.shift()!();
  await settle();
  expect(seen.filter((message) => message["type"] === "tools.result")).toEqual([]);
  expect(later.filter((message) => message["type"] === "tools.result")).toEqual([]);
  next.close();
});

test("a listing passes the page's filters to the relay and answers a refusal at once", async () => {
  const asked: (readonly string[] | undefined)[] = [];
  const relay: RelayApi = {
    callTool: async () => ({ ok: false, error: new Failure("not-found", 404) }),
    listArtifacts: async (property) => {
      asked.push(property);
      return {
        ok: false,
        error: new Failure(
          "forbidden",
          403,
          "This page is not allowed to list your artifacts. Allow it in the bar above the page.",
        ),
      };
    },
  };
  const { app } = framed(relay);
  const seen = replies(app);
  app.postMessage({ type: "hello", version: channelVersion, artifact, revision: 1 }, []);
  app.postMessage(
    { type: "artifacts.list", request: "tagged", property: ["project=Apollo", "!archived"] },
    [],
  );
  app.postMessage({ type: "artifacts.list", request: "all" }, []);
  await settle();
  expect(asked).toEqual([["project=Apollo", "!archived"], undefined]);
  expect(seen).toContainEqual({
    type: "artifacts.result",
    request: "tagged",
    ok: false,
    error: "forbidden",
    message: "This page is not allowed to list your artifacts. Allow it in the bar above the page.",
  });
  expect(seen).toContainEqual(expect.objectContaining({ request: "all", error: "forbidden" }));
  app.close();
});

test("a relayed call the schema refuses is answered invalid-request, never left to time out", async () => {
  const asked: unknown[] = [];
  const relay: RelayApi = {
    callTool: async () => {
      asked.push("tool");
      return { ok: false, error: new Failure("not-found", 404) };
    },
    listArtifacts: async (property) => {
      asked.push(property);
      return { ok: true, value: [] };
    },
  };
  const { app } = framed(relay);
  const seen = replies(app);
  app.postMessage({ type: "hello", version: channelVersion, artifact, revision: 1 }, []);
  const tooMany = Array.from({ length: 21 }, (_, index) => `key-${index}`);
  app.postMessage({ type: "artifacts.list", request: "many", property: tooMany }, []);
  app.postMessage({ type: "artifacts.list", request: "bad", property: ["Not A Key"] }, []);
  app.postMessage({ type: "tools.call", request: "tool", artifact: "nope", name: "x" }, []);
  // No readable request id: nothing to answer, so nothing is sent.
  app.postMessage({ type: "artifacts.list", request: "", property: 3 }, []);
  await settle();
  expect(asked).toEqual([]);
  for (const [request, type] of [
    ["many", "artifacts.result"],
    ["bad", "artifacts.result"],
    ["tool", "tools.result"],
  ])
    expect(seen).toContainEqual(
      expect.objectContaining({ type, request, ok: false, error: "invalid-request" }),
    );
  expect(seen).toHaveLength(3);
  app.close();
});

test("a reveal names its request, and the app's answer and its view's reveals reach the panel", async () => {
  const answers: [string, boolean][] = [];
  const views: View[] = [];
  const { app, bound } = framed(undefined, {
    revealed: (request, shown) => void answers.push([request, shown]),
    view: (view) => void views.push(view),
  });
  const shell = replies(app);
  app.postMessage({ type: "hello", version: channelVersion, artifact, revision: 1 }, []);
  app.postMessage({ type: "comments.view", path: "/", anchors: [], reveals: true }, []);
  app.postMessage({ type: "comments.revealed", request: "7", shown: false }, []);
  // Not an answer: it names no request.
  app.postMessage({ type: "comments.revealed", shown: true }, []);
  await settle();
  bound.reveal("8", `cmt_${"a".repeat(26)}` as never, {});
  await settle();
  expect(views.map((view) => view.reveals)).toEqual([true]);
  expect(answers).toEqual([["7", false]]);
  expect(shell.filter((message) => message["type"] === "comments.reveal")).toEqual([
    { type: "comments.reveal", request: "8", id: `cmt_${"a".repeat(26)}`, target: {} },
  ]);
  app.close();
});
