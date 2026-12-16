import { ticketLifetimeMs } from "../../domain/entry-ticket";
import { ActorId, type ArtifactId, type Result } from "@bricole/protocol";
import { selectLiveSession, selectRedeemableTicket } from "./credential-read";
import { deleteExpiredTickets, insertEntryTicket, markTicketUsed } from "./credential-write";
import type { CredentialDigest } from "./rpc";

// Entry tickets: random, bound to the actor, the artifact and the session, usable
// once within 60 seconds. The host's entry page issues one and its form carries it by POST to the
// artifact's origin, which spends it for the artifact cookie.

/** No live session, or no ticket that may still be spent: the two look the same to the caller. */
export type NoTicket = { readonly error: "not-found" };

/** Records a ticket's digest for the entry page to carry, while the session that asks is alive. */
export function issueEntryTicket(
  storage: DurableObjectStorage,
  ticket: {
    readonly digest: CredentialDigest;
    readonly actor: ActorId;
    readonly artifact: ArtifactId;
    readonly session: CredentialDigest;
  },
): Result<void, NoTicket> {
  const { sql } = storage;
  return storage.transactionSync((): Result<void, NoTicket> => {
    const now = new Date();
    if (selectLiveSession(sql, ticket.session, ticket.actor, now.toISOString()) === undefined)
      return { ok: false, error: { error: "not-found" } };
    // Each entry issues one, so pruning here keeps the table bounded without an alarm.
    deleteExpiredTickets(sql, now.toISOString());
    insertEntryTicket(sql, ticket, new Date(now.getTime() + ticketLifetimeMs).toISOString());
    return { ok: true, value: undefined };
  });
}

/**
 * Spends a ticket for `artifact` once, answering who it was for and the session it is bound to.
 * A used, expired or foreign ticket, or one whose session has ended, is not-found.
 */
export function redeemEntryTicket(
  storage: DurableObjectStorage,
  digest: CredentialDigest,
  artifact: ArtifactId,
): Result<{ readonly actor: ActorId; readonly session: CredentialDigest }, NoTicket> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<{ readonly actor: ActorId; readonly session: CredentialDigest }, NoTicket> => {
      const now = new Date().toISOString();
      const row = selectRedeemableTicket(sql, digest, artifact, now);
      if (row === undefined) return { ok: false, error: { error: "not-found" } };
      const session = row["session"];
      if (typeof session !== "string") throw new Error("an entry ticket names no session");
      markTicketUsed(sql, digest, now);
      return { ok: true, value: { actor: ActorId.parse(row["actor"]), session } };
    },
  );
}
