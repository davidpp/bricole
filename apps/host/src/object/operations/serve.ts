import type { AppContext, Result, Revision, ToolOutcome } from "@bricole/protocol";
import {
  dynamicCacheControl,
  forwardHeaders,
  responseHeaders,
  type Header,
} from "../../domain/forward";
import { toolLabelSuffix } from "../../hosting/registry";
import { decideArtifact } from "../../domain/gate";
import { appsDomainOf, artifactOrigin, noAppsDomain } from "../../domain/origins";
import { appMcpPath, readToolActions } from "@bricole/protocol";
import { stampedTiming } from "../../domain/serve";
import { readRpcAnswer, rpcHeaders, rpcRequest } from "../../runtime/mcp";
import type { Served } from "../../runtime/runtime";
import type { ObjectContext } from "../context";
import type { ActorCaller, Caller, Denied } from "../rpc";
import { runRefusal } from "./stored-admission";
import { roleOf } from "./stored";
import { attributionOf, recordToolCall } from "./stored-events";
import { noGrant } from "./stored-origin";
import {
  logPlatformFailure,
  readHeadCode,
  serveTarget,
  viewerContext,
  type HeadCode,
} from "./stored-runtime";
import {
  answerOf,
  decideTool,
  toolAnswer,
  type NotForPages,
  type ToolAnswer,
} from "./stored-tools";
import { encode, type Wire } from "./stored-wire";

// The one path into app code, for a request on the artifact's origin and for a tool
// call alike: the grant is checked here, app code receives only what forward.ts allows with the
// identity the host computed, one read of the head decides, and the runtime runs that revision
// only if it is still the head at dispatch. Only the Set-Cookie headers forward.ts allows go back,
// and every answer here, the app's and the host's own refusals alike, is `private, no-store`.

type Runnable = HeadCode & { readonly server: NonNullable<HeadCode["server"]> };

/** One request through the head's code, if the head is still `head` when it is dispatched. */
async function dispatch(
  context: ObjectContext,
  head: Runnable,
  appContext: AppContext,
  request: Request,
): Promise<Served> {
  const refused = await runRefusal(context);
  if (refused !== undefined) return { ran: false, message: refused };
  const target = await serveTarget(context.storage.sql, head, appContext);
  return context.runtime.serve(target, request);
}

export type ServeServerInput = { readonly request: Request };
export type ServeServerResult = Response;

const noStore = { "Cache-Control": dynamicCacheControl };

const refused = (status: 403 | 503, error: string, message: string) =>
  Response.json({ error, message }, { status, headers: noStore });

/** The head's server code answers `request`, as the caller, with none of the caller's credentials. */
export async function serveServer(
  context: ObjectContext,
  caller: Caller,
  { request }: ServeServerInput,
): Promise<ServeServerResult> {
  const { sql } = context.storage;
  const head = readHeadCode(sql);
  if (head?.server === undefined) return new Response(null, { status: 404, headers: noStore });
  // A link opens an app read only: the edge refuses a visitor's unsafe request first, and so does
  // this, before app code.
  if ("visit" in caller && request.method !== "GET" && request.method !== "HEAD")
    return refused(403, "forbidden", "A shared link opens this app read only.");
  const role = roleOf(sql, caller);
  const decision = decideArtifact("artifact.read", role, caller.credential, head.bindings);
  if (!decision.ok || role === undefined)
    return !decision.ok && decision.error.error !== "not-found"
      ? refused(403, decision.error.error, "Your access to this artifact does not allow this.")
      : noGrant();
  const appContext = await viewerContext(context, caller, head, role, decision.value);
  if (appContext === undefined) return noGrant();

  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  // Origin passes only as the app's own origin; the edge refuses a foreign one before this.
  const headers = forwardHeaders(
    request.headers.entries() as Iterable<Header>,
    appContext,
    origin === url.origin ? origin : undefined,
  );
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const forwarded = new Request(url, {
    method: request.method,
    headers: new Headers(headers as Header[]),
    ...(hasBody ? { body: request.body } : {}),
    redirect: "manual",
  });

  const served = await dispatch(context, { ...head, server: head.server }, appContext, forwarded);
  if (!served.ran) return refused(503, "unavailable", served.message);
  const answer = served.response;
  const passed = new Headers(responseHeaders(headerList(answer.headers)) as Header[]);
  passed.set("Server-Timing", stampedTiming(passed.get("Server-Timing"), head.revision));
  return new Response(answer.body, {
    status: answer.status,
    statusText: answer.statusText,
    headers: passed,
  });
}

