import {
  appCookiePrefixes,
  contextHeaderPrefix,
  contextHeaders,
  type AppContext,
} from "@bricole/protocol";

// The boundary between host and app code, both ways. The host builds the request app code receives, never
// passing the inbound one through: allowlisted headers, app cookies only, and the identity it
// computed. And it passes an app's Set-Cookie only for app cookie names without Domain, so app
// code can neither overwrite a platform cookie nor set one for its siblings. No answer of app code
// is stored: it was given under a grant checked for this request only, so a freshness the app
// declared would let a browser or a shared cache answer after the grant is gone. Plain data in and
// out, so the rule is testable without a runtime; the supervisor builds the Request from it.

/** A header as name and value; names compare without regard to case. */
export type Header = readonly [name: string, value: string];

/**
 * Forwarded as sent, and nothing else. `Origin` follows only after the host's own check. A header
 * an app needs joins this list by a reviewed change, never by a manifest.
 */
const forwardedHeaders: ReadonlySet<string> = new Set([
  "accept",
  "accept-language",
  "cache-control",
  "content-language",
  "content-type",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
  "if-range",
  "range",
  "user-agent",
  "last-event-id",
  // MCP 2026-07-28 cross-checks these against the body of each request.
  "mcp-protocol-version",
  "mcp-method",
  "mcp-name",
]);

/** Whether a cookie name is the app's own: `__Host-app_`, which no origin can share. */
function isAppCookie(name: string): boolean {
  return appCookiePrefixes.some((prefix) => name.startsWith(prefix));
}

/** The `Cookie` header rebuilt from the app's cookies alone, or undefined when it sent none. */
export function appCookies(cookieHeader: string): string | undefined {
  const kept = cookieHeader
    .split(";")
    .map((pair) => pair.trim())
    .filter((pair) => {
      const separator = pair.indexOf("=");
      return separator > 0 && isAppCookie(pair.slice(0, separator).trim());
    });
  return kept.length === 0 ? undefined : kept.join("; ");
}

const encode = (text: string) => encodeURIComponent(text);

/** The identity headers for `context`: the host's computation, nothing about the caller beyond it. */
function identityHeaders(context: AppContext): Header[] {
  const headers: Header[] = [
    [contextHeaders.artifactId, context.artifact.id],
    [contextHeaders.artifactRevision, String(context.artifact.revision)],
    [contextHeaders.artifactTitle, encode(context.artifact.title)],
  ];
  const { viewer } = context;
  if (viewer === undefined) return headers;
  if (viewer.kind === "anonymous") {
    headers.push(
      [contextHeaders.viewerKind, viewer.kind],
      [contextHeaders.viewerRole, viewer.role],
      [contextHeaders.viewerCan, viewer.actions.join(" ")],
    );
    return headers;
  }
  headers.push(
    [contextHeaders.viewerId, viewer.id],
    [contextHeaders.viewerKind, viewer.kind],
    [contextHeaders.viewerLabel, encode(viewer.label)],
    [contextHeaders.viewerRole, viewer.role],
    [contextHeaders.viewerCan, viewer.actions.join(" ")],
  );
  if (viewer.via !== undefined)
    headers.push(
      [contextHeaders.viaId, viewer.via.id],
      [contextHeaders.viaLabel, encode(viewer.via.label)],
    );
  return headers;
}

/**
 * The headers of the request app code receives: the allowlisted ones as sent, the app's cookies,
 * `Origin` only when the host has checked it, and the identity headers. Every credential the
 * caller sent, `Authorization`, the artifact cookie, `Cf-*`, `X-Forwarded-*` and any `bricole-*`
 * it tried to set, is dropped by not being on the list.
 */
export function forwardHeaders(
  inbound: Iterable<Header>,
  context: AppContext,
  checkedOrigin?: string,
): Header[] {
  const out: Header[] = [];
  for (const [name, value] of inbound) {
    const lower = name.toLowerCase();
    if (lower.startsWith(contextHeaderPrefix)) continue;
    if (forwardedHeaders.has(lower)) out.push([lower, value]);
    else if (lower === "cookie") {
      const kept = appCookies(value);
      if (kept !== undefined) out.push(["cookie", kept]);
    }
  }
  if (checkedOrigin !== undefined) out.push(["origin", checkedOrigin]);
  return [...out, ...identityHeaders(context)];
}

/** Whether a `Set-Cookie` from app code may reach the browser: an app cookie name and no Domain. */
export function keepsSetCookie(setCookie: string): boolean {
  const [pair = "", ...attributes] = setCookie.split(";");
  const separator = pair.indexOf("=");
  if (separator <= 0 || !isAppCookie(pair.slice(0, separator).trim())) return false;
  // An attribute is named by what precedes its `=`, so DomainHint is not Domain.
  return !attributes.some(
    (attribute) => (attribute.split("=", 1)[0] ?? "").trim().toLowerCase() === "domain",
  );
}

/**
 * Headers by which an app could make its answer outlive the grant it was given under: its own
 * freshness, the legacy and HTTP/1.0 forms included, and the CDN-only overrides a shared cache
 * obeys before Cache-Control.
 */
const freshnessHeaders: ReadonlySet<string> = new Set([
  "cache-control",
  "expires",
  "pragma",
  "cdn-cache-control",
  "cloudflare-cdn-cache-control",
  "surrogate-control",
]);

/** What the host says of every answer app code gives, its redirects included. */
export const dynamicCacheControl = "private, no-store";

/**
 * An app response's headers as the host passes them on: every Set-Cookie it may not set and every
 * freshness header dropped, then `Cache-Control: private, no-store`. Validators such as ETag and
 * Last-Modified, Vary, Location and the rest pass as the app sent them.
 */
export function responseHeaders(outbound: Iterable<Header>): Header[] {
  const kept = [...outbound].filter(([name, value]) => {
    const lower = name.toLowerCase();
    if (freshnessHeaders.has(lower)) return false;
    return lower !== "set-cookie" || keepsSetCookie(value);
  });
  return [...kept, ["cache-control", dynamicCacheControl]];
}
