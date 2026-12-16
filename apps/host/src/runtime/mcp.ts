import { type AppContext, type Result, type ToolIssue } from "@bricole/protocol";
import { forwardHeaders, type Header } from "../domain/forward";

// The platform's side of an app's own MCP server: it answers server/discover and
// tools/list itself, from the registry, and sends app code only tools/call, plus the probe's
// tools/list of a candidate at publish. Each is one stateless JSON-RPC POST to the app's /mcp.
// Plain requests and answers, so facets.ts and the tool operation share it and Bun tests it.

/** The MCP revision the platform speaks to app code; the app implements this one. */
export const appMcpVersion = "2026-07-28";

/** The most of an app's JSON-RPC answer the platform reads. */
const answerBytes = 4 * 1024 * 1024;

export type RpcAnswer =
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly message: string };

/**
 * The per-request envelope MCP 2026-07-28 requires in `_meta`: the revision this request speaks,
 * the client's capabilities (none: the platform takes no server requests) and who the client is.
 */
const envelope = {
  "io.modelcontextprotocol/protocolVersion": appMcpVersion,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "bricole", version: "1" },
} as const;

/**
 * The request app code receives for one JSON-RPC call to its /mcp: the method and, for a named
 * call, the name in the headers MCP 2026-07-28 cross-checks against the body.
 */
export function rpcRequest(
  url: string,
  identity: readonly Header[],
  id: number,
  method: string,
  params: Record<string, unknown>,
): Request {
  const headers = new Headers(identity as Header[]);
  headers.set("mcp-method", method);
  if (typeof params["name"] === "string") headers.set("mcp-name", params["name"]);
  return new Request(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: envelope } }),
  });
}

/** The headers of a JSON-RPC call: content negotiation as MCP's transport needs it, then identity. */
export function rpcHeaders(context: AppContext): Header[] {
  return forwardHeaders(
    [
      ["content-type", "application/json"],
      ["accept", "application/json, text/event-stream"],
      ["mcp-protocol-version", appMcpVersion],
    ],
    context,
  );
}

/** The message answering request `id` in one JSON-RPC payload, a batch included. */
function messageOf(text: string, id: number): unknown {
  const parsed: unknown = JSON.parse(text);
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  return messages.find(
    (message) => typeof message === "object" && message !== null && message.id === id,
  );
}

class TooLarge extends Error {}

/**
 * Server-sent events, parsed as they arrive: each completed event's data is returned once, and
 * only the unfinished tail is kept, so a long stream costs time in proportion to its length.
 */
export class SseEvents {
  #pending = "";

