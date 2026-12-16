import { expect, test } from "bun:test";
import type { ActorId, AppContext, ArtifactId, Revision } from "@bricole/protocol";
import { forwardHeaders, type Header } from "../domain/forward";
import { toolRegistryOf } from "@bricole/protocol";
import { defaultLimits } from "@bricole/protocol/limits";
import { listAllTools, readRpcAnswer } from "./mcp";

const bounds = {
  pages: defaultLimits.throttles.probePages,
  tools: defaultLimits.throttles.probeTools,
};

const rpc = (id: number, body: object) => ({ jsonrpc: "2.0", id, ...body });

test("an app's answer reads from JSON or from server-sent events", async () => {
  expect(await readRpcAnswer(Response.json(rpc(1, { result: { tools: [] } })), 1)).toEqual({
    ok: true,
    result: { tools: [] },
  });
  const events = new Response(
    `event: message\ndata: ${JSON.stringify(rpc(7, { result: { content: [] } }))}\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
  expect(await readRpcAnswer(events, 7)).toEqual({ ok: true, result: { content: [] } });
});

test("an error, another id, a non-200 or a non-object result is no answer", async () => {
  const cases = [
    Response.json(rpc(1, { error: { code: -32602, message: "Unknown tool" } })),
    Response.json(rpc(2, { result: {} })),
    new Response("boom", { status: 500 }),
    Response.json(rpc(1, { result: [1] })),
    new Response("not json"),
  ];
  for (const response of cases) expect((await readRpcAnswer(response, 1)).ok).toBe(false);
  const refused = await readRpcAnswer(
    Response.json(rpc(1, { error: { code: -32602, message: "Unknown tool" } })),
    1,
  );
  expect(refused).toEqual({ ok: false, message: "The app's /mcp refused: Unknown tool." });
});

/** The probe's context: the artifact, and no caller. */
const candidate: AppContext = {
  artifact: {
    id: "art_aaaaaaaaaaaaaaaaaaaaaaaaaa" as ArtifactId,
    title: "t",
    revision: 2 as Revision,
  },
};

/** Answers each tools/list page from `pages`, by the cursor the request carried. */
function pagedApp(pages: Record<string, object>) {
  const seen: { cursor: string | undefined; headers: Headers }[] = [];
  return {
    seen,
    async serve(request: Request) {
      const message = (await request.json()) as { id: number; params: { cursor?: string } };
      seen.push({ cursor: message.params.cursor, headers: request.headers });
      const page = pages[message.params.cursor ?? ""];
      return Response.json(rpc(message.id, page ?? { error: { message: "no page" } }));
    },
  };
}

const tool = (name: string, action = "artifact.read") => ({
  name,
  description: `${name}, a fictional tool`,
  inputSchema: { type: "object" as const },
  _meta: { "bricole/action": action },
});

test("the probe follows nextCursor to the end and answers the tools as the app listed them", async () => {
  const app = pagedApp({
    "": { result: { tools: [tool("report_request")], nextCursor: "p2" } },
    p2: { result: { tools: [tool("write_note", "data.write")], resultType: "complete" } },
  });
  expect(await listAllTools(app.serve, candidate, bounds)).toEqual({
    ok: true,
    value: [tool("report_request"), tool("write_note", "data.write")],
  });
  expect(app.seen.map((call) => call.cursor)).toEqual([undefined, "p2"]);
  // No caller: only the artifact's identity reaches the candidate.
  expect(app.seen[0]?.headers.get("bricole-viewer-id")).toBeNull();
  expect(app.seen[0]?.headers.get("bricole-artifact-id")).toBe("art_aaaaaaaaaaaaaaaaaaaaaaaaaa");
});

/** The rules a probe of `pages` broke, or "ok". */
async function rule(pages: Record<string, object>, under = bounds): Promise<string> {
  const result = await listAllTools(pagedApp(pages).serve, candidate, under);
  return result.ok ? "ok" : result.error.map((issue) => issue.rule).join(",");
}

test("an incomplete page, a repeated cursor, too many pages or tools, or an error refuses", async () => {
  expect(await rule({ "": { result: { tools: [], resultType: "partial" } } })).toBe("probe");
  expect(
    await rule({
      "": { result: { tools: [], nextCursor: "a" } },
      a: { result: { tools: [], nextCursor: "a" } },
    }),
  ).toBe("cursor");
  const endless = Object.fromEntries(
    Array.from({ length: 12 }, (_, n) => [
      n === 0 ? "" : `c${n}`,
      { result: { tools: [], nextCursor: `c${n + 1}` } },
    ]),
  );
  expect(await rule(endless)).toBe("pages");
  const many = Array.from({ length: 101 }, (_, n) => tool(`t${n}`));
  expect(await rule({ "": { result: { tools: many } } })).toBe("count");
  expect(await rule({ "": { error: { message: "needs data" } } })).toBe("probe");
});

test("an installation's throttles.probePages and probeTools bound the probe", async () => {
  const tight = { pages: 2, tools: 3 };
  const three = Object.fromEntries(
    Array.from({ length: 3 }, (_, n) => [
      n === 0 ? "" : `c${n}`,
      { result: { tools: [], ...(n < 2 ? { nextCursor: `c${n + 1}` } : {}) } },
    ]),
  );
  expect(await rule(three)).toBe("ok");
  expect(await rule(three, tight)).toBe("pages");
  const four = Array.from({ length: 4 }, (_, n) => tool(`t${n}`));
  expect(await rule({ "": { result: { tools: four } } })).toBe("ok");
  expect(await rule({ "": { result: { tools: four } } }, tight)).toBe("count");
});

// The real SDK an app's /mcp is most likely built on, through its own handler: the platform's
// requests must be ones it accepts under the MCP revision the platform names.
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { rpcHeaders, rpcRequest, SseEvents } from "./mcp";

function sdkApp() {
  return createMcpHandler(() => {
    const server = new Server(
      { name: "fictional-sdk-app", version: "1" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", async () => ({
      tools: [tool("report_request"), tool("write_note", "data.write")],
    }));
    server.setRequestHandler("tools/call", async (request) => ({
      content: [{ type: "text", text: `ran ${request.params.name}` }],
      structuredContent: { ran: request.params.name },
    }));
    return server;
  });
}

test("a real SDK server lists its tools to the probe", async () => {
  const app = sdkApp();
  const listed = await listAllTools((request) => app.fetch(request), candidate, bounds);
  const registry = listed.ok ? toolRegistryOf(listed.value) : undefined;
  expect(registry?.ok && registry.value.map((entry) => [entry.name, entry.action])).toEqual([
    ["report_request", "artifact.read"],
    ["write_note", "data.write"],
  ]);
});

test("a real SDK server answers the platform's tools/call", async () => {
  const app = sdkApp();
  const request = rpcRequest(
    "https://art-x.localhost/mcp",
    rpcHeaders(candidate),
    1,
    "tools/call",
    {
      name: "write_note",
      arguments: { text: "a fictional note" },
    },
  );
  expect(await readRpcAnswer(await app.fetch(request), 1)).toEqual({
    ok: true,
    result: expect.objectContaining({
      content: [{ type: "text", text: "ran write_note" }],
      structuredContent: { ran: "write_note" },
    }),
  });
});

/** A body that sends `first`, then keeps the stream open, or sends `filler` without end. */
function openStream(first: string, filler?: string): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(first));
    },
    pull(controller) {
      if (filler !== undefined) controller.enqueue(encoder.encode(filler));
      else return new Promise(() => {});
    },
  });
}

test("an SSE answer is read up to its result, even when the stream stays open", async () => {
  const event = `event: message\ndata: ${JSON.stringify(rpc(3, { result: { content: [] } }))}\n\n`;
  const response = new Response(openStream(event), {
    headers: { "content-type": "text/event-stream" },
  });
  expect(await readRpcAnswer(response, 3)).toEqual({ ok: true, result: { content: [] } });
});

test("an answer past 4 MiB is refused while it is read, without waiting for its end", async () => {
  const response = new Response(openStream("{", "x".repeat(64 * 1024)), {
    headers: { "content-type": "application/json" },
  });
  expect(await readRpcAnswer(response, 1)).toEqual({
    ok: false,
    message: "The app's answer is over 4 MiB.",
  });
});

test("a reply whose error is null, or not an object, is a refusal, never a throw", async () => {
  for (const error of [null, "oops", 3]) {
    const answer = await readRpcAnswer(Response.json(rpc(1, { result: {}, error })), 1);
    expect(answer.ok).toBe(false);
  }
});

test("SSE events are read once each, as they complete, across chunk boundaries", () => {
  const events = new SseEvents();
  expect(events.push('event: message\ndata: {"a"')).toEqual([]);
  expect(events.push(":1}\n\nda")).toEqual(['{"a":1}']);
  expect(events.push("ta: 2\r\n\r\ndata: 3\n")).toEqual(["2"]);
  expect(events.push("\n")).toEqual(["3"]);
  expect(events.finish()).toEqual([]);
  const tail = new SseEvents();
  tail.push("data: last");
  expect(tail.finish()).toEqual(["last"]);
});

test("a client's MCP call on the app's own origin, forwarded, reaches a real SDK server", async () => {
  const app = sdkApp();
  const inbound: Header[] = [
    ["Content-Type", "application/json"],
    ["Accept", "application/json, text/event-stream"],
    ["MCP-Protocol-Version", "2026-07-28"],
    ["Mcp-Method", "tools/call"],
    ["Mcp-Name", "report_request"],
    ["Authorization", "Bearer a-credential-that-must-not-pass"],
  ];
  const forwarded = forwardHeaders(inbound, {
    ...candidate,
    viewer: {
      id: "act_aaaaaaaaaaaaaaaaaaaaaaaaaa" as ActorId,
      label: "Sam Rivera",
      kind: "person",
      role: "viewer",
      actions: ["artifact.read"],
    },
  });
  expect(forwarded.some(([name]) => name === "authorization")).toBe(false);
  const body = {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "report_request",
      arguments: {},
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    },
  };
  const response = await app.fetch(
    new Request("https://art-x.localhost/mcp", {
      method: "POST",
      headers: new Headers(forwarded as Header[]),
      body: JSON.stringify(body),
    }),
  );
  expect(await readRpcAnswer(response, 4)).toEqual({
    ok: true,
    result: expect.objectContaining({ structuredContent: { ran: "report_request" } }),
  });
});

// Codex review of e7c585c: what the probe lists is normalized once, at publish, so an opt-in for
// pages and the app's own _meta survive it, and an opted-in write is still refused.
const opted = (action: string) => ({
  ...tool(action === "data.write" ? "write_note" : "report_request", action),
  _meta: { "bricole/action": action, "bricole/pages": true, "app/contract": "notes/1" },
});

test("a probed list keeps bricole/pages and its own _meta in the registry publish stores", async () => {
  const probed = await listAllTools(
    pagedApp({ "": { result: { tools: [opted("artifact.read")] } } }).serve,
    candidate,
    bounds,
  );
  if (!probed.ok) throw new Error("the probe refused");
  expect(toolRegistryOf(probed.value)).toEqual({
    ok: true,
    value: [
      {
        name: "report_request",
        description: "report_request, a fictional tool",
        inputSchema: { type: "object" },
        action: "artifact.read",
        pages: true,
        meta: { "app/contract": "notes/1" },
      },
    ],
  });
  const write = await listAllTools(
    pagedApp({ "": { result: { tools: [opted("data.write")] } } }).serve,
    candidate,
    bounds,
  );
  if (!write.ok) throw new Error("the probe refused");
  const refused = toolRegistryOf(write.value);
  expect(!refused.ok && refused.error.map((issue) => issue.rule)).toEqual(["pages"]);
});
