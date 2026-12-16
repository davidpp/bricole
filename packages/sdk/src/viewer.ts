import type { ActorId, ConnectionId, Role, Viewer } from "./types";

const roles: readonly string[] = ["viewer", "contributor", "editor", "owner"];

export const isRole = (value: unknown): value is Role =>
  typeof value === "string" && roles.includes(value);

/** What the host says about the caller, from the bricole-* headers or /__bricole/context. */
export type ViewerFields =
  | {
      readonly id: ActorId;
      readonly label: string;
      readonly kind: "person" | "agent";
      readonly role: Role;
      /** Effective actions, already narrowed by a connection's scopes: the SDK maps nothing itself. */
      readonly actions: readonly string[];
      readonly via?: { readonly id: ConnectionId; readonly label: string };
    }
  | { readonly kind: "anonymous"; readonly role: "viewer"; readonly actions: readonly string[] };

/**
 * The viewer as app code sees it. `can` answers from the host's list of effective actions, so the
 * SDK holds no role-to-action table and an action the platform does not define answers false.
 */
export function viewerOf(fields: ViewerFields): Viewer {
  const actions = new Set(fields.actions);
  const can = (action: string) => actions.has(action);
  if (fields.kind === "anonymous") return { kind: fields.kind, role: fields.role, can };
  const { id, label, kind, role, via } = fields;
  return { id, label, kind, role, ...(via === undefined ? {} : { via }), can };
}
