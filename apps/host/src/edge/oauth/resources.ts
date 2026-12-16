import { apiResource, ArtifactId, Scope } from "@bricole/protocol";

export { apiResource } from "@bricole/protocol";

// The protected resources Bricole's authorization server issues tokens for: the authoring server at
// <origin>/mcp, the host's HTTP API at <origin>/api, and each artifact's own server at
// <origin>/a/{id}/mcp. A token's audience is exactly one of them.

/** Which resource a URL names: the authoring server, the HTTP API, or one artifact's server. */
export type Resource =
  | { readonly kind: "authoring"; readonly url: string }
  | { readonly kind: "api"; readonly url: string }
  | { readonly kind: "artifact"; readonly url: string; readonly artifact: ArtifactId };

export function authoringResource(origin: string): string {
  return `${origin}/mcp`;
}

export function artifactResource(origin: string, artifact: ArtifactId): string {
  return `${origin}/a/${artifact}/mcp`;
}

/** Where an MCP client finds a resource's metadata: RFC 9728's path form. */
export function resourceMetadataUrl(origin: string, resource: string): string {
  return `${origin}/.well-known/oauth-protected-resource${resource.slice(origin.length)}`;
}

/**
 * The resource `value` names on `origin`, spelled exactly as the resources above spell it, or
 * undefined. A well-formed artifact ID is not yet an artifact that exists: callers ask the
 * directory before they trust it.
 */
export function resourceOf(origin: string, value: string | undefined): Resource | undefined {
  if (value === undefined) return undefined;
  if (value === authoringResource(origin)) return { kind: "authoring", url: value };
  if (value === apiResource(origin)) return { kind: "api", url: value };
  const prefix = `${origin}/a/`;
  if (!value.startsWith(prefix) || !value.endsWith("/mcp")) return undefined;
  const id = ArtifactId.safeParse(value.slice(prefix.length, -"/mcp".length));
  return id.success && value === artifactResource(origin, id.data)
    ? { kind: "artifact", url: value, artifact: id.data }
    : undefined;
}

/** The token's scopes that Bricole knows; anything else a client asked for grants nothing. */
export function knownScopes(scopes: readonly string[]): Scope[] {
  return scopes.flatMap((scope) => {
    const parsed = Scope.safeParse(scope);
    return parsed.success ? [parsed.data] : [];
  });
}
