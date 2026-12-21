import type { ArtifactId, ErrorBody, Scope } from "@bricole/protocol";
import { carriedScopes } from "../../domain/actions";
import type { CallToolResult } from "../../object/operations/serve";
import type { ActorCaller } from "../../object/rpc";
import { artifactObject } from "../dispatch";
import { refusedUnlessLive } from "./refused";

// The one path to an artifact's own tools from the edge: its /a/{id}/mcp, its HTTP
// transport at /a/{id}/tools/{name}, and the callTool operation on /api and /mcp all forward
// through the supervisor, which decides before any app code runs, and answer its refusals alike.

type Refused = Exclude<CallToolResult, { ok: true }>["error"];

/** One call of the artifact's tool through its supervisor. */
export function forwardTool(
  env: Env,
  artifact: ArtifactId,
  caller: ActorCaller,
  name: string,
  args: Readonly<Record<string, unknown>>,
  url: URL,
  fromPage = false,
): Promise<CallToolResult> {
  return artifactObject(env, artifact).callTool(caller, {
    name,
    arguments: args,
    protocol: url.protocol,
    ...(env.MANAGED_HOST_ID && { labelSuffix: env.APPS_LABEL_SUFFIX }),
    ...(fromPage ? { fromPage: true as const } : {}),
  });
}

/**
 * The scopes a delegated call of `name` lacks, decided by the supervisor alone on the head and the
 * live role, never entering app code, so the edge can answer the step-up before dispatch. `floor`
 * is a scope the route itself needs besides the tool's own, as callTool's does. A
 * refusal by role or for an unknown tool comes first and is undefined here, so the call itself
 * answers it, as it does any other decision.
 */
export async function toolStepUp(
  env: Env,
  artifact: ArtifactId,
  caller: ActorCaller,
  name: string,
  floor?: Scope,
): Promise<readonly Scope[] | undefined> {
  const lacksFloor = floor !== undefined && !carriedScopes(caller.credential).has(floor);
  const decided = await artifactObject(env, artifact).decideTool(caller, { name });
  if (!decided.ok && decided.error.error === "insufficient_scope")
    return lacksFloor && !decided.error.scopes.includes(floor)
      ? [floor, ...decided.error.scopes]
      : decided.error.scopes;
  return lacksFloor && decided.ok ? [floor] : undefined;
}

/**
 * A refusal as every transport carries it: its body and headers. `listing` says where the caller
 * finds the tools it may call. The tool gate requires no binding, so it never answers live-off.
 */
export function toolRefusal(
  refused: Refused,
  name: string,
  listing: string,
): {
  readonly error: ErrorBody<
    "not-found" | "forbidden" | "insufficient_scope" | "unavailable" | "app-error"
  >;
  readonly headers?: Readonly<Record<string, string>>;
} {
  switch (refused.error) {
    case "unknown-tool":
      return {
        error: {
          error: "not-found",
          message: `This artifact has no tool named ${name} that you may call. ${listing}`,
        },
      };
    case "not-for-pages":
      return {
        error: {
          error: "forbidden",
          message: `The tool ${name} is not offered to other artifacts' pages. Its artifact opts a read tool in with _meta["bricole/pages"]: true.`,
        },
      };
    case "unavailable":
      return { error: { error: "unavailable", message: refused.message } };
    case "app-error":
      return {
        error: {
          error: "app-error",
          message: `Revision ${refused.revision}'s code failed this call. ${refused.message}`,
          revision: refused.revision,
        },
      };
    default:
      return refusedUnlessLive(refused);
  }
}

/** An app's error answer as one sentence: its text parts, or a fixed one when it sent none. */
export function toolErrorText(name: string, content: readonly Record<string, unknown>[]): string {
  const text = content
    .map((item) => (typeof item["text"] === "string" ? item["text"] : ""))
    .filter((part) => part !== "")
    .join("\n");
  return text === "" ? `The tool ${name} answered an error without text.` : text;
}
