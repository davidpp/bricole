import { maxLabelChars } from "./constants";
import { z } from "zod";
import { CommentTarget, Part, ViewPath } from "./comment";
import { ArtifactId, CommentId, Revision } from "./ids";
import { PropertyFilters } from "./properties";
import { ToolCalled, ToolName } from "./tools";

// The messages between the shell, on the host's origin, and the SDK inside the app's frame, over
// the one MessageChannel the shell binds on each load. Every
// message from the app is a claim the shell validates here. None carries a credential, a comment
// body or an author.

/** Sent by the shell with the port it transfers. */
export const ShellHello = z.object({
  type: z.literal("hello"),
  version: z.number().int().positive(),
});

/** The SDK's answer: the version it speaks and what it is running. */
export const AppHello = z.object({
  type: z.literal("hello"),
  version: z.number().int().positive(),
  artifact: ArtifactId,
  revision: Revision,
});

const Label = z.string().min(1).max(maxLabelChars);

/** An id the app chooses for one call, which the shell's answer names again. */
export const ChannelRequest = z.string().min(1).max(64);

/** The most artifacts one artifacts.result carries: ten pages of each relation's listing. */
export const relayedArtifacts = 2000;

/** A call the shell relayed and the host or the shell refused: its error code and sentence. */
const Refused = z.object({
  request: ChannelRequest,
  ok: z.literal(false),
  error: z.string().min(1).max(64),
  message: z.string().max(2000),
});

/** app → shell. */
export const AppMessage = z.discriminatedUnion("type", [
  AppHello,
  /** The current view and the anchors visible on it, on load and on each history change. */
  z.object({
    type: z.literal("comments.view"),
    path: ViewPath,
    picksElements: z.literal(true).optional(),
    /**
     * The app can show a view that holds a target it cannot find right now (its onReveal), so the
     * shell waits for a reveal's answer before calling a thread no longer on the page.
     */
    reveals: z.literal(true).optional(),
    anchors: z.array(z.object({ part: Part, label: Label })).max(1000),
  }),
  /** Opens the composer on a target, only while the shell sees transient user activation. */
  z.object({
    type: z.literal("comments.propose"),
    target: CommentTarget,
    point: z.object({ x: z.number().finite(), y: z.number().finite() }).optional(),
  }),
  z.object({ type: z.literal("comments.togglePicker"), enabled: z.boolean() }),
  /** Which of the comments shown on this view the app found, for "no longer on the page". */
  z.object({
    type: z.literal("comments.anchored"),
    results: z.array(z.object({ id: CommentId, found: z.boolean() })).max(1000),
  }),
  /** The reader clicked a highlight. */
  z.object({ type: z.literal("comments.select"), id: CommentId }),
  /** The answer to one comments.reveal: whether the page shows its target now. */
  z.object({ type: z.literal("comments.revealed"), request: ChannelRequest, shown: z.boolean() }),
  /** Calls another artifact's opted-in read tool as the viewer, through the shell. */
  z.object({
    type: z.literal("tools.call"),
    request: ChannelRequest,
    artifact: ArtifactId,
    name: ToolName,
    arguments: z.record(z.string(), z.unknown()).optional(),
  }),
  /**
   * The artifacts the viewer can open, other than this one, within what the viewer or an admin
   * allowed this page to list, narrowed by `property` as a listing's filters narrow it.
   */
  z.object({
    type: z.literal("artifacts.list"),
    request: ChannelRequest,
    property: PropertyFilters.optional(),
  }),
]);
export type AppMessage = z.infer<typeof AppMessage>;

/** shell → app. */
export const ShellMessage = z.discriminatedUnion("type", [
  ShellHello,
  z.object({
    type: z.literal("comments.picker"),
    mode: z.enum(["off", "ready", "pick", "locked"]),
  }),
  /** The comments on this view, so the app can highlight them. */
  z.object({
    type: z.literal("comments.show"),
    comments: z.array(z.object({ id: CommentId, target: CommentTarget })),
  }),
  /** The reader picked a comment in the panel. */
  z.object({
    type: z.literal("comments.reveal"),
    /** Absent from a shell older than comments.revealed: the app reveals and does not answer. */
    request: ChannelRequest.optional(),
    id: CommentId,
    target: CommentTarget,
  }),
  /** The answer to one tools.call: the tool's answer, or why there is none. */
  z.discriminatedUnion("ok", [
    z.object({
      type: z.literal("tools.result"),
      request: ChannelRequest,
      ok: z.literal(true),
      result: ToolCalled,
    }),
    Refused.extend({ type: z.literal("tools.result") }),
  ]),
  /** The answer to one artifacts.list: `preview` is an absolute URL on the host. */
  z.discriminatedUnion("ok", [
    z.object({
      type: z.literal("artifacts.result"),
      request: ChannelRequest,
      ok: z.literal(true),
      artifacts: z
        .array(z.object({ id: ArtifactId, title: z.string(), preview: z.string().optional() }))
        .max(relayedArtifacts),
    }),
    Refused.extend({ type: z.literal("artifacts.result") }),
  ]),
]);
export type ShellMessage = z.infer<typeof ShellMessage>;
