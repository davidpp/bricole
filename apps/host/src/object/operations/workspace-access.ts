import type { Result, WorkspaceAccess } from "@bricole/protocol";
import { effectiveActions } from "../../domain/actions";
import { decideArtifact } from "../../domain/gate";
import type { ObjectContext } from "../context";
import { closes, end, subscriberOfSocket } from "../live/subscriber";
import type { ActorCaller, Denied } from "../rpc";
import { putWorkspaceRole } from "../storage/grant-write";
import { actorRole, roleOf, workspaceRole } from "./stored";
import { attributionOf, recordFact } from "./stored-events";

// What everyone signed in to the workspace may do here without a grant. The role lives on the
// artifact and every gate reads it with the caller's own grant, so it needs no row per person and
// covers whoever joins later. The listing index holds grants only, so it lists nothing new.

const gate = (sql: SqlStorage, caller: ActorCaller) =>
  decideArtifact("grants.manage", roleOf(sql, caller), caller.credential, []);

export function getWorkspaceAccess(
  sql: SqlStorage,
  caller: ActorCaller,
): Result<WorkspaceAccess, Denied> {
  const auth = gate(sql, caller);
  return auth.ok ? { ok: true, value: { role: workspaceRole(sql) } } : auth;
}

/**
 * Sets the role with its fact in one transaction; asking for the role it has records nothing. Then
 * ends the open streams of everyone it leaves without access.
 */
export function setWorkspaceAccess(
  context: ObjectContext,
  caller: ActorCaller,
  { role }: WorkspaceAccess,
): Result<WorkspaceAccess, Denied> {
  const { storage } = context;
  const { sql } = storage;
  const result = storage.transactionSync((): Result<WorkspaceAccess, Denied> => {
    const auth = gate(sql, caller);
    if (!auth.ok) return auth;
    if (role !== workspaceRole(sql)) {
      putWorkspaceRole(sql, role);
      recordFact(
        sql,
        attributionOf(caller),
        role === null
          ? { type: "workspace-access.removed", refs: {} }
          : { type: "workspace-access.set", refs: { role } },
      );
    }
    return { ok: true, value: { role } };
  });
  if (result.ok && role === null) endStreamsWithoutAccess(context);
  return result;
}

function endStreamsWithoutAccess(context: ObjectContext): void {
  for (const socket of context.state.getWebSockets()) {
    const subscriber = subscriberOfSocket(socket);
    if (subscriber === undefined) continue;
    const role = actorRole(context.storage.sql, subscriber.actor);
    if (!effectiveActions(role, subscriber.credential).has("artifact.read"))
      end(socket, closes.grantGone);
  }
}
