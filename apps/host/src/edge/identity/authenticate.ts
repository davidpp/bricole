import {
  ArtifactId,
  delegatedToken,
  type ConnectionId,
  type FactCredential,
  type OperationName,
} from "@bricole/protocol";
import type { Context } from "hono";
import type { ActorCredential } from "../../domain/actions";
import {
  publishCredentialOf,
  publishCredentialOperations,
  type Presented,
} from "../../domain/gate";
import type { ActorRecord, CredentialSource } from "../../object/directory/rpc";
import type { ActorCaller } from "../../object/rpc";
import { apiResource, knownScopes } from "../oauth/resources";
import { authorizationServer, tokenProps } from "../oauth/server";
import { bearerAgentToken, bearerCredential, bearerPublishCredential } from "./agent-token";
import { organizationHost } from "./organization-policy";
import { credentialDigest } from "./secret";
import { sessionSecret } from "./session";
import { directory } from "./store";

/**
 * Who the directory says a live credential belongs to, and what kind it was. `presented` decides
 * which routes take it and whether a mutation needs CSRF protection: cookie
 * mutations do, bearer ones do not. `via` is a delegated caller's connection.
 */
export type Authenticated = {
  readonly actor: ActorRecord;
  readonly presented: Extract<
    Presented,
    "session" | "service-token" | "oauth" | "publish-credential"
  >;
  readonly credential: ActorCredential;
  readonly via?: ConnectionId;
  readonly tokenEnd?: string;
  /** What authenticated the request, for a write that checks it again in its own transaction. */
  readonly source: CredentialSource;
};

// Each authenticated caller's credential by its non-secret ID, as the artifact's event log records
// it. Kept here rather than on Authenticated, so that a handler never holds a tok_ or
// con_ ID: only callerOf reads it, into the caller the object decides for.
const attestations = new WeakMap<Authenticated, FactCredential>();

function attested(auth: Authenticated, credential: FactCredential): Authenticated {
  attestations.set(auth, credential);
  return auth;
}

/** The caller an artifact object decides for, from the credential the edge resolved. */
export function callerOf(auth: Authenticated): ActorCaller {
  const credential = attestations.get(auth);
  if (credential === undefined) throw new Error("an authenticated caller without its attestation");
  return {
    actor: auth.actor.id,
    credential: auth.credential,
    attested: credential,
    ...(auth.via === undefined ? {} : { via: auth.via }),
  };
}

/** The live actor of a `pat_` bearer token, asked of the directory every time; nothing is cached. */
export async function authenticateBearer(
  c: Context<{ Bindings: Env }>,
): Promise<Authenticated | undefined> {
  const token = bearerAgentToken(c.req.header("Authorization") ?? "");
  if (token === undefined) return undefined;
  const digest = await credentialDigest(token);
  const found = await directory(c.env).actorForToken(digest);
  if (found === undefined) return undefined;
  // The tok_ ID goes to the event log only, never out with the actor.
  const { token: tokenId, tokenEnd, ...actor } = found;
  return attested(
    {
      actor,
      presented: "service-token",
      ...(tokenEnd && { tokenEnd }),
      credential: { kind: "service-token" },
      source: { kind: "token", digest },
    },
    { kind: "token", id: tokenId },
  );
}

/**
 * The caller at an MCP resource: a live `pat_` token, or an OAuth access token for `resource` as
 * `authenticateDelegated` checks it. Never a browser session.
 */
export async function authenticateMcp(
  c: Context<{ Bindings: Env }>,
  resource: string,
  artifactResource?: string,
): Promise<Authenticated | undefined> {
  if (bearerAgentToken(c.req.header("Authorization") ?? "") !== undefined)
    return authenticateBearer(c);
  return authenticateDelegated(c, resource, artifactResource);
}

/**
 * The caller of an OAuth access token in `Authorization: Bearer …`, whose audience is exactly
 * `resource`, whose connection the directory still holds for that resource, and whose person
 * still exists; anything else is undefined, and the cookie is never read. For an artifact's route,
 * `artifactResource` is that route's own resource: a token is valid there only if a consent bound
 * it to exactly that resource, which needed the artifact to exist and be shared with its person, so
 * nothing is looked up first.
 */
