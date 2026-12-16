import type { ActorId } from "@bricole/protocol";
import type { ObjectContext } from "../context";
import { grantOf } from "./stored-grants";
import { readHead } from "./stored";
import { recordFact } from "./stored-events";

export function deletionState(sql: SqlStorage): "active" | "pending" | "indexed" {
  const row = sql.exec("SELECT indexed FROM artifact_deletion").next();
  return row.done ? "active" : row.value["indexed"] === 0 ? "pending" : "indexed";
}

export async function deliverDeletion(context: ObjectContext): Promise<boolean> {
  const { sql } = context.storage;
  if (deletionState(sql) !== "pending") return true;
  const head = readHead(sql);
  if (!head) throw new Error("a deleted artifact has no head");
  try {
    await context.directory.hideDeletedArtifact(head.id);
  } catch {
    console.error("Artifact deletion directory update pending");
    return false;
  }
  sql.exec("UPDATE artifact_deletion SET indexed = 1");
  return true;
}

export function deletionForOwner(sql: SqlStorage, actor: ActorId) {
  const grant = grantOf(sql, actor);
  if (grant?.role !== "owner" || grant.removalSeq !== undefined) return undefined;
  const head = readHead(sql);
  return head && { state: deletionState(sql), title: head.title };
}

/** The shell has checked the session and CSRF. Retained owners can retry a lost confirmation. */
export async function deleteArtifact(
  context: ObjectContext,
  actor: ActorId,
): Promise<"deleted" | "pending" | "not-found" | "forbidden"> {
  const { sql } = context.storage;
  const grant = grantOf(sql, actor);
  if (!grant || grant.removalSeq !== undefined) return "not-found";
  if (grant.role !== "owner") return deletionState(sql) === "active" ? "forbidden" : "not-found";
  if (deletionState(sql) === "active") {
    const alarm = context.wake();
    context.storage.transactionSync(() => {
      sql.exec(
        "INSERT INTO artifact_deletion (singleton, deleted_by, deleted_at) VALUES (1, ?, ?)",
        actor,
        new Date().toISOString(),
      );
      // The shell's deletion route, which takes a signed-in session and nothing else, is the only
      // caller, so the session is the credential.
      recordFact(
        sql,
        { actor, credential: { kind: "session" } },
        { type: "artifact.deleted", refs: {} },
      );
    });
    for (const socket of context.state.getWebSockets()) {
      if (socket.readyState === WebSocket.OPEN) socket.close(1008, "Artifact unavailable");
    }
    await alarm;
  }
  return (await deliverDeletion(context)) ? "deleted" : "pending";
}
