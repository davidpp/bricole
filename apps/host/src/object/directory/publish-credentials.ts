import {
  ConnectionId,
  Scope,
  TokenId,
  type ActorId,
  type ArtifactId,
  type Result,
} from "@bricole/protocol";
import { liveConnectionOf, liveTokenOf, selectLiveSession } from "./credential-read";
import { toActor } from "./decode";
import type { ActorRecord, CredentialDigest, CredentialEnded, CredentialSource } from "./rpc";

// Minted publish credentials: a connected agent's way to publish from disk. The edge
// mints one for a caller who may publish on the artifact now, and asks here on every use whether it
// is unexpired and what minted it still stands: the connection, the pat_ token or the session. The
// artifact object then decides the role and the scopes again, so nothing about the caller is cached
// in the row but what bounds it.

/**
 * Binds digest, actor, artifact, connection, token ID, session digest (exactly one of the three
 * set), scopes and the expiry. Writes nothing for a disabled actor: a mint authenticated just
 * before a disable cannot land after the disable's delete and work again once the actor is enabled.
 */
export const insertPublishCredential = `INSERT INTO publish_credentials
  (digest, actor, artifact, connection, source_token, source_session, scopes, expires_at)
  SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
  WHERE EXISTS (SELECT 1 FROM actors WHERE id = ?2 AND disabled_at IS NULL)
  RETURNING digest`;

/** Binds now: a credential past its expiry can go, as entry tickets do. */
export const deleteExpiredPublishCredentials =
  "DELETE FROM publish_credentials WHERE expires_at <= ?";

/**
 * Binds digest, artifact, then now: `{id, label, host_role, scopes, connection,
 * connection_scopes}` while the credential is unexpired, is for that artifact, its person is
 * enabled, and the one source that minted it still stands as its person's: the connection
 * unrevoked, the token unrevoked, or the session unexpired. A row naming no source, or more than
 * one, is refused.
 */
export const livePublishCredentialQuery = `SELECT a.id, a.label, a.host_role, p.scopes,
    p.connection, c.scopes AS connection_scopes, p.source_token
  FROM publish_credentials p
  JOIN actors a ON a.id = p.actor AND a.disabled_at IS NULL
  LEFT JOIN connections c ON c.id = p.connection AND c.actor = p.actor AND c.revoked_at IS NULL
    AND (c.expires_at IS NULL OR c.expires_at > ?3)
  LEFT JOIN agent_tokens t ON t.id = p.source_token AND t.actor = p.actor AND t.revoked_at IS NULL
    AND (t.expires_at IS NULL OR t.expires_at > ?3)
  LEFT JOIN sessions s ON s.digest = p.source_session AND s.actor = p.actor AND s.expires_at > ?3
  WHERE p.digest = ?1 AND p.artifact = ?2 AND p.expires_at > ?3
    AND CASE
      WHEN p.connection IS NOT NULL
        THEN p.source_token IS NULL AND p.source_session IS NULL AND c.id IS NOT NULL
      WHEN p.source_token IS NOT NULL THEN p.source_session IS NULL AND t.id IS NOT NULL
      ELSE s.digest IS NOT NULL
    END`;

/** What a mint records, beside the digest of the secret the edge drew. */
export type NewPublishCredential = {
  readonly digest: CredentialDigest;
  readonly actor: ActorId;
  readonly artifact: ArtifactId;
  readonly scopes: readonly Scope[];
  /**
   * What authenticated the mint, checked again in the insert's transaction and recorded, so each
   * use checks it again. A connection is also the credential's `via`.
   */
  readonly source: CredentialSource;
};

/** A live credential's person, the scopes its mint carried, and its connection as it stands now. */
export type LivePublishCredential = {
  readonly actor: ActorRecord;
  readonly scopes: readonly Scope[];
  readonly connection?: { readonly id: ConnectionId; readonly scopes: readonly Scope[] };
  /** The token that minted it, by its tok_ ID, for the event log. */
  readonly sourceToken?: TokenId;
};

/** The source columns of a row, and the parent's own expiry when it has one. */
type Provenance = {
  readonly connection: ConnectionId | null;
  readonly token: string | null;
  readonly session: CredentialDigest | null;
  readonly endsAt?: string;
};

