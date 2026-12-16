import type { ActorId, Comment, NamedActor, Resolution } from "@bricole/protocol";
import type { Denied } from "../../object/rpc";
import type { StoredComment, StoredResolution } from "../../object/operations/stored-comments";
import { directory } from "../identity/store";
import { refusal } from "./refusal";

// The artifact object knows comment authors and resolvers by actor ID; the directory knows their
// labels. These name them after the object has decided the caller may read the answer, so a name
// is released only with an answer the caller was already allowed.
//
// `via` stays unnamed: a connection ID gets no label here. The object stores it, and naming it is
// the directory's to add.

/**
 * Names every actor the comments and resolutions mention, in at most one directory call. `known`
 * are actors already named, such as the caller before a post, so a fresh comment needs no call.
 */
export async function nameComments(
  env: Env,
  comments: readonly StoredComment[],
  known: readonly NamedActor[] = [],
): Promise<Comment[]> {
  const ids = comments.flatMap((comment) => [comment.author.id, ...resolverOf(comment.resolution)]);
  const name = await names(env, ids, known);
  return comments.map((comment) => named(comment, name));
}

/** Names one resolution, for the stale-resolution answer. */
export async function nameResolution(
  env: Env,
  resolution: StoredResolution,
): Promise<{ resolution: Resolution; by: NamedActor | undefined }> {
  const name = await names(env, resolverOf(resolution));
  return {
    resolution: namedResolution(resolution, name),
    by: resolution.by === undefined ? undefined : name(resolution.by),
  };
}

const resolverOf = (resolution: StoredResolution | undefined): ActorId[] =>
  resolution?.by === undefined ? [] : [resolution.by];

async function names(
  env: Env,
  ids: readonly ActorId[],
  known: readonly NamedActor[] = [],
): Promise<(id: ActorId) => NamedActor> {
  const found = new Map(known.map((actor) => [actor.id, actor] as const));
  const missing = [...new Set(ids)].filter((id) => !found.has(id));
  if (missing.length > 0)
    for (const actor of await directory(env).named(missing)) found.set(actor.id, actor);
  return (id) => {
    const actor = found.get(id);
    // Actors are never deleted, and every comment and resolution names one that acted.
    if (actor === undefined)
      throw new Error(`actor ${id} acted on a comment but is not in the directory`);
    return actor;
  };
}

function named(comment: StoredComment, name: (id: ActorId) => NamedActor): Comment {
  const { author, via: _via, resolution, ...rest } = comment;
  return {
    ...rest,
    author: { ...name(author.id), role: author.role },
    ...(resolution === undefined ? {} : { resolution: namedResolution(resolution, name) }),
  };
}

function namedResolution(
  resolution: StoredResolution,
  name: (id: ActorId) => NamedActor,
): Resolution {
  const { state, version, by, at } = resolution;
  if (by === undefined) return { state, version };
  return {
    state,
    version,
    by: { id: by, label: name(by).label },
    ...(at === undefined ? {} : { at }),
  };
}

/**
 * The gate's decision as these operations answer it. Their gate names no binding, so `live-off`
 * cannot come back; a definition that lists no `live-off` keeps that out of its answers.
 */
export function commentRefusal(denied: Denied) {
  const { error, headers } = refusal(denied);
  if (error.error === "live-off") throw new Error("a comment gate requires no binding");
  return { ok: false, error, ...(headers === undefined ? {} : { headers }) } as const;
}