export async function authenticateDelegated(
  c: Context<{ Bindings: Env }>,
  resource: string,
  artifactResource?: string,
): Promise<Authenticated | undefined> {
  // A refreshable grant would outlive the organization's own admission, so none is honoured.
  if (organizationHost(c.env)) return undefined;
  // No credential at all is the anonymous challenge: answered without asking anything of storage.
  const token = bearerCredential(c.req.header("Authorization") ?? "");
  if (token === undefined || !delegatedToken.test(token)) return undefined;
  const origin = new URL(c.req.url).origin;
  const validated = await (
    await authorizationServer(origin, c.env, artifactResource)
  ).validateToken(resource, token, c.env);
  if (validated === null || validated.audience !== resource) return undefined;
  const props = tokenProps(validated.props);
  if (!props.ok || validated.userId !== props.value.actor) return undefined;
  const live = await directory(c.env).liveConnection(
    props.value.connection,
    props.value.actor,
    resource,
  );
  if (live === undefined) return undefined;
  return attested(
    {
      actor: live.actor,
      presented: "oauth",
      credential: {
        kind: "delegated",
        tokenScopes: knownScopes(validated.scope),
        connectionScopes: live.scopes,
      },
      via: props.value.connection,
      source: { kind: "connection", id: props.value.connection },
    },
    { kind: "connection", id: props.value.connection },
  );
}

/**
 * Resolves the request's agent token or session cookie to an actor, asking the directory every
 * time so a decision is never cached. A request with an Authorization header is judged by that
 * header alone: a bad token never falls back to a cookie.
 */
export async function authenticate(
  c: Context<{ Bindings: Env }>,
): Promise<Authenticated | undefined> {
  if (c.req.header("Authorization") !== undefined) return authenticateBearer(c);
  const secret = sessionSecret(c);
  if (secret === undefined) return undefined;
  const digest = await credentialDigest(secret);
  const actor = await directory(c.env).actorForSession(digest);
  return (
    actor &&
    attested(
      {
        actor,
        presented: "session",
        credential: { kind: "session" },
        source: { kind: "session", digest },
      },
      { kind: "session" },
    )
  );
}

/**
 * The caller of an `/api` operation. A minted publish credential is accepted only for
 * uploadBlob, uploadBlobPart and publish on the artifact it was minted for, while it is unexpired and the connection,
 * token or session that minted it still stands: anything else is no credential, decided before the artifact is looked up, and a
 * wrong operation without asking the directory. No Authorization header, or a `pat_` token, is
 * `authenticate`'s. Any other Authorization header can only be an OAuth access token for /api: one
 * that is not is no credential, never a reason to read the cookie.
 */
export async function authenticateOperation(
  c: Context<{ Bindings: Env }>,
  operation: OperationName,
  path: Readonly<Record<string, unknown>>,
): Promise<Authenticated | undefined> {
  const header = c.req.header("Authorization");
  const minted = bearerPublishCredential(header ?? "");
  if (minted === undefined) {
    if (header === undefined || bearerAgentToken(header) !== undefined) return authenticate(c);
    return authenticateDelegated(c, apiResource(new URL(c.req.url).origin));
  }
  if (!publishCredentialOperations.has(operation)) return undefined;
  const artifact = ArtifactId.safeParse(path["artifact"]);
  if (!artifact.success) return undefined;
  const live = await directory(c.env).livePublishCredential(
    await credentialDigest(minted),
    artifact.data,
  );
  if (live === undefined) return undefined;
  return attested(
    {
      actor: live.actor,
      presented: "publish-credential",
      credential: publishCredentialOf(live.scopes, live.connection?.scopes),
      source: { kind: "publish-credential" },
      ...(live.connection === undefined ? {} : { via: live.connection.id }),
    },
    {
      kind: "publish-credential",
      source:
        live.connection !== undefined
          ? { kind: "connection", id: live.connection.id }
          : live.sourceToken !== undefined
            ? { kind: "token", id: live.sourceToken }
            : { kind: "session" },
    },
  );
}
