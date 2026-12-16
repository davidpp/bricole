import { z } from "zod";
import { ActorKind } from "./actors";
import { ActorId, ArtifactId, ConnectionId, Revision } from "./ids";
import { Binding } from "./manifest";
import { Role } from "./primitives";

// What an artifact's code receives about who is asking. Server code reads it as the
// bricole-* headers in constants.ts; browser code reads it from /__bricole/context. It is identity,
// never a credential: every credential ends at the host.

export const ArtifactInfo = z.object({ id: ArtifactId, title: z.string(), revision: Revision });
export type ArtifactInfo = z.infer<typeof ArtifactInfo>;

/** A person or an agent holding a grant: who they are, their role and what it lets them do. */
export const MemberViewer = z.object({
  /** The person, for a connected agent too. */
  id: ActorId,
  label: z.string(),
  kind: ActorKind,
  role: Role,
  /** Already intersected with a connection's scopes, so app code never maps scopes itself. */
  actions: z.array(z.string()),
  via: z.object({ id: ConnectionId, label: z.string() }).optional(),
});
export type MemberViewer = z.infer<typeof MemberViewer>;

/**
 * Someone who opened a share link: the viewer role narrowed to what the link gives,
 * and no `id` or `label` at all, so code must rule out this kind before it can name anyone.
 */
export const AnonymousViewer = z.object({
  kind: z.literal("anonymous"),
  role: z.literal("viewer"),
  actions: z.array(z.string()),
});
export type AnonymousViewer = z.infer<typeof AnonymousViewer>;

export const ContextViewer = z.discriminatedUnion("kind", [MemberViewer, AnonymousViewer]);
export type ContextViewer = z.infer<typeof ContextViewer>;

/**
 * What app code receives about a request: a member, a link visitor, or no viewer, absent only when
 * the platform itself calls the code, as the tool-list probe at publish.
 */
export const AppContext = z.object({ artifact: ArtifactInfo, viewer: ContextViewer.optional() });
export type AppContext = z.infer<typeof AppContext>;

/**
 * GET /__bricole/context on the artifact's origin, which the browser SDK's connect() reads: the
 * caller, the revision it runs, the shell origin whose port it may accept, and the head's bindings,
 * so `live` exists only where declared. `base`, for an instance once served, is the base revision
 * it serves, which moves while the instance's revision stays put.
 */
export const BricoleContext = z.object({
  artifact: ArtifactInfo,
  viewer: ContextViewer,
  shellOrigin: z.url(),
  bindings: z.array(Binding),
  base: z.object({ artifact: ArtifactId, revision: Revision }).exactOptional(),
});
export type BricoleContext = z.infer<typeof BricoleContext>;
