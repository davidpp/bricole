import { operation, revisionHeader } from "@bricole/protocol";
import { carriedScopes } from "../../domain/actions";
import { toolAnswer } from "../../object/operations/stored-tools";
import { decode } from "../../object/operations/stored-wire";
import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";
import { forwardTool, toolErrorText, toolRefusal, toolStepUp } from "./tool-call";

/**
 * One of the artifact's own tools, called by the person or service agent this credential acts for:
 * the same supervisor path as /a/{id}/mcp, with the same caller, so the tool's declared
 * action, the live role and the scopes decide it, and app code sees the same viewer.
 */
export const callTool: Handler<"callTool"> = async ({ env, auth, input, url, fromArtifact }) => {
  const { artifact, name } = input.path;
  // The shell relays a page's call with the viewer's session: no other credential.
  if (fromArtifact !== undefined && auth.credential.kind !== "session")
    return {
      ok: false,
      error: {
        error: "forbidden",
        message:
          "A call relayed from an artifact's page is taken only with a browser session. Agents call tools without Bricole-From-Artifact.",
      },
    };
  const caller = callerOf(auth);
  // The page the call came from must be one this person may open: a share link can
  // put any signed-in person on a page, which must not then reach their tools on other artifacts.
  if (
    fromArtifact !== undefined &&
    !(await artifactObject(env, fromArtifact).discover(caller, {})).ok
  )
    return {
      ok: false,
      error: {
        error: "forbidden",
        message:
          "A page can relay a tool call only for someone who may open that page. Open the artifact you were given access to.",
      },
    };
  // The operation's own scope as well as the tool's, so a token the listing never offered
  // callTool cannot call it; decided before dispatch, only when the token lacks it.
  const { scope } = operation("callTool");
  if (!carriedScopes(auth.credential).has(scope)) {
    const missing = await toolStepUp(env, artifact, caller, name, scope);
    if (missing !== undefined)
      return refusedUnlessLive({ error: "insufficient_scope", scopes: missing });
  }
  const result = await forwardTool(
    env,
    artifact,
    caller,
    name,
    input.body,
    url,
    fromArtifact !== undefined,
  );
  if (!result.ok) {
    const { error, headers } = toolRefusal(
      result.error,
      name,
      "inspect_artifact on the artifact lists the tools you may call in tools.list.",
    );
    return headers === undefined ? { ok: false, error } : { ok: false, error, headers };
  }
  const { revision, content, structuredContent, isError } = decode(toolAnswer, result.value);
  if (isError)
    return {
      ok: false,
      error: {
        error: "tool-error",
        message: toolErrorText(name, content),
        ...(structuredContent === undefined ? {} : { detail: structuredContent }),
      },
      headers: { [revisionHeader]: String(revision) },
    };
  return {
    ok: true,
    status: 200,
    json: { content, ...(structuredContent === undefined ? {} : { structuredContent }), revision },
  };
};