/** Every header as sent, each Set-Cookie on its own, so each is judged on its own. */
function headerList(headers: Headers): Header[] {
  return [
    ...[...headers.entries()].filter(([name]) => name.toLowerCase() !== "set-cookie"),
    ...headers.getSetCookie().map((value): Header => ["set-cookie", value]),
  ];
}

export type CallToolInput = {
  readonly name: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** The scheme the caller reached the host with, which app code sees its own origin under. */
  readonly protocol: string;
  /** Relayed by the shell from another artifact's page: only an opted-in read tool. */
  readonly fromPage?: true;
};

export type CallToolRefusal =
  | Denied
  | { readonly error: "unknown-tool" }
  | NotForPages
  | { readonly error: "unavailable"; readonly message: string }
  | { readonly error: "app-error"; readonly revision: Revision; readonly message: string };

/** The app's answer as it came, with the revision that ran it. */
export type CallToolResult = Result<Wire<ToolAnswer>, CallToolRefusal>;

/**
 * A tools/call to the head's code, after the decision in its order: no grant, an
 * unknown tool, the role, then the scope; then a host without APPS_DOMAIN refuses it as unavailable. An answer the platform cannot use is an app-error, and
 * is logged for whoever may publish the artifact.
 */
export async function serveTool(
  context: ObjectContext,
  caller: ActorCaller,
  input: CallToolInput,
): Promise<CallToolResult> {
  const { sql } = context.storage;
  const head = readHeadCode(sql);
  const role = roleOf(sql, caller);
  if (head === undefined) return { ok: false, error: { error: "not-found" } };
  const decision = decideTool(
    head.mcp ? head.registry : [],
    input.name,
    role,
    caller.credential,
    head.bindings,
    input.fromPage === true,
  );
  if (!decision.ok) return decision;
  if (head.server === undefined || role === undefined)
    return { ok: false, error: { error: "unknown-tool" } };
  // App code is called on its own origin, and without APPS_DOMAIN there is none to name.
  const appsDomain = appsDomainOf(context.env.APPS_DOMAIN);
  if (appsDomain === undefined)
    return { ok: false, error: { error: "unavailable", message: noAppsDomain } };
  const appContext = await viewerContext(context, caller, head, role, decision.value.actions);
  if (appContext === undefined) return { ok: false, error: { error: "not-found" } };

  const suffix = await toolLabelSuffix(context.env);
  if (suffix === undefined) return { ok: false, error: { error: "not-found" } };
  const { name, action } = decision.value.tool;
  const request = rpcRequest(
    `${artifactOrigin(input.protocol, appsDomain, head.id, suffix)}${appMcpPath}`,
    rpcHeaders(appContext),
    1,
    "tools/call",
    { name, arguments: input.arguments },
  );
  const runnable = { ...head, server: head.server };
  const run = async (): Promise<readonly [CallToolResult, ToolOutcome]> => {
    const served = await dispatch(context, runnable, appContext, request);
    if (!served.ran)
      return [
        { ok: false, error: { error: "unavailable", message: served.message } },
        "unavailable",
      ];
    const failed = (message: string) => {
      logPlatformFailure(context, name, message);
      return [
        { ok: false, error: { error: "app-error", revision: head.revision, message } },
        "app-error",
      ] as const;
    };
    const answer = await readRpcAnswer(served.response, 1);
    if (!answer.ok) return failed(answer.message);
    const passed = answerOf(answer.result);
    if (!passed.ok) return failed(passed.error);
    return [
      { ok: true, value: encode(toolAnswer, { ...passed.value, revision: head.revision }) },
      passed.value.isError ? "tool-error" : "ok",
    ];
  };
  // A tool that may do more than read is recorded before app code runs and again with what the
  // call came to; a read tool (data.read, or a legacy artifact.read) runs unrecorded.
  return readToolActions.has(action)
    ? (await run())[0]
    : recordToolCall(context.storage, attributionOf(caller), name, head.revision, run);
}
