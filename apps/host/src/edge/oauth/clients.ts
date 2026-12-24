// Apps Bricole names by product: exact Client ID Metadata Document URLs mapped to
// labels, and the host's own CLI client. A document proves only that its URL's host published it,
// and the name inside is whatever that host wrote, so any other client is named by its verified
// domain. Adding a product is a reviewed change here.
const products: ReadonlyMap<string, string> = new Map([
  ["https://claude.ai/oauth/claude-code-client-metadata", "Claude Code"],
  ["https://chatgpt.com/oauth/codex/client.json", "Codex"],
  ["https://zact-oauth.pages.dev/client.json", "ZACT"],
]);

/** What the host's own CLI client is called wherever a person sees it. */
export const cliClientLabel = "Bricole CLI";

/** How Bricole names a client: its product label, or "an app from <domain>". */
export type ClientName =
  | { readonly kind: "product"; readonly label: string }
  | { readonly kind: "domain"; readonly domain: string; readonly selfDeclared: string };

/**
 * `cliClient` is the ID of the host's own CLI client, when the host has created one: the library
 * chose it at random, so only the directory knows it.
 */
export function clientName(
  clientId: string,
  domain: string | undefined,
  selfDeclared: string,
  cliClient: string | undefined,
): ClientName {
  if (cliClient !== undefined && clientId === cliClient)
    return { kind: "product", label: cliClientLabel };
  const label = products.get(clientId);
  if (label !== undefined) return { kind: "product", label };
  // A CIMD client always has a domain and DCR is off; the host's own CLI client has no domain and
  // is named above. Any other client without one is still most honestly named by its ID.
  return { kind: "domain", domain: domain ?? clientId, selfDeclared };
}
