import { decode } from "../../object/operations/stored-wire";
import { discoveredTools } from "../../object/operations/stored-discovery";
import { artifactObject } from "../dispatch";
import { discoveryAnswer } from "../discovery";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusedUnlessLive } from "./refused";

/**
 * What this credential may do on the artifact now: the platform operations it may
 * call and, where the head declares them, the artifact's own tools as tools/list answers this
 * caller and its event stream. One object call decides all of it, so the role, the revision and
 * the tools cannot come from different moments.
 */
export const discover: Handler<"discover"> = async ({ env, auth, input }) => {
  const id = input.path.artifact;
  const found = await artifactObject(env, id).discover(callerOf(auth), { settle: true });
  if (!found.ok) return refusedUnlessLive(found.error);
  const answer = discoveryAnswer(found.value, auth.actor.id);
  const { tools } = found.value;
  if (tools === undefined) return { ok: true, status: 200, json: answer };
  return {
    ok: true,
    status: 200,
    json: {
      ...answer,
      tools: {
        mcp: `/a/${id}/mcp`,
        // The HTTP transport of an artifact's tools takes a pat_ token only.
        ...(auth.presented === "service-token" ? { http: `/a/${id}/tools/{name}` } : {}),
        list: decode(discoveredTools, tools),
      },
    },
  };
};
