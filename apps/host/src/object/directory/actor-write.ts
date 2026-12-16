import type { Actor, ActorId, HostRole } from "@bricole/protocol";

export function insertActor(sql: SqlStorage, actor: Actor, createdAt: string): void {
  sql.exec(
    "INSERT INTO actors (id, label, host_role, created_at) VALUES (?, ?, ?, ?)",
    actor.id,
    actor.label,
    actor.hostRole,
    createdAt,
  );
}

/**
 * The CREATORS grant at sign-in: lifts a member to creator. It only ever raises a member, so an
 * admin on the list stays admin and nothing here takes a role away.
 */
export const grantCreateStatement =
  "UPDATE actors SET host_role = 'creator' WHERE id = ? AND host_role = 'member'";

export function grantCreate(sql: SqlStorage, actor: ActorId): void {
  sql.exec(grantCreateStatement, actor);
}

/** Binds the role, then the actor: replaces its host role, whatever it was. */
export const setHostRoleStatement = "UPDATE actors SET host_role = ? WHERE id = ?";

export function setHostRole(sql: SqlStorage, actor: ActorId, role: HostRole): void {
  sql.exec(setHostRoleStatement, role, actor);
}

export function insertAccessLink(
  sql: SqlStorage,
  issuer: string,
  subject: string,
  actor: ActorId,
  linkedAt: string,
  email: string | null = null,
): void {
  sql.exec(
    "INSERT INTO access_links (issuer, subject, actor, linked_at, email) VALUES (?, ?, ?, ?, ?)",
    issuer,
    subject,
    actor,
    linkedAt,
    email,
  );
}

/** Keeps the address this sign-in proved on the link: the latest proof wins. */
export function keepLinkEmail(
  sql: SqlStorage,
  issuer: string,
  subject: string,
  email: string,
): void {
  sql.exec(
    "UPDATE access_links SET email = ? WHERE issuer = ? AND subject = ?",
    email,
    issuer,
    subject,
  );
}
