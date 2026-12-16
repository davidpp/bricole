import { namesAppMcp, reservedPathPrefix, revisionMetric } from "@bricole/protocol";

// Which part of the head answers a request on the artifact's origin: its assets
// first, then its server code, then its fallback asset, then 404. The supervisor reads the head,
// asks here, and calls the asset store or the runtime; no operation calls another.

/** What of the head serving needs: its asset paths, its entry and fallback, and whether it has server code. */
export type Servable = {
  readonly assets: ReadonlySet<string>;
  readonly entry?: string | undefined;
  readonly fallback?: string | undefined;
  readonly server: boolean;
};

export type ServeDecision =
  | { readonly kind: "asset"; readonly path: string }
  | { readonly kind: "server" }
  | { readonly kind: "fallback"; readonly path: string }
  | { readonly kind: "not-found" };

/** The bundle path a URL path names: `/` is the entry, and a path ending in `/` its directory's index.html. */
export function assetPath(pathname: string, entry: string | undefined): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (!decoded.startsWith("/")) return undefined;
  const relative = decoded.slice(1);
  if (relative === "") return entry;
  return relative.endsWith("/") ? `${relative}index.html` : relative;
}

/**
 * Decides one request. Assets answer GET and HEAD; any other method, and any path no asset
 * matches, goes to server code when the head has it. Only a GET that reaches neither gets the
 * fallback. Paths under `__bricole/` are the host's and never reach this decision's answers.
 * Server code never answers `/mcp` from here: the supervisor alone calls it, for a tool call it
 * has decided. An asset or the fallback still may, being inert.
 */
export function decideServe(head: Servable, method: string, pathname: string): ServeDecision {
  const path = assetPath(pathname, head.entry);
  if (path?.startsWith(reservedPathPrefix)) return { kind: "not-found" };
  const reads = method === "GET" || method === "HEAD";
  if (reads && path !== undefined && head.assets.has(path)) return { kind: "asset", path };
  if (head.server) return namesAppMcp(pathname) ? { kind: "not-found" } : { kind: "server" };
  if (method === "GET" && head.fallback !== undefined && head.assets.has(head.fallback))
    return { kind: "fallback", path: head.fallback };
  return { kind: "not-found" };
}

/** The revision a head answer came from, as a `Server-Timing` value the browser SDK reads. */
export function revisionTiming(revision: number): string {
  return `${revisionMetric};desc=${revision}`;
}

/**
 * An app's own `Server-Timing` with the host's stamp after it, and any `bricole-revision` the app
 * sent removed: the browser keeps no order among metrics, so the host must be its one source.
 * Commas inside a quoted description do not split a metric, and a last metric whose quote never
 * closes is dropped: appended after it, the stamp would sit inside the app's open description.
 */
export function stampedTiming(fromApp: string | null, revision: number): string {
  const value = fromApp ?? "";
  const metrics: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!;
    if (char === "\\" && quoted) {
      current += char + (value[++i] ?? "");
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (char === "," && !quoted) {
      metrics.push(current);
      current = "";
    } else current += char;
  }
  if (!quoted) metrics.push(current);
  const kept = metrics
    .map((metric) => metric.trim())
    .filter((metric) => metric !== "")
    .filter((metric) => metric.split(";", 1)[0]!.trim().toLowerCase() !== revisionMetric);
  return [...kept, revisionTiming(revision)].join(", ");
}
