// The shared types of both entries, taken from protocol as types only, so no
// validator ships in an app bundle.
import type {
  Action,
  ActorId,
  ArtifactId,
  CommentTarget,
  ConnectionId,
  EntityKey,
  Json,
  Member,
  NamedActor,
  PresenceSender,
  Revision,
  Role,
} from "@bricole/protocol";

export type {
  Action,
  ActorId,
  ArtifactId,
  CommentTarget,
  ConnectionId,
  EntityKey,
  Json,
  Member,
  PresenceSender,
  Revision,
  Role,
};

export type Actor = NamedActor;

export type ArtifactInfo = {
  readonly id: ArtifactId;
  readonly title: string;
  /**
   * In the browser, the revision this page loaded, as the host stamped its response; a later
   * publish leaves it as it is. A browser that lists no stamp gives the head when connect() read
   * it instead, which is later than the page only if a publish landed in between.
   */
  readonly revision: Revision;
};

/** Whether the viewer holds an action now; an action the platform does not define answers false. */
type Can = { can(action: Action | (string & {})): boolean };

/** A person or an agent holding a grant on this artifact. */
export type MemberViewer = Member &
  Can & {
    /** A connected agent acting for this person. */
    readonly via?: { readonly id: ConnectionId; readonly label: string };
  };

/**
 * Someone who opened a share link: read only, and anonymous to the app. It has no
 * `id` or `label`, so code reads either only after ruling this kind out.
 */
export type AnonymousViewer = Can & { readonly kind: "anonymous"; readonly role: "viewer" };

/** Who is asking. Check `can` for what they may do, and `kind` before naming them. */
export type Viewer = MemberViewer | AnonymousViewer;

/** Another artifact's tool answer, relayed by the shell: its content and the revision that ran it. */
export type ToolResult = {
  readonly content: readonly Readonly<Record<string, unknown>>[];
  readonly structuredContent?: Readonly<Record<string, unknown>>;
  readonly revision: Revision;
};

/** What `bricole.artifacts.list()` takes: property filters that narrow what the page may list. */
export type ListOptions = { readonly property?: readonly string[] };

/** An artifact the viewer can open, other than this one. `preview` is its image's absolute URL. */
export type ListedArtifact = {
  readonly id: ArtifactId;
  readonly title: string;
  readonly preview?: string;
};
