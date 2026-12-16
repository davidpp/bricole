import { z } from "zod";
import { NamedActor } from "./actors";
import { eventBytes, platformChannel } from "./constants";
import { ActorId, ArtifactId, Revision } from "./ids";
import { utf8Length } from "./primitives";

// One envelope for every message on an artifact's event stream, which exists only where the head
// declares `live`. Events are notices, not data: a subscriber reads what changed
// through the app's own routes or tools, so authorization stays on that call.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export const Json: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number(),
    z.string(),
    z.array(Json),
    z.record(z.string(), Json),
  ]),
);

export { eventBytes } from "./constants";

/** An app-chosen name of at most 64 characters, or the platform's own. */
export const ChannelName = z.string().min(1).max(64);

/** What an agent sends to `publishEvent`: never on the platform's channel, which only the host publishes on. */
export const PublishEventRequest = z.object({
  channel: ChannelName.refine((channel) => channel !== platformChannel, {
    message: `only the platform publishes on ${platformChannel}`,
  }),
  event: Json.refine((event) => utf8Length(JSON.stringify(event)) <= eventBytes, {
    message: "an event is at most 16 KiB of JSON",
  }),
});
export type PublishEventRequest = z.infer<typeof PublishEventRequest>;

/** Every message a subscriber receives; the platform stamps `at`, so no publisher can forge one. */
export const EventEnvelope = z.object({ channel: ChannelName, event: Json, at: z.iso.datetime() });
export type EventEnvelope = z.infer<typeof EventEnvelope>;

/**
 * The platform's own notices on its channel. `changed` is a wake-up, never a cursor. `published`
 * names the head's revision and, after an instance's base moved, the base revision it now serves:
 * the instance's own revision is unchanged then, so only `base` says what is new.
 */
export const PlatformEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("published"),
    revision: Revision,
    base: z.object({ artifact: ArtifactId, revision: Revision }).exactOptional(),
  }),
  z.object({ type: z.literal("comment"), changed: z.number().int().positive() }),
]);
export type PlatformEvent = z.infer<typeof PlatformEvent>;

/** What a subscriber sends on its stream: an ephemeral message for everyone else on the artifact. */
export const PresenceFrame = z.object({ type: z.literal("presence"), data: Json });
export type PresenceFrame = z.infer<typeof PresenceFrame>;

/**
 * Who sent a presence message, as the platform authenticated them: the page cannot set any of it.
 * `connection` names one socket, so one person's two tabs are two senders.
 */
export const PresenceSender = z.object({
  actor: ActorId,
  label: z.string(),
  connection: z.string().min(1).max(64),
});
export type PresenceSender = z.infer<typeof PresenceSender>;

/** What the others receive on the platform's channel: a message, or a sender's socket closing. */
export const PresenceEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("presence"), from: PresenceSender, data: Json }),
  z.object({ type: z.literal("leave"), from: PresenceSender }),
]);
export type PresenceEvent = z.infer<typeof PresenceEvent>;

/**
 * Who has the artifact open now: each actor with at least one open stream that has shared a
 * presence state and not left, once however many pages they hold, by name.
 */
export const PresentList = z.object({ present: z.array(NamedActor) });
export type PresentList = z.infer<typeof PresentList>;
