import type { ActorId, Grant, Member, NamedActor } from "@bricole/protocol";
import { directory } from "./identity/store";

// The artifact object knows who holds a grant by actor ID only; the directory knows their labels.
// These join the two after the object has checked the caller's grant, so a name is released only
// with an answer the caller was already allowed. The one exception is `nameActor`, which the
// comment route calls on the caller's own ID before its write. Sharing shows the people it is
// shared with.

/** Each actor's label and kind, in one directory call. */
async function named(env: Env, ids: Iterable<ActorId>): Promise<(id: ActorId) => NamedActor> {
  const unique = [...new Set(ids)];
  const found = new Map(
    unique.length === 0
      ? []
      : (await directory(env).named(unique)).map((actor) => [actor.id, actor] as const),
  );
  return (id) => {
    const actor = found.get(id);
    // Actors are never deleted and every grant names one, so a missing actor is corrupt state.
    if (actor === undefined)
      throw new Error(`actor ${id} holds a grant but is not in the directory`);
    return actor;
  };
}

/** The people on an artifact, in the object's order: the owner first. */
export async function namePeople(env: Env, grants: readonly Grant[]): Promise<Member[]> {
  const name = await named(
    env,
    grants.map((grant) => grant.actor),
  );
  return grants.map(({ actor, role }) => ({ ...name(actor), role }));
}

/** Actors the object listed after its own check, named, in its order. */
export async function nameActors(env: Env, ids: readonly ActorId[]): Promise<NamedActor[]> {
  const name = await named(env, ids);
  return ids.map(name);
}

/**
 * One actor's label and kind, released without a grant check, so only for the caller's own ID.
 * The comment route asks this before its write, so a failing directory refuses a comment that was
 * never stored instead of failing one that was.
 */
export async function nameActor(env: Env, id: ActorId): Promise<NamedActor> {
  return (await named(env, [id]))(id);
}