/**
 * What the row records of the source while it stands at `now`: the connection's ID, the token's
 * `tok_` ID (its digest stays in agent_tokens), or the session's digest, plus any expiry. Undefined
 * once it has ended, and always for a publish credential, which never mints another.
 */
function provenanceOf(
  sql: SqlStorage,
  actor: ActorId,
  source: CredentialSource,
  now: string,
): Provenance | undefined {
  const none = { connection: null, token: null, session: null } as const;
  switch (source.kind) {
    case "session": {
      const expiresAt = selectLiveSession(sql, source.digest, actor, now)?.["expires_at"];
      return typeof expiresAt === "string"
        ? { ...none, session: source.digest, endsAt: expiresAt }
        : undefined;
    }
    case "token":
    case "connection": {
      const row =
        source.kind === "token"
          ? sql.exec(liveTokenOf, source.digest, actor, now).next()
          : sql.exec(liveConnectionOf, source.id, actor, now).next();
      if (row.done) return undefined;
      const end = row.value["expires_at"];
      if (end !== null && typeof end !== "string") return undefined;
      return {
        ...none,
        ...(end === null ? {} : { endsAt: end }),
        ...(source.kind === "token"
          ? { token: String(row.value["id"]) }
          : { connection: source.id }),
      };
    }
    case "publish-credential":
      return undefined;
  }
}

function scopesOf(value: SqlStorageValue | undefined): Scope[] {
  if (typeof value !== "string") throw new Error("a publish credential has unreadable scopes");
  return value === "" ? [] : value.split(" ").map((scope) => Scope.parse(scope));
}

/**
 * Records a minted credential's digest and its source, and answers when it expires: `lifetimeMs`
 * from now, lifetimes.publishCredentialSeconds, or when the minting credential does if that is sooner.
 * The expiry is stamped on the row, so a lifetime lowered later leaves it as it is. A session ended, a token or connection
 * revoked, or the actor disabled since the edge authenticated the mint is `credential-ended`, and
 * nothing is recorded: otherwise a disable and an enable both landing in between would leave a
 * working credential minted by one that the disable ended.
 */
export function issuePublishCredential(
  storage: DurableObjectStorage,
  credential: NewPublishCredential,
  lifetimeMs: number,
): Result<string, CredentialEnded> {
  const { sql } = storage;
  return storage.transactionSync((): Result<string, CredentialEnded> => {
    const now = new Date();
    const ended = { ok: false, error: { error: "credential-ended" } } as const;
    const source = provenanceOf(sql, credential.actor, credential.source, now.toISOString());
    if (source === undefined) return ended;
    // Each mint prunes, so the table stays bounded without an alarm.
    sql.exec(deleteExpiredPublishCredentials, now.toISOString());
    const lifetime = new Date(now.getTime() + lifetimeMs).toISOString();
    // ISO 8601 UTC strings sort as the times do.
    const expiresAt =
      source.endsAt !== undefined && source.endsAt < lifetime ? source.endsAt : lifetime;
    const inserted = sql
      .exec(
        insertPublishCredential,
        credential.digest,
        credential.actor,
        credential.artifact,
        source.connection,
        source.token,
        source.session,
        credential.scopes.join(" "),
        expiresAt,
      )
      .toArray();
    return inserted.length === 1 ? { ok: true, value: expiresAt } : ended;
  });
}

/**
 * The credential while it works on `artifact`; undefined for any other artifact, once it expired,
 * or once what minted it ended.
 */
export function livePublishCredential(
  storage: DurableObjectStorage,
  digest: CredentialDigest,
  artifact: ArtifactId,
): LivePublishCredential | undefined {
  const row = storage.sql
    .exec(livePublishCredentialQuery, digest, artifact, new Date().toISOString())
    .next();
  if (row.done) return undefined;
  const actor = toActor(row.value);
  if (actor === undefined) return undefined;
  const connection = row.value["connection"];
  const sourceToken = row.value["source_token"];
  return {
    actor,
    scopes: scopesOf(row.value["scopes"]),
    ...(sourceToken === null ? {} : { sourceToken: TokenId.parse(sourceToken) }),
    ...(connection === null
      ? {}
      : {
          connection: {
            id: ConnectionId.parse(connection),
            scopes: scopesOf(row.value["connection_scopes"]),
          },
        }),
  };
}
