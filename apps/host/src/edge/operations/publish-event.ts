import { EventEnvelope, type PublishEventRequest } from "@bricole/protocol";
import { decode } from "../../object/operations/stored-wire";
import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import type { Handler } from "./handler";
import { refusal } from "./refusal";

/** An agent's event to the artifact's subscribers; the answer is the envelope they received. */
export const publishEvent: Handler<"publishEvent"> = async ({ env, auth, input }) => {
  const request: PublishEventRequest = input.body;
  const published = await artifactObject(env, input.path.artifact).publishEvent(callerOf(auth), {
    request,
  });
  if (!published.ok) return refusal(published.error);
  return { ok: true, status: 200, json: decode(EventEnvelope, published.value) };
};
