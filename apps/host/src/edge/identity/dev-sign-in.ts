const localHosts = new Set(["localhost", "127.0.0.1"]);

/**
 * Whether /auth/dev may answer: only with DEV_SIGNIN exactly "1", which comes from a
 * local .dev.vars, and only when both the request URL and its Host header name localhost or
 * 127.0.0.1. Anything else, such as 127.0.0.1.nip.io or a forged Host, gets a 404.
 */
export function devSignInAllowed(
  flag: string | undefined,
  url: string,
  host: string | undefined,
): boolean {
  if (flag !== "1" || host === undefined) return false;
  let fromHeader: URL;
  try {
    fromHeader = new URL(`http://${host}`);
  } catch {
    return false;
  }
  return localHosts.has(new URL(url).hostname) && localHosts.has(fromHeader.hostname);
}
