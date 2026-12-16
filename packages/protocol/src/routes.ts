import { reservedPathPrefix } from "./constants";
import { ViewPath } from "./comment";

/**
 * The path on the app's origin where its code answers MCP. Only the supervisor calls
 * it, after deciding the tool's own action; a browser request there would carry only the
 * artifact.read the serving path checks.
 */
export const appMcpPath = "/mcp";

/** How many layers of percent-encoding a path may carry before its reading counts as ambiguous. */
const encodingLayers = 3;

/**
 * Whether a request path names the app's MCP endpoint itself, under any spelling an app router
 * might read as `/mcp`: any case, empty and dot segments resolved, percent-decoded through up to
 * `encodingLayers` layers, an encoded slash read both as a separator and as a character. A deeper
 * encoding, or an escape that is not UTF-8 (which decoders disagree on), counts as naming it: the
 * reading is ambiguous, so it fails closed. `/mcp/tools`, `/mcp-help` and `/api/mcp` are other
 * routes and stay the app's. `pathname` is a URL's, so raw dot segments and backslashes are
 * already resolved; the work is linear in its length.
 */
export function namesAppMcp(pathname: string): boolean {
  return reservedRoute(pathname, false);
}

function reservedRoute(pathname: string, forSharing: boolean): boolean {
  const whole = decodePathLayers(pathname);
  const parts = pathname.split("/").map(decodePathLayers);
  if (whole === undefined || parts.includes(undefined)) return true;
  return restricted(whole.split(/[/\\]/), forSharing) || restricted(parts as string[], forSharing);
}

function restricted(segments: readonly string[], forSharing: boolean): boolean {
  const prefix = reservedPathPrefix.slice(0, -1);
  if (forSharing && segments.find(Boolean)?.toLowerCase() === prefix) return true;
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") resolved.pop();
    else resolved.push(segment);
  }
  if (forSharing && resolved[0]?.toLowerCase() === prefix) return true;
  return resolved.length === 1 && `/${resolved[0]!.toLowerCase()}` === appMcpPath;
}

/** `text` decoded until stable; undefined past `encodingLayers`, or at an escape that is not UTF-8. */
function decodePathLayers(text: string): string | undefined {
  for (let layer = 0; layer <= encodingLayers; layer++) {
    let utf8 = true;
    const next = text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        utf8 = false;
        return run;
      }
    });
    if (!utf8) return undefined;
    if (next === text) return text;
    text = next;
  }
  return undefined;
}

/** Public shell links carry a single app-owned pathname and query. Keep the serialized
 * destination root-relative even after the browser normalizes percent-encoded dot segments. */
export function shareablePath(path: string): boolean {
  // URL parsing strips trailing ASCII spaces before it recognizes a reserved endpoint.
  if (!ViewPath.safeParse(path).success || !path.isWellFormed() || path.endsWith(" ")) return false;
  const pathname = path.split("?", 1)[0]!;
  const dotSegment = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;
  return !dotSegment.test(pathname) && !reservedRoute(pathname, true);
}

/** The host chooses the base (shell or entry); app input only becomes a query value. */
export function withViewPath(base: string, path: string): string {
  return path === "/" ? base : base + "?path=" + encodeURIComponent(path);
}
