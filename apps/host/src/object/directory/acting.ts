import {
  HostRole,
  hostScopeFor,
  type ActorId,
  type HostAction,
  type Result,
} from "@bricole/protocol";
import { hostRoleActions } from "../../domain/actions";
import { selectActor } from "./actor-read";
import { liveConnectionOf, selectLiveSession, selectTokenActor } from "./credential-read";
import type { Acting, CredentialEnded, CredentialSource, NotPermitted } from "./rpc";

// The acting principal of a host write, decided again inside the write's transaction: a demotion,
// a disable, a revoke or a sign-out landing between the edge's gate and the write stops the write.

/**
 * Whether `source` still stands as `actor`'s own. A connection counts only for an action a
 * delegated scope can carry; a publish credential never acts at host scope.
 */
function stands(
  sql: SqlStorage,
  actor: ActorId,
  source: CredentialSource,
  action: HostAction,
  now: string,
): boolean {
  switch (source.kind) {
    case "session":
      return selectLiveSession(sql, source.digest, actor, now) !== undefined;
    case "token":
      return selectTokenActor(sql, source.digest, now)?.["id"] === actor;
    case "connection":
      return (
        hostScopeFor(action) !== null &&
        !sql.exec(liveConnectionOf, source.id, actor, now).next().done
      );
    case "publish-credential":
      return false;
  }
}

/**
 * Who to record as having acted, null for the operator. An actor's credential must still stand as
 * its own, and its host role must still hold `action`.
 */
export function actingAs(
  sql: SqlStorage,
  by: Acting,
  action: HostAction,
  now: string,
): Result<ActorId | null, CredentialEnded | NotPermitted> {
  if (by.kind === "operator") return { ok: true, value: null };
  if (!stands(sql, by.actor, by.source, action, now))
    return { ok: false, error: { error: "credential-ended" } };
  const role = HostRole.safeParse(selectActor(sql, by.actor)?.["host_role"]);
  if (!role.success || !hostRoleActions[role.data].has(action))
    return { ok: false, error: { error: "not-permitted" } };
  return { ok: true, value: by.actor };
}

/**
 * Whether taking `actor` out of the enabled admins leaves none, for an actor acting. Only the
 * operator token may leave a host without an admin, since only it recovers one.
 */
export function wouldLeaveNoAdmin(sql: SqlStorage, by: Acting, actor: ActorId): boolean {
  if (by.kind === "operator") return false;
  const [row] = sql
    .exec<{ target: number; others: number }>(
      `SELECT
         EXISTS (SELECT 1 FROM actors WHERE id = ?1 AND host_role = 'admin' AND disabled_at IS NULL)
           AS target,
         (SELECT count(*) FROM actors WHERE id != ?1 AND host_role = 'admin' AND disabled_at IS NULL)
           AS others`,
      actor,
    )
    .toArray();
  return row?.target === 1 && row.others === 0;
}
