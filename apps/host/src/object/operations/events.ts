import { EventEnvelope, type PublishEventRequest, type Result } from "@bricole/protocol";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import type { ActorCaller, Denied } from "../rpc";
import { roleOf } from "./stored";
import { headBindings } from "./stored-bundles";
import { encode, type Wire } from "./stored-wire";

export type PublishEventInput = { readonly request: PublishEventRequest };
/**
 * The envelope subscribers received, as its JSON text: the stub's types cannot carry an event's
 * recursive JSON, so the edge decodes it with the protocol's schema (stored-wire.ts).
 */
export type PublishEventResult = Result<Wire<EventEnvelope>, Denied>;

/**
 * An agent's event, for whoever holds data.write, on an app channel of a head that declares
 * `live`. The stream holder stamps and delivers it. The protocol refuses the
 * platform's own channel before this runs.
 */
export async function publishEvent(
  context: ObjectContext,
  caller: ActorCaller,
  { request }: PublishEventInput,
): Promise<PublishEventResult> {
  const { sql } = context.storage;
  const decision = decideArtifact(
    "data.write",
    roleOf(sql, caller),
    caller.credential,
    headBindings(sql),
    "live",
  );
  if (!decision.ok) return decision;
  const envelope = await context.publish(request.channel, request.event);
  return { ok: true, value: encode(EventEnvelope, envelope) };
}
