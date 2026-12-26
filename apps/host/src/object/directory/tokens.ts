import {
  formatId,
  type ActorId,
  type AgentTokenListing,
  type Result,
  type RevokedAgentToken,
  TokenId,
} from "@bricole/protocol";
import { linkedBy, selectActor } from "./actor-read";
import { selectLiveTokens, selectTokenActor } from "./credential-read";
import { insertAgentToken, revokeAgentToken, serviceTokenEnd } from "./credential-write";
import { isDisabled, toActor, toRevokedToken, toTokenListing } from "./decode";
import { actingAs } from "./acting";
import type { Acting, ActorRecord, CredentialDigest, CredentialEnded, NotPermitted } from "./rpc";

// Service-agent tokens: stored as digests, named by tok_ IDs, revoked by a stamp.

export type NoSuchActor = { readonly error: "not-found" };
export type NoSuchToken = { readonly error: "no-token" };
/** The operator disabled the actor: nothing new starts for it until enabled. */
export type ActorDisabled = { readonly error: "disabled" };

export type SessionRequired = { readonly error: "session-required" };
type Issued = { actor: ActorRecord; tokenId: TokenId };

/**
 * Records a new token's digest under a fresh `tok_` ID, the name an admin revokes it by, as `by`
 * acting with credentials.manage. An actor of `organizationIssuer` gets none: its agents hold only
 * the short credentials the organization vouches for.
 */
export function issueToken(
  storage: DurableObjectStorage,
  actor: ActorId,
  digest: CredentialDigest,
  by: Acting,
  managedGoogle: boolean,
  organizationIssuer?: string,
): Result<Issued, NoSuchActor | ActorDisabled | CredentialEnded | NotPermitted | SessionRequired> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<
      Issued,
      NoSuchActor | ActorDisabled | CredentialEnded | NotPermitted | SessionRequired
    > => {
      // A bearer cannot extend its own authority by issuing another token.
      if (managedGoogle && by.kind === "actor" && by.source.kind !== "session")
        return { ok: false, error: { error: "session-required" } };
      const now = new Date();
      const acting = actingAs(sql, by, "credentials.manage", now.toISOString());
      if (!acting.ok) return acting;
      const row = selectActor(sql, actor);
      const record = toActor(row);
      if (row === undefined || record === undefined)
        return { ok: false, error: { error: "not-found" } };
      if (isDisabled(row)) return { ok: false, error: { error: "disabled" } };
      if (linkedBy(sql, actor, organizationIssuer))
        return { ok: false, error: { error: "session-required" } };
      const tokenId = formatId("tok", crypto.getRandomValues(new Uint8Array(26)));
      insertAgentToken(
        sql,
        tokenId,
        digest,
        actor,
        now.toISOString(),
        serviceTokenEnd(now, managedGoogle),
      );
      return { ok: true, value: { actor: record, tokenId } };
    },
  );
}

/** The actor of a live token. Asked on every request, so a revocation applies to the next one. */
export function actorForToken(
  storage: DurableObjectStorage,
  digest: CredentialDigest,
): (ActorRecord & { readonly token: TokenId; readonly tokenEnd?: string }) | undefined {
  const row = selectTokenActor(storage.sql, digest, new Date().toISOString());
  const actor = toActor(row);
  const end = row?.["expires_at"];
  return (
    actor && {
      ...actor,
      token: TokenId.parse(row?.["token"]),
      ...(typeof end === "string" && { tokenEnd: end }),
    }
  );
}

/**
 * `actor`'s tokens that still work, oldest first: IDs and issue times, never a digest. As `by`
 * acting with credentials.manage, checked in the read's transaction.
 */
export function listTokens(
  storage: DurableObjectStorage,
  actor: ActorId,
  by: Acting,
): Result<AgentTokenListing[], NoSuchActor | CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<AgentTokenListing[], NoSuchActor | CredentialEnded | NotPermitted> => {
      const now = new Date().toISOString();
      const acting = actingAs(sql, by, "credentials.manage", now);
      if (!acting.ok) return acting;
      if (selectActor(sql, actor) === undefined)
        return { ok: false, error: { error: "not-found" } };
      return {
        ok: true,
        value: selectLiveTokens(sql, actor, now).map(toTokenListing),
      };
    },
  );
}

/**
 * Revokes one of `actor`'s tokens, as `by` acting with credentials.manage: from the next request
 * on, it authenticates nothing. The actor's other tokens, its grants and its sessions are
 * untouched. A token already revoked, one of another actor or an unknown ID is `no-token`, and
 * nothing changes.
 */
export function revokeToken(
  storage: DurableObjectStorage,
  actor: ActorId,
  token: TokenId,
  by: Acting,
): Result<RevokedAgentToken, NoSuchActor | NoSuchToken | CredentialEnded | NotPermitted> {
  const { sql } = storage;
  return storage.transactionSync(
    (): Result<RevokedAgentToken, NoSuchActor | NoSuchToken | CredentialEnded | NotPermitted> => {
      const now = new Date().toISOString();
      const acting = actingAs(sql, by, "credentials.manage", now);
      if (!acting.ok) return acting;
      if (selectActor(sql, actor) === undefined)
        return { ok: false, error: { error: "not-found" } };
      const revoked = revokeAgentToken(sql, token, actor, now);
      return revoked === undefined
        ? { ok: false, error: { error: "no-token" } }
        : { ok: true, value: toRevokedToken(revoked) };
    },
  );
}
