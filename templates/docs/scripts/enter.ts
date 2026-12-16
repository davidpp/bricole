// A scripted page's way in, as a browser's: sign in as a fictional actor through the host's local
// /auth/dev (so a host under `bun run dev`, with DEV_SIGNIN on), then hand the entry ticket to the
// artifact's origin. BRICOLE_URL picks the host (default http://localhost:8787). Shared by
// scripts/collab.ts and scripts/presence.ts; it prints no cookie or ticket.
const host = new URL(process.env["BRICOLE_URL"] ?? "http://localhost:8787");

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
const unescape = (text: string) =>
  text.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");

/** A browser's way in: sign in on the host, then hand the entry ticket to the artifact's origin. */
export async function enter(
  artifact: string,
  actor: string,
): Promise<{ base: string; headers: Record<string, string> }> {
  const signIn = await fetch(new URL(`/auth/dev?actor=${actor}&next=/`, host), {
    redirect: "manual",
  });
  const hostCookie = cookiesOf(signIn);
  if (hostCookie === "") throw new Error(`/auth/dev started no session (${signIn.status}).`);
  const entry = await fetch(new URL(`/a/${artifact}/entry`, host), {
    headers: { Cookie: hostCookie, Accept: "text/html" },
  });
  const html = await entry.text();
  const action = html.match(/<form method="post" action="([^"]+)">/)?.[1];
  const ticket = html.match(/name="ticket" value="([^"]+)"/)?.[1];
  if (action === undefined || ticket === undefined)
    throw new Error(`The entry page answered ${entry.status} without a ticket.`);
  const enterUrl = new URL(unescape(action));
  const entered = await fetch(enterUrl, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: host.origin },
    body: new URLSearchParams({ ticket: unescape(ticket), path: "/" }),
  });
  const cookie = cookiesOf(entered);
  if (entered.status !== 303 || cookie === "")
    throw new Error(`The artifact origin's enter answered ${entered.status}.`);
  return { base: `${enterUrl.origin}/`, headers: { Cookie: cookie, Origin: enterUrl.origin } };
}
