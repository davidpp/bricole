import type { EventEnvelope, Json, PlatformEvent } from "@bricole/protocol";
import type { ArtifactRuntime } from "../runtime/runtime";
import type { DirectoryObject } from "./directory/directory-object";

/**
 * What every operation of the supervisor works with, handed in by artifact-object.ts so that an
 * operation reaches storage, the runtime, the directory and the live streams without editing the
 * class. The runtime is runtime/facets.ts.
 */
export type ObjectContext = {
  /**
   * The instance's own state: its storage, its hibernatable sockets, and its identity for memory
   * that must last as long as the instance, such as publish's running attempts or the runtime's
   * confirmed version. An area keeps that memory in a module-level WeakMap keyed by this state.
   */
  readonly state: DurableObjectState;
  readonly storage: DurableObjectStorage;
  readonly runtime: ArtifactRuntime;
  readonly directory: DurableObjectStub<DirectoryObject>;
  /** Hands a platform event to the stream holder, which stamps and delivers it (object/live). */
  readonly notify: (event: PlatformEvent) => Promise<void>;
  /**
   * Hands an app's event on one of its channels to the stream holder, from publishEvent or
   * env.LIVE, and answers the envelope it delivered, stamped with the holder's `at`.
   */
  readonly publish: (channel: string, event: Json) => Promise<EventEnvelope>;
  /** Asks the alarm to run the due work soon, as a create, grant or publish does after committing. */
  readonly wake: () => Promise<void>;
  readonly env: Env;
};

/** An operation's own answer while it is not built yet. */
export type Unbuilt = { readonly error: "unavailable" };

export const unbuilt = { ok: false, error: { error: "unavailable" } } as const;

/** Due work the alarm runs: the time it wants to run again, or undefined when nothing is left. */
export type DueWork = (context: ObjectContext) => Promise<number | undefined>;
