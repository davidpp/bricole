// /__bricole/context and the people list as the browser entry reads them, checked by hand: the SDK
// carries no validator into an app.
import type { ArtifactId, ArtifactInfo, ConnectionId, Member, Revision } from "./types";
import { isRole, type ViewerFields } from "./viewer";

export type Context = {
  readonly artifact: ArtifactInfo;
  readonly viewer: ViewerFields;
  readonly shellOrigin: string;
  readonly bindings: readonly string[];
  /** For an instance once served, the base revision it serves. */
  readonly base?: { readonly artifact: string; readonly revision: number };
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isKind = (value: unknown): value is "person" | "agent" =>
  value === "person" || value === "agent";

export function isMember(value: unknown): value is Member {
  return (
    isObject(value) &&
    typeof value["id"] === "string" &&
    value["id"].startsWith("act_") &&
    typeof value["label"] === "string" &&
    isKind(value["kind"]) &&
    isRole(value["role"])
  );
}

/** BricoleContext, or undefined when the body does not have its shape. */
export function contextOf(body: unknown): Context | undefined {
  if (!isObject(body)) return undefined;
  const { artifact, viewer, shellOrigin, bindings, base } = body;
  if (!isObject(artifact) || !isObject(viewer)) return undefined;
  const { id, title, revision } = artifact;
  if (typeof id !== "string" || !id.startsWith("art_") || typeof title !== "string")
    return undefined;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1)
    return undefined;
  if (typeof shellOrigin !== "string" || !Array.isArray(bindings)) return undefined;
  const fields = viewerFieldsOf(viewer);
  if (fields === undefined) return undefined;
  return {
    artifact: { id: id as ArtifactId, title, revision: revision as Revision },
    viewer: fields,
    shellOrigin,
    bindings: bindings.filter((binding): binding is string => typeof binding === "string"),
    ...(isObject(base) &&
    typeof base["artifact"] === "string" &&
    typeof base["revision"] === "number" &&
    Number.isSafeInteger(base["revision"])
      ? { base: { artifact: base["artifact"], revision: base["revision"] } }
      : {}),
  };
}

function viewerFieldsOf(viewer: Record<string, unknown>): ViewerFields | undefined {
  const { kind, role, actions, via } = viewer;
  if (!Array.isArray(actions)) return undefined;
  const held = actions.filter((action): action is string => typeof action === "string");
  if (kind === "anonymous")
    return role === "viewer" && !("id" in viewer) && !("label" in viewer)
      ? { kind, role, actions: held }
      : undefined;
  if (!isMember(viewer)) return undefined;
  const viaOk =
    via === undefined ||
    (isObject(via) && typeof via["id"] === "string" && typeof via["label"] === "string");
  if (!viaOk) return undefined;
  return {
    id: viewer.id,
    label: viewer.label,
    kind: viewer.kind,
    role: viewer.role,
    actions: held,
    ...(isObject(via)
      ? { via: { id: via["id"] as ConnectionId, label: String(via["label"]) } }
      : {}),
  };
}