  /** The data of each event `chunk` completes, in order. */
  push(chunk: string): string[] {
    this.#pending += chunk;
    const found: string[] = [];
    for (;;) {
      const end = /\r?\n\r?\n/.exec(this.#pending);
      if (end === null) return found;
      const data = dataOf(this.#pending.slice(0, end.index));
      this.#pending = this.#pending.slice(end.index + end[0].length);
      if (data !== "") found.push(data);
    }
  }

  /** The data of an event the stream ended inside, if any. */
  finish(): string[] {
    const data = dataOf(this.#pending);
    this.#pending = "";
    return data === "" ? [] : [data];
  }
}

function dataOf(event: string): string {
  return event
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
}

/**
 * Reads an answer's body, never past 4 MiB. With `events`, it stops at the first event whose
 * message answers `id`, so an SSE stream left open still answers; without, it reads to the end.
 */
async function readBounded(
  body: ReadableStream<Uint8Array>,
  id: number,
  events: boolean,
): Promise<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const sse = new SseEvents();
  const answering = (data: readonly string[]) =>
    data.map((one) => messageOf(one, id)).find((message) => message !== undefined);
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > answerBytes) throw new TooLarge();
      const chunk = decoder.decode(value, { stream: true });
      if (!events) text += chunk;
      else {
        const message = answering(sse.push(chunk));
        if (message !== undefined) return message;
      }
    }
    const rest = decoder.decode();
    return events ? answering([...sse.push(rest), ...sse.finish()]) : messageOf(text + rest, id);
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/**
 * The result of JSON-RPC call `id` in an app's answer, which MCP's transport sends as JSON or as
 * server-sent events, or why there is none. Never reads past 4 MiB, and stops at the result. Any
 * reply that is not a well-formed result is a refusal with a reason, never a throw.
 */
export async function readRpcAnswer(response: Response, id: number): Promise<RpcAnswer> {
  if (response.status !== 200 || response.body === null)
    return { ok: false, message: `The app's /mcp answered HTTP ${response.status}.` };
  const events = (response.headers.get("content-type") ?? "").includes("text/event-stream");
  let message: unknown;
  try {
    message = await readBounded(response.body, id, events);
  } catch (error) {
    if (error instanceof TooLarge) return { ok: false, message: "The app's answer is over 4 MiB." };
    return { ok: false, message: "The app's /mcp answered something other than JSON-RPC." };
  }
  if (typeof message !== "object" || message === null)
    return { ok: false, message: `The app's /mcp answered no message for request ${id}.` };
  if ("error" in message) {
    const { error } = message;
    const text =
      typeof error === "object" && error !== null && "message" in error ? error.message : undefined;
    return typeof text === "string"
      ? { ok: false, message: `The app's /mcp refused: ${text}.` }
      : { ok: false, message: "The app's /mcp answered a malformed error." };
  }
  const result = "result" in message ? message.result : undefined;
  if (typeof result !== "object" || result === null || Array.isArray(result))
    return { ok: false, message: "The app's /mcp answered a result that is not an object." };
  return { ok: true, result: result as Record<string, unknown> };
}

/** How much of a candidate's tools/list the probe reads: throttles.probePages and probeTools. */
export type ProbeBounds = { readonly pages: number; readonly tools: number };

/**
 * The isolated probe: a candidate's whole tools/list, read from its server module loaded as
 * an isolate of its own, with no bindings, no network and no caller, so it never touches data or
 * the instance serving the head. The list is incomplete, and the publish refused, on a page that is
 * not complete or errs, a repeated cursor, more than `bounds.pages` pages or more than
 * `bounds.tools` tools. The entries still go through toolIssues at publish step 8. `serve` runs one
 * request in the candidate.
 */
export async function listAllTools(
  serve: (request: Request) => Promise<Response>,
  context: AppContext,
  bounds: ProbeBounds,
): Promise<Result<Record<string, unknown>[], ToolIssue[]>> {
  if (context.viewer !== undefined) throw new Error("a probe runs with no caller");
  const identity = rpcHeaders(context);
  const tools: Record<string, unknown>[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 1; page <= bounds.pages; page++) {
    const request = rpcRequest(
      "https://candidate.invalid/mcp",
      identity,
      page,
      "tools/list",
      cursor === undefined ? {} : { cursor },
    );
    let answer: RpcAnswer;
    try {
      answer = await readRpcAnswer(await serve(request), page);
    } catch (error) {
      answer = { ok: false, message: `The candidate could not run: ${String(error)}` };
    }
    if (!answer.ok) return { ok: false, error: [{ rule: "probe", message: answer.message }] };
    const { result } = answer;
    const resultType = result["resultType"];
    if (resultType !== undefined && resultType !== "complete")
      return {
        ok: false,
        error: [
          {
            rule: "probe",
            message: `Page ${page} of tools/list is ${String(resultType)}, not complete. List tools statically, without data.`,
          },
        ],
      };
    if (!Array.isArray(result["tools"]))
      return {
        ok: false,
        error: [{ rule: "probe", message: `Page ${page} of tools/list has no tools list.` }],
      };
    // As the app listed them: publish normalizes each once, with toolRegistryOf.
    tools.push(
      ...result["tools"].map((tool: unknown) =>
        typeof tool === "object" && tool !== null && !Array.isArray(tool)
          ? (tool as Record<string, unknown>)
          : {},
      ),
    );
    if (tools.length > bounds.tools)
      return {
        ok: false,
        error: [
          {
            rule: "count",
            message: `A registry holds at most ${bounds.tools} tools, throttles.probeTools; tools/list gave more.`,
          },
        ],
      };
    const next = result["nextCursor"];
    if (next === undefined || next === null) return { ok: true, value: tools };
    if (typeof next !== "string" || cursors.has(next))
      return {
        ok: false,
        error: [
          {
            rule: "cursor",
            message: `Page ${page} of tools/list repeats a cursor it gave before.`,
          },
        ],
      };
    cursors.add(next);
    cursor = next;
  }
  return {
    ok: false,
    error: [
      {
        rule: "pages",
        message: `tools/list ran past ${bounds.pages} pages, throttles.probePages.`,
      },
    ],
  };
}
