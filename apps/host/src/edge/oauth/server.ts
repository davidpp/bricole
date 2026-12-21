import type { OAuthAuthorizationServer } from "@cloudflare/workers-oauth-provider";
import { ActorId, ConnectionId, Scope, type Result } from "@bricole/protocol";
import { minute, second } from "@bricole/protocol/constants";
import { limitsOf } from "../../domain/limits";
import { directory } from "../identity/store";
import { apiResource, authoringResource } from "./resources";

// Bricole as its own OAuth authorization server, built on
// @cloudflare/workers-oauth-provider's role API. The library fixes its resource registry when it
// is constructed, so a server is built per request: its issuer is the request's origin, and its
// resources are the authoring server and the HTTP API plus, at most, the one artifact resource that
// request names, after the directory has confirmed the artifact exists. Construction does no I/O.
//
// The library is imported on first use: it imports cloudflare:workers, which only the Workers
// runtime provides, and this keeps every module that reaches it loadable by bun test. Wrangler's
// bundle inlines it all the same.

/** The library, loaded once. */
export function oauthLibrary() {
  return import("@cloudflare/workers-oauth-provider");
}

/** The authorization endpoint, which this host serves itself: it is the consent page. */
export const authorizePath = "/oauth/authorize";
export const tokenPath = "/oauth/token";

/** What a grant and its tokens carry: who, and through which connection. Never a grant or a role. */
export type TokenProps = { readonly actor: ActorId; readonly connection: ConnectionId };

/** Props read back from the library's storage, checked before anything trusts them. */
export function tokenProps(props: unknown): Result<TokenProps, "malformed"> {
  const record =
    typeof props === "object" && props !== null ? (props as Record<string, unknown>) : {};
  const actor = ActorId.safeParse(record["actor"]);
  const connection = ConnectionId.safeParse(record["connection"]);
  return actor.success && connection.success
    ? { ok: true, value: { actor: actor.data, connection: connection.data } }
    : { ok: false, error: "malformed" };
}

/**
 * Cap both kinds of exchange at the approval's original end. Below KV's minimum
 * lifetime we cannot issue even a final token without overstating its validity.
 */
export function remainingGrant(
  expiresAt: string,
  now: number,
  accessSeconds: number,
  idleSeconds: number,
) {
  const remaining = Math.floor((Date.parse(expiresAt) - now) / second);
  if (!Number.isFinite(remaining) || remaining < minute / second) return undefined;
  const refresh = Math.min(idleSeconds, remaining);
  return {
    accessTokenTTL: Math.min(accessSeconds, remaining),
    refreshTokenTTL: refresh,
    refreshTokenIdleTTL: refresh,
  };
}

/** The authorization server for `origin`, issuing for its /mcp, its /api and, when given, one artifact resource. */
export async function authorizationServer(
  origin: string,
  env: Env,
  artifactResource?: string,
): Promise<OAuthAuthorizationServer<Env>> {
  const { OAuthAuthorizationServer, OAuthError } = await oauthLibrary();
  const { oauthAccessSeconds, oauthRefreshIdleSeconds } = limitsOf(env).lifetimes;
  return new OAuthAuthorizationServer<Env>({
    issuer: origin,
    resources: [
      authoringResource(origin),
      apiResource(origin),
      ...(artifactResource === undefined ? [] : [artifactResource]),
    ],
    // With more than one resource the library has no default of its own: a request that names none
    // still gets /mcp, as it did when /mcp was the only resource, and a grant from before resources
    // were bound is read as an /mcp grant.
    defaultResource: authoringResource(origin),
    legacyGrantResource: authoringResource(origin),
    authorizeEndpoint: authorizePath,
    tokenEndpoint: tokenPath,
    scopesSupported: [...Scope.options],
    // No DCR endpoint: a client registers by Client ID Metadata Document, except the host's own CLI
    // client, which the host creates itself (index.ts, GET /oauth/cli).
    clientIdMetadataDocumentEnabled: true,
    // Access tokens of lifetimes.oauthAccessSeconds and rotating refresh tokens. A new grant lasts
    // oauthRefreshIdleSeconds and each refresh moves its end that far past the refresh, so a
    // connection stays while used unless it has an absolute end. The library stamps each end when it
    // issues, so a lifetime lowered later reaches a grant only at its next refresh. The person's
    // list of connections uses the same span (object/directory/connections.ts).
    accessTokenTTL: oauthAccessSeconds,
    refreshTokenTTL: oauthRefreshIdleSeconds,
    refreshTokenIdleTTL: oauthRefreshIdleSeconds,
    // The directory is the authority: every code exchange and refresh asks it
    // whether the connection and its person still stand. invalid_grant also revokes the grant.
    tokenExchangeCallback: async ({ props, resource, env: requestEnv }) => {
      const parsed = tokenProps(props);
      const live =
        parsed.ok &&
        (await directory(requestEnv).liveConnection(
          parsed.value.connection,
          parsed.value.actor,
          resource,
        ));
      if (live) {
        if (live.expiresAt === null && !requestEnv.MANAGED_GOOGLE_HOST) return;
        if (live.expiresAt) {
          const ttl = remainingGrant(
            live.expiresAt,
            Date.now(),
            oauthAccessSeconds,
            oauthRefreshIdleSeconds,
          );
          if (ttl) return ttl;
        }
      }
      throw new OAuthError("invalid_grant", {
        description: "This connection has ended. Sign in again.",
      });
    },
  });
}
