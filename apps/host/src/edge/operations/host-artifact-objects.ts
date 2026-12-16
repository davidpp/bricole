import { artifactObjectId } from "../dispatch";
import { directory } from "../identity/store";
import type { Handler } from "./handler";
import { actingRefusal, hostGate } from "./host-gate";

/**
 * One page of every artifact the host has known with the object ID it is stored under, so
 * Cloudflare's per-object analytics can be joined to artifacts: host maintenance.
 */
export const listArtifactObjects: Handler<"listArtifactObjects"> = async ({ env, auth, input }) => {
  const gate = hostGate("host.maintain", auth);
  if (!gate.ok) return gate;
  const { cursor, limit } = input.query;
  // One more than the page, so a full last page answers no cursor.
  const known = await directory(env).listKnownArtifacts(gate.value, cursor, limit + 1);
  if (!known.ok) return actingRefusal(known.error);
  const page = known.value.slice(0, limit);
  return {
    ok: true,
    status: 200,
    json: {
      artifacts: page.map(({ id, title, deleted }) => ({
        artifact: id,
        objectId: artifactObjectId(env, id),
        title,
        deleted,
      })),
      nextCursor: known.value.length > limit ? (page.at(-1)?.id ?? null) : null,
    },
  };
};
