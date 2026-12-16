// @bricole/sdk/server: inside an artifact's server code, per request. The host builds
// the request app code receives and forwards the caller as bricole-* headers; this entry reads
// them. Only the host sets those headers: it drops any a client sent.
import { contextHeaders } from "@bricole/protocol/constants";
import { BricoleError } from "./errors";
import type {
  ActorId,
  ArtifactId,
  ArtifactInfo,
  ConnectionId,
  Json,
  Revision,
  Viewer,
} from "./types";
import { isRole, viewerOf } from "./viewer";

export { BricoleError, type ErrorCode } from "./errors";
export { isReference } from "./link";
export type * from "./types";

export interface ServerBricole {
  /**
   * null only when the platform itself calls the code, as the tool-list probe at publish;
   * the host forwards no caller's request without a grant or a share link's visit. A visit's
   * viewer has kind `anonymous` and no `id`.
   */
  readonly viewer: Viewer | null;
  readonly artifact: ArtifactInfo;
  /** Present only when the revision declares `live`. Publishes through `env.LIVE`. */
  readonly live?: { publish(channel: string, event: Json): Promise<void> };
}

/** What the runtime binds as `env.LIVE` when the revision declares `live`. */
type LiveBinding = { publish(channel: string, event: Json): Promise<unknown> };

const isLive = (value: unknown): value is LiveBinding =>
  typeof value === "object" &&
  value !== null &&
  "publish" in value &&
  typeof value.publish === "function";

/**
 * The caller and artifact of one request. `env` is what the runtime gives server code; the SDK
 * reads only `LIVE`, when declared. There is no server people list: a page lists people in the
 * browser, and server code that must check a person compares their act_ ID.
 */
export function bricole(request: Request, env: { readonly LIVE?: unknown }): ServerBricole {
  const { headers } = request;
  const artifact = artifactOf(headers);
  const viewer = viewerFrom(headers);
  const binding = env.LIVE;
  if (!isLive(binding)) return { viewer, artifact };
  return {
    viewer,
    artifact,
    live: {
      publish: async (channel, event) => {
        await binding.publish(channel, event);
      },
    },
  };
}

function artifactOf(headers: Headers): ArtifactInfo {
  const id = headers.get(contextHeaders.artifactId);
  const revision = Number(headers.get(contextHeaders.artifactRevision));
  if (id === null || !id.startsWith("art_") || !Number.isSafeInteger(revision) || revision < 1)
    throw new BricoleError(
      "disconnected",
      "This request did not come through a Bricole host, so it names no artifact. Run the app behind the host; locally that is `bun run dev`.",
    );
  return {
    id: id as ArtifactId,
    title: decoded(headers.get(contextHeaders.artifactTitle)) ?? "",
    revision: revision as Revision,
  };
}

function viewerFrom(headers: Headers): Viewer | null {
  const id = headers.get(contextHeaders.viewerId);
  const role = headers.get(contextHeaders.viewerRole);
  const kind = headers.get(contextHeaders.viewerKind);
  const actions = (headers.get(contextHeaders.viewerCan) ?? "")
    .split(" ")
    .filter((each) => each !== "");
  // Someone who opened a share link: the host names no one, and gives only the viewer role.
  if (kind === "anonymous") {
    if (id !== null || role !== "viewer") throw incomplete();
    return viewerOf({ kind, role, actions });
  }
  if (id === null) return null;
  if (!id.startsWith("act_") || !isRole(role) || (kind !== "person" && kind !== "agent"))
    throw incomplete();
  const viaId = headers.get(contextHeaders.viaId);
  return viewerOf({
    id: id as ActorId,
    label: decoded(headers.get(contextHeaders.viewerLabel)) ?? "",
    kind,
    role,
    actions,
    ...(viaId === null
      ? {}
      : {
          via: {
            id: viaId as ConnectionId,
            label: decoded(headers.get(contextHeaders.viaLabel)) ?? "",
          },
        }),
  });
}

const incomplete = () =>
  new BricoleError(
    "disconnected",
    "The host's viewer headers are incomplete, so this request cannot say who is asking.",
  );

/** Labels and titles travel percent-encoded, so any Unicode fits in a header. */
function decoded(value: string | null): string | undefined {
  if (value === null) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
