import { minute } from "@bricole/protocol/constants";
import { ActorId } from "@bricole/protocol";
import { z } from "zod";
import type { ObjectContext } from "../context";
import { actorRole, readHead } from "./stored";
import { grantOf, writeGrantedRole } from "./stored-grants";

export const inviteRole = z.enum(["viewer", "contributor"]);
export type InviteRole = z.infer<typeof inviteRole>;
const row = z.object({
  id: z.uuid(),
  email: z.email(),
  role: inviteRole,
  invited_by: ActorId,
  expires: z.number().int(),
});
export type PendingInvitation = z.infer<typeof row>;

function canInvite(sql: SqlStorage, actor: ActorId) {
  const grant = grantOf(sql, actor);
  return (
    grant?.role === "owner" && grant.removalSeq === undefined && actorRole(sql, actor) === "owner"
  );
}

export function pendingInvitations(sql: SqlStorage, owner: ActorId) {
  if (!canInvite(sql, owner)) return undefined;
  return sql
    .exec("SELECT * FROM invitations WHERE expires > ? ORDER BY email", Date.now())
    .toArray()
    .map((item) => row.parse(item));
}

/**
 * Records an invitation, or resends a pending one. A new one is stamped to end `lifetimeMs` from
 * now, lifetimes.invitationSeconds; a resend keeps its end, so a lifetime lowered later leaves it.
 */
export function offerInvitation(
  storage: DurableObjectStorage,
  owner: ActorId,
  email: string,
  role: InviteRole,
  lifetimeMs: number,
  pendingId?: string,
) {
  return storage.transactionSync(() => {
    const { sql } = storage;
    if (!canInvite(sql, owner)) return "missing";
    const now = Date.now();
    sql.exec("DELETE FROM invitations WHERE expires <= ?", now);
    const existing = sql
      .exec("SELECT id, role, sent_at FROM invitations WHERE email = ?", email)
      .toArray()[0];
    if (pendingId !== undefined && existing?.["id"] !== pendingId) return "gone";
    if (existing) {
      if (existing["role"] !== role) return "different-role";
      if (Number(existing["sent_at"]) > now - minute) return "recent";
      sql.exec("UPDATE invitations SET sent_at = ? WHERE email = ?", now, email);
    } else {
      sql.exec(
        "INSERT INTO invitations (id, email, role, invited_by, expires, sent_at) VALUES (?, ?, ?, ?, ?, ?)",
        crypto.randomUUID(),
        email,
        role,
        owner,
        now + lifetimeMs,
        now,
      );
    }
    return "send";
  });
}

export function cancelInvitation(storage: DurableObjectStorage, owner: ActorId, id: string) {
  return storage.transactionSync(() => {
    if (!canInvite(storage.sql, owner)) return "missing";
    return storage.sql.exec("DELETE FROM invitations WHERE id = ?", id).rowsWritten === 1
      ? "cancelled"
      : "gone";
  });
}

export function recipientInvitation(sql: SqlStorage, email: string) {
  const item = sql
    .exec("SELECT * FROM invitations WHERE email = ? AND expires > ?", email, Date.now())
    .toArray()[0];
  if (!item) return undefined;
  const pending = row.parse(item);
  if (!canInvite(sql, pending.invited_by)) return undefined;
  const head = readHead(sql);
  return head && { ...pending, title: head.title };
}

/**
 * Whether an unexpired invitation from a current owner awaits `email`, for the sign-in that opens
 * it: an answer of yes or no, never the offer, since the address is not yet proven.
 */
export function invitationPending(sql: SqlStorage, email: string): boolean {
  return recipientInvitation(sql, email) !== undefined;
}

/** The shell attests this session actor's verified email. Bind and consume the displayed offer
 * in the grant transaction so a duplicate POST or an earlier offer cannot restore access. */
export async function claimInvitation(
  context: ObjectContext,
  actor: ActorId,
  email: string,
  id: string,
) {
  const { storage } = context;
  const accepted = storage.transactionSync(() => {
    const pending = recipientInvitation(storage.sql, email);
    if (pending?.id !== id) return false;
    const current = grantOf(storage.sql, actor);
    if (current?.removalSeq !== undefined) return false;
    if (!current || (current.role === "viewer" && pending.role === "contributor"))
      writeGrantedRole(
        storage.sql,
        { actor: pending.invited_by, credential: { kind: "session" } },
        actor,
        pending.role,
      );
    storage.sql.exec("DELETE FROM invitations WHERE id = ?", id);
    return true;
  });
  if (accepted) await context.wake();
  return accepted;
}
