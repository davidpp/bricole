import { Role, type ArtifactId } from "@bricole/protocol";
import { upgradeRequest, type Subscriber } from "../../object/live/subscriber";
import type { Denied } from "../../object/rpc";
import { artifactObject } from "../dispatch";
import { refusal } from "../operations/refusal";
import { errorResponse } from "../respond";

/**
 * Hands one subscriber's upgrade to the artifact's supervisor, which holds the stream. The request
 * it sends is built fresh: the upgrade and the subscriber this edge authenticated,
 * nothing the client sent. The supervisor answers 101, or its gate's refusal, rendered here as every
 * route renders one. `onLoss` is added to a not-found, the answer for access that has ended: the
 * artifact's origin clears what it kept, and the host's own bearer stream adds nothing.
 */
export async function openStream(
  env: Env,
  url: URL,
  artifact: ArtifactId,
  subscriber: Subscriber,
  onLoss: Readonly<Record<string, string>> = {},
): Promise<Response> {
  const answer = await artifactObject(env, artifact).fetch(upgradeRequest(url.href, subscriber));
  if (answer.status === 101) return answer;
  // An artifact that was never created answers a bare 404, which must read as no grant does.
  const denied =
    answer.status === 404 ? { error: "not-found" as const } : toDenied(await answer.json());
  if (denied === undefined) throw new Error(`the stream holder answered ${answer.status}`);
  const { error } = refusal(denied);
  return errorResponse(error.error, error.message, {}, denied.error === "not-found" ? onLoss : {});
}

/** The gate's decision as the supervisor sent it, parsed before it is trusted. */
function toDenied(body: unknown): Denied | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const error: unknown = Reflect.get(body, "error");
  const role = Role.safeParse(Reflect.get(body, "role"));
  if (error === "not-found" || error === "live-off") return { error };
  return error === "forbidden" && role.success ? { error, role: role.data } : undefined;
}

/** Whether a request asks to open a WebSocket. */
export function asksUpgrade(request: Request): boolean {
  return request.headers.get("Upgrade")?.toLowerCase() === "websocket";
}

/** The refusal for a stream route reached without an upgrade. */
export function notAnUpgrade(): Response {
  return errorResponse(
    "invalid-request",
    "This is an event stream: open it as a WebSocket (Upgrade: websocket). Delivery is at most once and nothing is replayed.",
  );
}
