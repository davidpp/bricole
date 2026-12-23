// A person's sign-in made for the host's HTTP API, checked on a real local host: `bun run proof
// --complete` calls `signInChecked` with the host it started. The OAuth library cannot load under
// `bun test`, so this is where its authorize, consent, code and token path is held. A script plays
// the browser with an /auth/dev session: it asks the authorization endpoint, reads the consent
// form, posts it, and takes the code from the redirect to the loopback address, which nothing
// listens on. Every person is fictional. No token, code, cookie or answer body is ever put in an
// error or a log line.
import { CliClient, cliClientPath, fromArtifactHeader } from "@bricole/protocol";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * A fetch to the run's own host. `wrangler dev --local-protocol https` serves a self-signed
 * certificate, which only this local run is told to accept: `__Host-` cookies need HTTPS.
 */
function local(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, tls: { rejectUnauthorized: false } });
}

/** The host's authorization endpoint, the consent page. */
const authorizePath = "/oauth/authorize";

/** The `name=value` pairs a response sets, for a Cookie header to the same origin. */
function cookiesOf(response: Response): string[] {
  return response.headers.getSetCookie().map((line) => line.split(";")[0] ?? "");
}

/** A browser session for `actor`, an existing actor's ID, through /auth/dev: its Cookie header. */
export async function devSession(origin: string, actor: string): Promise<string> {
  const started = await local(`${origin}/auth/dev?actor=${encodeURIComponent(actor)}&next=/`, {
    redirect: "manual",
  });
  const cookie = cookiesOf(started).join("; ");
  if (cookie === "") throw new Error(`/auth/dev started no session (${started.status}).`);
  return cookie;
}

const unescapeAttribute = (text: string) =>
  text
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

function hiddenField(page: string, name: string): string {
  const value = new RegExp(`<input type="hidden" name="${name}" value="([^"]*)">`).exec(page)?.[1];
  if (value === undefined) throw new Error(`The consent page has no ${name} field.`);
  return unescapeAttribute(value);
}

/**
 * Plays the browser for one authorization request: signs `actor` in through /auth/dev (or uses
 * `cookie`, a session already started), asks `authorizeUrl`, reads the consent form and posts
 * `decision` with this host's Origin, the session and the consent page's transaction cookie.
 * Answers the redirect's `Location`, which carries the code or the refusal to the client's
 * loopback address, and the consent page's HTML. `origin` must be a host on this computer, and
 * `authorizeUrl` its authorization endpoint: the session is sent nowhere else, and certificates
 * are not checked.
 */
export async function approveInBrowser(
  origin: string,
  actor: string,
  authorizeUrl: string,
  options: { readonly decision?: "allow" | "deny"; readonly cookie?: string } = {},
): Promise<{ readonly location: string; readonly consent: string }> {
  const host = new URL(origin);
  const asked = new URL(authorizeUrl);
  if (
    host.protocol !== "https:" ||
    (host.hostname !== "localhost" && host.hostname !== "127.0.0.1") ||
    host.origin !== origin ||
    asked.origin !== origin ||
    asked.pathname !== authorizePath
  )
    throw new Error(
      `approveInBrowser plays the browser only for ${authorizePath} on a host on this computer.`,
    );
  const session = options.cookie ?? (await devSession(origin, actor));
  const shown = await local(authorizeUrl, {
    headers: { Cookie: session, Accept: "text/html" },
    redirect: "manual",
  });
  const consent = await shown.text();
  if (shown.status !== 200) throw new Error(`The consent page answered ${shown.status}.`);
  const form = new URLSearchParams({
    handle: hiddenField(consent, "handle"),
    actor: hiddenField(consent, "actor"),
    csrf: hiddenField(consent, "csrf"),
    decision: options.decision ?? "allow",
  });
  const answered = await local(`${origin}${authorizePath}`, {
    method: "POST",
    headers: {
      Cookie: [session, ...cookiesOf(shown)].join("; "),
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
    redirect: "manual",
  });
  const location = answered.headers.get("Location");
  if (answered.status !== 302 || location === null)
    throw new Error(`The consent answer was ${answered.status}, not a redirect to the client.`);
  return { location, consent };
}

/** The loopback redirect a CLI on this computer would listen on. Nothing listens in this run. */
const redirectUri = "http://127.0.0.1:49152/callback";
const scopes = "bricole:read bricole:write bricole:share";

type Tokens = { readonly access: string; readonly refresh: string };

const randomText = (count: number) =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(count))).toString("base64url");

/** One sign-in's client side: PKCE, state, and the request it sends to the authorization endpoint. */
async function authorization(origin: string, clientId: string, resource: string | undefined) {
  const verifier = randomText(32);
  const state = randomText(16);
  const challenge = Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  ).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(resource === undefined ? {} : { resource }),
  });
  return { url: `${origin}${authorizePath}?${query}`, verifier, state };
}

/** The code in a redirect to the loopback address, once its `state` is this request's. */
function codeOf(location: string, state: string): string {
  const back = new URL(location);
  if (`${back.origin}${back.pathname}` !== redirectUri)
    throw new Error("The consent redirected somewhere other than the client's loopback address.");
  if (back.searchParams.get("state") !== state)
    throw new Error("The redirect carried another request's state.");
  const code = back.searchParams.get("code");
  if (code === null)
    throw new Error(`The redirect carried no code (${back.searchParams.get("error")}).`);
  return code;
}

function token(origin: string, fields: Record<string, string>): Promise<Response> {
  return local(`${origin}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
}

/** A signed-in person's approved code: `authorize` names `resource`, or none when undefined. */
async function approvedCode(
  origin: string,
  actor: string,
  clientId: string,
  resource: string | undefined,
): Promise<{ readonly code: string; readonly verifier: string; readonly consent: string }> {
  const asked = await authorization(origin, clientId, resource);
  const { location, consent } = await approveInBrowser(origin, actor, asked.url);
  return { code: codeOf(location, asked.state), verifier: asked.verifier, consent };
}

function exchange(
  origin: string,
  clientId: string,
  code: { readonly code: string; readonly verifier: string },
  resource: string,
): Promise<Response> {
  return token(origin, {
    grant_type: "authorization_code",
    client_id: clientId,
    code: code.code,
    code_verifier: code.verifier,
    redirect_uri: redirectUri,
    resource,
  });
}

function refreshed(
  origin: string,
  clientId: string,
  refreshToken: string,
  resource: string,
): Promise<Response> {
  return token(origin, {
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: refreshToken,
    resource,
  });
}

/** The tokens a successful token answer holds. */
async function tokensOf(response: Response, what: string): Promise<Tokens> {
  const body = (await response.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  const access = body?.["access_token"];
  const refresh = body?.["refresh_token"];
  if (response.status !== 200 || typeof access !== "string" || typeof refresh !== "string")
    throw new Error(`${what} answered ${response.status} without tokens.`);
  return { access, refresh };
}

/** A complete sign-in of `actor` for `resource`: consent, then the code's exchange. */
async function signIn(
  origin: string,
  actor: string,
  clientId: string,
  resource: string,
): Promise<Tokens> {
  const code = await approvedCode(origin, actor, clientId, resource);
  return tokensOf(await exchange(origin, clientId, code, resource), `A code for ${resource}`);
}

/**
 * Throws unless a token request was refused with exactly `status` and the OAuth `error` code.
 * A mismatch names only the status: the answer's own text never reaches the log.
 */
async function expectRefusal(
  response: Response,
  status: number,
  error: string,
  what: string,
): Promise<string> {
  const body = (await response.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  if (response.status !== status || body?.["error"] !== error)
    throw new Error(`${what} answered ${response.status}, not ${status} ${error}.`);
  return `${status} ${error}`;
}

/** Where the host's Wrangler configuration is, for its local OAuth store. */
const hostDir = join(import.meta.dir, "..", "apps", "host");

/**
 * Runs `wrangler kv key <args>` on the local OAuth store a host keeps in `state`, and answers its
 * output. A failure names the command only: the output may hold stored records.
 */
async function oauthKv(state: string, args: readonly string[]): Promise<string> {
  const child = Bun.spawn(
    [
      "bunx",
      "wrangler",
      "kv",
      "key",
      ...args,
      "--binding",
      "OAUTH_KV",
      "--local",
      "--persist-to",
      state,
    ],
    { cwd: hostDir, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (code !== 0) throw new Error(`wrangler kv key ${args[0]} on the local OAuth store failed.`);
  return stdout;
}

/** The names of the local OAuth store's keys that start with `prefix`. */
async function kvKeys(state: string, prefix: string): Promise<string[]> {
  const listed: unknown = JSON.parse(await oauthKv(state, ["list", "--prefix", prefix]));
  if (!Array.isArray(listed)) throw new Error("wrangler kv key list did not answer a list.");
  return listed.map((entry) => String((entry as { name?: unknown }).name));
}

function owned(origin: string, headers: Record<string, string>): Promise<Response> {
  return local(`${origin}/api/artifacts?relation=owned`, { headers });
}

/** Whether an MCP endpoint takes `bearer`: an initialize it answers 200, or the status it refused with. */
async function mcpStatus(endpoint: string, bearer: string): Promise<number> {
  const response = await local(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "bricole-proof", version: "1" },
      },
    }),
  });
  await response.body?.cancel();
  return response.status;
}

function expectStatus(status: number, expected: number, what: string): void {
  if (status !== expected) throw new Error(`${what} answered ${status}, not ${expected}.`);
}

const log = (line: string) => console.log(`proof: sign-in: ${line}`);
const bearer = (value: string) => ({ Authorization: `Bearer ${value}` });

/** A fictional person created through /admin with the operator token: their actor ID. */
async function person(
  origin: string,
  operatorToken: string,
  label: string,
  hostRole: "creator" | "admin",
): Promise<string> {
  const response = await local(`${origin}/admin/actors`, {
    method: "POST",
    headers: { Authorization: `Bearer ${operatorToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ label, hostRole }),
  });
  const body = (await response.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  const actor = (body?.["actor"] as Record<string, unknown> | undefined)?.["id"];
  if (!response.ok || typeof actor !== "string")
    throw new Error(`/admin/actors answered ${response.status}.`);
  return actor;
}

/** A `pat_` token the operator issues `actor`, for what a sign-in may not do. */
async function agentToken(origin: string, operatorToken: string, actor: string): Promise<string> {
  const response = await local(`${origin}/admin/actors/${actor}/tokens`, {
    method: "POST",
    headers: { Authorization: `Bearer ${operatorToken}`, "Content-Type": "application/json" },
    body: "{}",
  });
  const body = (await response.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  if (!response.ok || typeof body?.["token"] !== "string")
    throw new Error(`/admin/actors/{id}/tokens answered ${response.status}.`);
  return body["token"];
}

/** Creates a one-page artifact with the access token `access`, its manifest extended by `extra`: its ID. */
async function createPage(
  api: string,
  access: string,
  title: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const page = onePage(title);
  const created = await local(`${api}/artifacts`, {
    method: "POST",
    headers: { ...bearer(access), "Content-Type": "application/json" },
    body: JSON.stringify({
      title,
      manifest: { ...page.manifest, ...extra },
      content: { [page.digest]: { utf8: new TextDecoder().decode(page.bytes) } },
    }),
  });
  expectStatus(created.status, 201, `create_artifact of ${title}`);
  return ((await created.json()) as { id: string }).id;
}

/** Waits until the owned listing of `access` holds `id`: the listing index follows a create shortly. */
async function ownedOnceListed(origin: string, access: string, id: string): Promise<void> {
  for (let tries = 0; tries < 100; tries++) {
    const response = await owned(origin, bearer(access));
    expectStatus(response.status, 200, "list_artifacts");
    const body = (await response.json()) as { artifacts?: { id?: unknown }[] };
    if (body.artifacts?.some((row) => row.id === id) === true) return;
    await Bun.sleep(100);
  }
  throw new Error("list_artifacts with an /api token never listed the artifact it created.");
}

function onePage(title: string) {
  const html = `<!doctype html><title>${title}</title><p>${title}</p>`;
  const bytes = new TextEncoder().encode(html);
  const digest = `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;
  return {
    bytes,
    digest,
    manifest: {
      entry: "index.html",
      files: [{ path: "index.html", digest, size: bytes.length, type: "text/html; charset=utf-8" }],
    },
  };
}

/**
 * The host slice of `bricole login`, on the host at `origin`: GET /oauth/cli and the consent that
 * names its client; tokens for /api and /mcp that each work only at their own resource; a bad
 * bearer never falling back to the cookie, and a malformed one refused before storage; scopes and
 * the host gate at /api; a grant from before resources were bound; and a disconnect. `state` is
 * the host's `--persist-to` folder, whose OAuth store the checks read and, for that old grant,
 * write. Throws at the first check that fails; logs one line for each that held.
 */
export async function signInChecked(
  origin: string,
  operatorToken: string,
  state: string,
): Promise<void> {
  const api = `${origin}/api`;
  const mcp = `${origin}/mcp`;

  // The host's CLI client: first asked by several at once, then again, always the same one.
  const clients = await Promise.all(
    Array.from({ length: 4 }, async () => {
      const response = await local(`${origin}${cliClientPath}`);
      if (!response.ok) throw new Error(`GET ${cliClientPath} answered ${response.status}.`);
      return CliClient.parse(await response.json()).client_id;
    }),
  );
  const again = CliClient.parse(await (await local(`${origin}${cliClientPath}`)).json()).client_id;
  const clientId = clients[0];
  if (clientId === undefined || clients.some((id) => id !== clientId) || again !== clientId)
    throw new Error(`GET ${cliClientPath} answered more than one client.`);
  const stored = await kvKeys(state, "client:");
  if (stored.length !== 1 || stored[0] !== `client:${clientId}`)
    throw new Error(`The OAuth store holds ${stored.length} clients, not the one answered.`);
  log(
    `GET ${cliClientPath} answered one client to four requests at once and to a fifth after, and the OAuth store holds that one client only.`,
  );

  const admin = await person(origin, operatorToken, "Proof Sign-In Admin", "admin");
  const creator = await person(origin, operatorToken, "Proof Sign-In Creator", "creator");

  // An /api sign-in: consent names the CLI; the token lists, creates, uploads and publishes.
  const apiCode = await approvedCode(origin, admin, clientId, api);
  // By product, not as "an app from <ID>" that calls itself Bricole CLI, which any client could.
  if (!apiCode.consent.includes(">Allow Bricole CLI to act as you?</h1>"))
    throw new Error("The consent page for the host's CLI client does not name Bricole CLI.");
  const apiTokens = await tokensOf(
    await exchange(origin, clientId, apiCode, api),
    "A code for /api",
  );
  log("consent named Bricole CLI, and the code was exchanged for an /api token.");
  expectStatus((await owned(origin, bearer(apiTokens.access))).status, 200, "list_artifacts");
  const artifact = await createPage(api, apiTokens.access, "Proof Sign-In Page");
  await ownedOnceListed(origin, apiTokens.access, artifact);
  const next = onePage("Proof Sign-In Page, again");
  const uploaded = await local(`${api}/artifacts/${artifact}/blobs/${next.digest}`, {
    method: "PUT",
    headers: { ...bearer(apiTokens.access), "Content-Type": "application/octet-stream" },
    body: next.bytes,
  });
  if (!uploaded.ok) throw new Error(`upload_file with an /api token answered ${uploaded.status}.`);
  const published = await local(`${api}/artifacts/${artifact}`, {
    method: "PUT",
    headers: {
      ...bearer(apiTokens.access),
      "Content-Type": "application/json",
      "If-Match": '"r1"',
    },
    body: JSON.stringify({ manifest: next.manifest }),
  });
  expectStatus(published.status, 200, "publish with an /api token");
  const head = await local(`${api}/artifacts/${artifact}`, { headers: bearer(apiTokens.access) });
  expectStatus(head.status, 200, "read with an /api token");
  if (((await head.json()) as { revision?: unknown }).revision !== 2)
    throw new Error("The artifact published with an /api token does not read back as revision 2.");
  log(
    "an /api token listed owned artifacts, created one and found it listed, uploaded a file, published, and read back revision 2.",
  );

  // Each token works at its own resource only.
  const mcpTokens = await signIn(origin, admin, clientId, mcp);
  expectStatus(await mcpStatus(mcp, mcpTokens.access), 200, "/mcp with an /mcp token");
  expectStatus(
    (await owned(origin, bearer(mcpTokens.access))).status,
    401,
    "/api with an /mcp token",
  );
  expectStatus(await mcpStatus(mcp, apiTokens.access), 401, "/mcp with an /api token");
  expectStatus(
    await mcpStatus(`${origin}/a/${artifact}/mcp`, apiTokens.access),
    401,
    "/a/{id}/mcp with an /api token on the person's own artifact",
  );
  log("an /mcp token was refused at /api; an /api token at /mcp and at /a/{id}/mcp (401).");

  const cookie = await devSession(origin, admin);
  const second = await devSession(origin, admin);
  const leave = () =>
    local(origin + "/auth/sign-out", {
      method: "POST",
      headers: { Cookie: second, Origin: origin },
      redirect: "manual",
    });
  const endedSession = await leave();
  expectStatus(endedSession.status, 303, "sign out");
  if (
    endedSession.headers.get("Location") !== "/auth/signed-out" ||
    !endedSession.headers
      .getSetCookie()
      .some((line) => line.startsWith("__Host-bricole_session=;") && line.includes("Max-Age=0"))
  )
    throw new Error(
      "Sign-out did not expire the session cookie and return to the signed-out page.",
    );
  expectStatus((await owned(origin, { Cookie: second })).status, 401, "ended session");
  expectStatus((await leave()).status, 303, "repeated sign-out");
  expectStatus((await owned(origin, bearer(apiTokens.access))).status, 200, "agent after sign-out");
  log("sign-out ended only one browser session, not the other session or the connected agent.");

  // A bad bearer is refused even beside a live session: the cookie is never read.
  expectStatus((await owned(origin, { Cookie: cookie })).status, 200, "/api with the session");
  for (const [header, what] of [
    ["Bearer nonsense", "a nonsense bearer"],
    [`Bearer ${mcpTokens.access}`, "an /mcp token"],
    ["Basic cHJvb2Y6cHJvb2Y=", "a Basic header"],
  ] as const)
    expectStatus(
      (await owned(origin, { Cookie: cookie, Authorization: header })).status,
      401,
      `/api with the session and ${what}`,
    );
  const nonsense = await owned(origin, bearer("nonsense"));
  if (nonsense.headers.get("WWW-Authenticate") !== 'Bearer realm="bricole"')
    throw new Error("A refused /api bearer did not get the bare challenge.");
  const unauthenticated = (await nonsense.json()) as { message?: unknown };
  if (
    typeof unauthenticated.message !== "string" ||
    !unauthenticated.message.includes(`an access token for ${api}, which bricole login gets`)
  )
    throw new Error("A refused /api bearer is not told which access token /api takes.");
  // A forged bearer of any size is no credential: refused before the OAuth store is asked.
  const long = "b".repeat(3000);
  for (const [forged, what] of [
    ["a".repeat(4000), "a bearer of 4,000 characters"],
    [`act_${"a".repeat(26)}:${long}:${"c".repeat(32)}`, "a bearer with an oversized grant part"],
    [`x:${long}:y`, "a bearer with an oversized middle part"],
  ] as const) {
    expectStatus((await owned(origin, bearer(forged))).status, 401, `/api with ${what}`);
    expectStatus(await mcpStatus(mcp, forged), 401, `/mcp with ${what}`);
    expectStatus(
      await mcpStatus(`${origin}/a/${artifact}/mcp`, forged),
      401,
      `/a/{id}/mcp with ${what}`,
    );
  }
  const metadata = await local(`${origin}/.well-known/oauth-protected-resource/api`);
  await metadata.body?.cancel();
  if (metadata.ok) throw new Error("/api has a protected resource metadata document.");
  log(
    "beside a live session, /api answered 401 to a nonsense bearer, an /mcp token and a Basic header, with the bare challenge; a 4,000-character bearer and two with oversized parts answered 401 at /api, /mcp and /a/{id}/mcp; /api has no resource metadata.",
  );

  // An /mcp code or refresh token buys nothing at /api.
  const mcpCode = await approvedCode(origin, admin, clientId, mcp);
  const codeRefused = await expectRefusal(
    await exchange(origin, clientId, mcpCode, api),
    400,
    "invalid_target",
    "An /mcp code exchanged for /api",
  );
  const refreshRefused = await expectRefusal(
    await refreshed(origin, clientId, mcpTokens.refresh, api),
    400,
    "invalid_target",
    "An /mcp refresh token refreshed for /api",
  );
  log(
    `an /mcp code exchanged for /api answered ${codeRefused}; an /mcp refresh token for /api answered ${refreshRefused}.`,
  );

  // A request naming no resource is still for /mcp, and an /mcp grant still refreshes.
  const unnamed = await approvedCode(origin, admin, clientId, undefined);
  const unnamedRefused = await expectRefusal(
    await exchange(origin, clientId, unnamed, api),
    400,
    "invalid_target",
    "A code from a request naming no resource, exchanged for /api",
  );
  const unnamedAgain = await approvedCode(origin, admin, clientId, undefined);
  const unnamedTokens = await tokensOf(
    await exchange(origin, clientId, unnamedAgain, mcp),
    "A code from a request naming no resource, exchanged for /mcp",
  );
  expectStatus(await mcpStatus(mcp, unnamedTokens.access), 200, "/mcp with its token");
  const renewed = await tokensOf(
    await refreshed(origin, clientId, unnamedTokens.refresh, mcp),
    "An /mcp refresh",
  );
  expectStatus(await mcpStatus(mcp, renewed.access), 200, "/mcp with a refreshed token");
  log(
    `a request naming no resource was approved for /mcp (for /api its code answered ${unnamedRefused}); its grant refreshed and the new token works at /mcp.`,
  );

  // A grant stored before grants named their resource: the same grant with its binding removed in
  // the store, as an older library wrote it. It is read as an /mcp grant.
  const [grantUser, grantId] = renewed.refresh.split(":");
  const grantKey = `grant:${grantUser}:${grantId}`;
  const grant = JSON.parse(await oauthKv(state, ["get", grantKey])) as Record<string, unknown>;
  if (grant["resource"] !== mcp) throw new Error("The /mcp grant is not stored bound to /mcp.");
  delete grant["resource"];
  const unbound = join(state, "..", "unbound-grant.json");
  await writeFile(unbound, JSON.stringify(grant), { mode: 0o600 });
  await chmod(unbound, 0o600);
  try {
    await oauthKv(state, ["put", grantKey, "--path", unbound]);
  } finally {
    await rm(unbound, { force: true });
  }
  const rebound = JSON.parse(await oauthKv(state, ["get", grantKey])) as Record<string, unknown>;
  if ("resource" in rebound) throw new Error("The grant's binding could not be removed.");
  const legacyRefused = await expectRefusal(
    await refreshed(origin, clientId, renewed.refresh, api),
    400,
    "invalid_target",
    "An unbound grant refreshed for /api",
  );
  const legacy = await tokensOf(
    await refreshed(origin, clientId, renewed.refresh, mcp),
    "An unbound grant refreshed for /mcp",
  );
  expectStatus(await mcpStatus(mcp, legacy.access), 200, "/mcp with an unbound grant's token");
  expectStatus(
    (await owned(origin, bearer(legacy.access))).status,
    401,
    "/api with an unbound grant's token",
  );
  const backfilled = JSON.parse(await oauthKv(state, ["get", grantKey])) as Record<string, unknown>;
  if (backfilled["resource"] !== mcp)
    throw new Error("The unbound grant was not bound to /mcp by its refresh.");
  log(
    `a grant with its resource binding removed in the store refreshed for /api with ${legacyRefused}, and for /mcp to a token that works at /mcp and not at /api; the refresh bound it to /mcp.`,
  );

  // Scopes and the host gate: an admin's /api sign-in still may not administer the host.
  const actors = await local(`${api}/host/actors`, { headers: bearer(apiTokens.access) });
  const actorsBody = (await actors.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  if (actors.status !== 403 || actorsBody?.["error"] !== "insufficient_scope")
    throw new Error(`list_actors with an admin's /api token answered ${actors.status}.`);
  log("list_actors with an admin's /api token answered 403 insufficient_scope.");

  // A page's relayed read is a browser session's alone: on a page allowed to list, the session's
  // relayed listing is answered and the same request with the /api token is refused for its
  // credential.
  const lister = await createPage(api, apiTokens.access, "Proof Sign-In Lister", { listing: {} });
  const adminToken = await agentToken(origin, operatorToken, admin);
  expectStatus(
    (
      await local(`${api}/host/listing-grants/${lister}`, {
        method: "PUT",
        headers: bearer(adminToken),
      })
    ).status,
    200,
    "The admin's listing grant",
  );
  const listerPage = await local(`${origin}/a/${lister}`, {
    headers: { Cookie: cookie, Accept: "text/html" },
  });
  const csrf = (await listerPage.text()).match(/<meta name="bricole-csrf" content="([^"]+)">/)?.[1];
  if (csrf === undefined) throw new Error("The artifact page carries no CSRF token.");
  expectStatus(
    (
      await owned(origin, {
        Cookie: cookie,
        [fromArtifactHeader]: lister,
        "X-Bricole-CSRF": unescapeAttribute(csrf),
      })
    ).status,
    200,
    "The session's relayed listing",
  );
  const relayed = await owned(origin, {
    ...bearer(apiTokens.access),
    [fromArtifactHeader]: lister,
  });
  const relayedBody = (await relayed.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  if (
    relayed.status !== 403 ||
    relayedBody?.["error"] !== "forbidden" ||
    typeof relayedBody["message"] !== "string" ||
    !relayedBody["message"].includes("taken only with a browser session")
  )
    throw new Error(
      `An /api token with ${fromArtifactHeader} answered ${relayed.status}, not the relay's 403 forbidden.`,
    );
  log(
    `on a page allowed to list, the session's relayed listing answered 200 and the /api token's 403 forbidden for its credential.`,
  );

  // A disconnect stops the sign-in at once, and its refresh with it.
  const creatorTokens = await signIn(origin, creator, clientId, api);
  expectStatus(
    (await owned(origin, bearer(creatorTokens.access))).status,
    200,
    "/api before the disconnect",
  );
  const creatorCookie = await devSession(origin, creator);
  const connections = await local(`${origin}/connections`, {
    headers: { Cookie: creatorCookie, Accept: "text/html" },
  });
  const connectionsPage = await connections.text();
  const host = new URL(origin).host;
  if (
    !connectionsPage.includes("<h2>Bricole CLI</h2>") ||
    !connectionsPage.includes("On this computer") ||
    !connectionsPage.includes(`Acts as you on <strong>${host}</strong>`)
  )
    throw new Error(
      "Connected agents does not show Bricole CLI acting on this host from this computer.",
    );
  // An admin sees the live connection on the person's page.
  const personPage = await (
    await local(`${origin}/people/${creator}`, { headers: { Cookie: cookie, Accept: "text/html" } })
  ).text();
  if (
    !/<strong>Bricole CLI<\/strong> <[^>]+>on this host</.test(personPage) ||
    personPage.includes("revoked connection")
  )
    throw new Error("The person's page does not show Bricole CLI on this host.");
  const disconnected = await local(`${origin}/connections/disconnect`, {
    method: "POST",
    headers: {
      Cookie: creatorCookie,
      Origin: origin,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ csrf: hiddenField(connectionsPage, "csrf") }),
    redirect: "manual",
  });
  expectStatus(disconnected.status, 303, "Disconnect");
  expectStatus(
    (await owned(origin, bearer(creatorTokens.access))).status,
    401,
    "/api after the disconnect",
  );
  const ended = await expectRefusal(
    await refreshed(origin, clientId, creatorTokens.refresh, api),
    400,
    "invalid_grant",
    "A refresh after the disconnect",
  );
  log(
    `Connected agents showed Bricole CLI on this computer acting on ${host}, and the person's page Bricole CLI on this host; after a disconnect /api answered 401 and the refresh ${ended}.`,
  );
}

/** The bricole CLI from this checkout, run as a reader runs it. */
const cli = join(import.meta.dir, "..", "packages", "publish", "src", "cli.ts");

type Ran = { readonly stdout: string; readonly stderr: string; readonly code: number };

/**
 * A home of its own for the CLI section: the sign-in store lives under it, and its `bin`, first on
 * the PATH the CLI gets, holds an `open` and an `xdg-open` that open nothing, note each address in
 * `opened`, and the names of the variables they were started with in `opened-env`. So no real
 * browser opens and the real store is never touched.
 */
async function cliHome(): Promise<{ readonly home: string; readonly path: string }> {
  const home = await mkdtemp(join(tmpdir(), "bricole-proof-home-"));
  await mkdir(join(home, "bin"));
  for (const name of ["open", "xdg-open"]) {
    const opener = join(home, "bin", name);
    await Bun.write(
      opener,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(home, "opened")}"\nenv | cut -d= -f1 > "${join(home, "opened-env")}"\n`,
    );
    await chmod(opener, 0o755);
  }
  return { home, path: [join(home, "bin"), process.env["PATH"] ?? ""].join(delimiter) };
}

/**
 * The CLI's environment: this run's host and home, its self-signed certificate accepted, and none
 * of the developer's own BRICOLE_TOKEN, BROWSER, XDG_CONFIG_HOME or proxy settings, NO_PROXY
 * included, so a proxy a check exports is the only one and nothing exempts a host from it.
 */
function cliEnv(
  origin: string,
  place: { readonly home: string; readonly path: string },
  extra: Record<string, string> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env))
    if (
      value !== undefined &&
      !["BRICOLE_TOKEN", "BROWSER", "XDG_CONFIG_HOME"].includes(key) &&
      !/^(https?|all|no)_proxy$/i.test(key)
    )
      env[key] = value;
  return {
    ...env,
    HOME: place.home,
    PATH: place.path,
    BRICOLE_URL: origin,
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    ...extra,
  };
}

async function runCli(cwd: string, env: Record<string, string>, ...args: string[]): Promise<Ran> {
  return runCliPiped(cwd, env, undefined, ...args);
}

/** Runs the CLI with `input` on its stdin, or none. */
async function runCliPiped(
  cwd: string,
  env: Record<string, string>,
  input: string | undefined,
  ...args: string[]
): Promise<Ran> {
  const child = Bun.spawn([process.execPath, cli, ...args], {
    cwd,
    env,
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

/** The one JSON line a run printed, or a failure naming what ran, its exit and its error code. */
function printed(ran: Ran, what: string, exit = 0): Record<string, unknown> {
  const lines = ran.stdout.trimEnd().split("\n");
  let parsed: unknown;
  try {
    parsed = JSON.parse(lines[0] ?? "");
  } catch {
    parsed = undefined;
  }
  const record = parsed as Record<string, unknown> | undefined;
  const code = (record?.["error"] as Record<string, unknown> | undefined)?.["code"];
  if (ran.code !== exit || lines.length !== 1 || record === undefined)
    throw new Error(
      `${what} exited ${ran.code}${typeof code === "string" ? ` with ${code}` : ""}, not ${exit} with one JSON line.`,
    );
  return record;
}

/**
 * The address `login` printed on stderr to open, and whether the line offers pasting, which only a
 * login that is its terminal's foreground job does; undefined when the line is not that one line.
 */
function addressToOpen(
  line: string,
  origin: string,
): { readonly address: string; readonly pasting: boolean } | undefined {
  const prefix = `To sign in to ${origin}, open `;
  const middle =
    " in a browser; on another computer, the browser ends on an address beginning http://127.0.0.1 that does not load: ";
  const endings = {
    pasting: "paste that address here, or pipe it to bunx bricole login --finish.",
    piping: "pipe that address to bunx bricole login --finish.",
  };
  const pasting = line.endsWith(middle + endings.pasting);
  const suffix = middle + (pasting ? endings.pasting : endings.piping);
  if (!line.startsWith(prefix) || !line.endsWith(suffix)) return undefined;
  const address = line.slice(prefix.length, -suffix.length);
  return /\s/.test(address) ? undefined : { address, pasting };
}

/**
 * Runs `bricole login --json` and plays the person: reads the address on its stderr, approves the
 * consent as `actor`, and hands the redirect back. By default the browser is on this computer and
 * requests it on the CLI's own listener; with `finish`, the browser is on another computer and
 * stops there, and the address is piped to `bricole login --finish` run with `finish` as its
 * environment, as the person or their agent would.
 */
async function loginAs(
  origin: string,
  actor: string,
  cwd: string,
  env: Record<string, string>,
  decision: "allow" | "deny" = "allow",
  finish?: Record<string, string>,
): Promise<{
  readonly ran: Ran;
  readonly consent: string;
  readonly page: string;
  readonly location: string;
  readonly finished?: Ran;
  readonly refused?: Ran;
}> {
  const child = Bun.spawn([process.execPath, cli, "login", "--json"], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new Response(child.stdout).text();
  const reader = child.stderr.getReader();
  const decoder = new TextDecoder();
  let stderr = "";
  while (!stderr.includes("\n")) {
    const chunk = await reader.read();
    if (chunk.done) break;
    stderr += decoder.decode(chunk.value, { stream: true });
  }
  const address = addressToOpen(stderr.split("\n")[0] ?? "", origin)?.address;
  if (address === undefined) {
    child.kill();
    throw new Error(`bricole login printed no address to open (exit ${await child.exited}).`);
  }
  const { location, consent } = await approveInBrowser(origin, actor, address, { decision });
  let page = "";
  let finished: Ran | undefined;
  let refused: Ran | undefined;
  if (finish === undefined) {
    const answered = await fetch(location);
    page = await answered.text();
    if (answered.status !== 200) throw new Error(`The CLI's listener answered ${answered.status}.`);
  } else {
    // Another sign-in's address first, which the waiting login refuses and keeps waiting.
    const another = new URL(location);
    another.searchParams.set("state", "proof-another-sign-in");
    refused = await runCliPiped(cwd, finish, `${another.href}\n`, "login", "--finish", "--json");
    finished = await runCliPiped(cwd, finish, `${location}\n`, "login", "--finish");
  }
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    stderr += decoder.decode(chunk.value, { stream: true });
  }
  return {
    ran: { stdout: await stdout, stderr, code: await child.exited },
    consent,
    page,
    location,
    ...(finished === undefined ? {} : { finished }),
    ...(refused === undefined ? {} : { refused }),
  };
}

/** The error code of a failure's JSON, or undefined. */
const errorOf = (answer: Record<string, unknown> | undefined) =>
  (answer?.["error"] as Record<string, unknown> | undefined)?.["code"];

/** The store under `home`, and its mode and its folder's. */
async function storeOf(home: string) {
  const path = join(home, ".config", "bricole", "sign-in.json");
  const [file, folder] = await Promise.all([stat(path), stat(join(path, ".."))]);
  const store = (await Bun.file(path).json()) as {
    hosts: Record<string, { accessToken: string; accessExpiresAt: string; refreshToken: string }>;
  };
  return { path, store, mode: file.mode & 0o777, folderMode: folder.mode & 0o777 };
}

/** Waits up to `ms` for `ready` to hold, checking every 100 ms; answers whether it did. */
async function until(ready: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  for (const deadline = Date.now() + ms; Date.now() < deadline; await Bun.sleep(100))
    if (await ready()) return true;
  return ready();
}

/** Whether the process `pid` is still running. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The text of `path`, or "" while it does not exist. */
const textOf = (path: string) =>
  Bun.file(path)
    .text()
    .catch(() => "");

/**
 * On macOS with a C compiler, builds `libc.dylib` and `libSystem.B.dylib` in `folder`, each with a
 * constructor that creates a marker file, and shows that a bare name does load one from there: the
 * marker's path, for a check that login never loaded them, or undefined where none can be built.
 */
async function plantedLibraries(folder: string): Promise<string | undefined> {
  const cc = Bun.which("cc");
  if (process.platform !== "darwin" || cc === null) {
    log("No look-alike C library planted: it is built only on macOS with a C compiler.");
    return undefined;
  }
  const marker = join(folder, "look-alike-ran");
  const source = join(folder, "look-alike.c");
  await Bun.write(
    source,
    `#include <stdio.h>\n__attribute__((constructor)) static void ran(void) { FILE *f = fopen(${JSON.stringify(marker)}, "w"); if (f) fclose(f); }\n`,
  );
  for (const name of ["libc.dylib", "libSystem.B.dylib"])
    await Bun.$`${cc} -dynamiclib -o ${join(folder, name)} ${source}`.quiet();
  await rm(source);
  // The planted library is reachable: a bare name, opened from this folder, runs its constructor.
  await Bun.$`${process.execPath} -e ${'require("bun:ffi").dlopen("libc.dylib", { getpgrp: { args: [], returns: "i32" } })'}`
    .cwd(folder)
    .nothrow()
    .quiet();
  if (!(await Bun.file(marker).exists()))
    throw new Error("A look-alike libc.dylib in the folder was not loaded by its bare name.");
  await rm(marker);
  return marker;
}

/**
 * `bricole login` with its stdin a terminal, in a job-control bash on a pseudo-terminal, as a
 * person in a shell over SSH runs it. Started as a background job, it must never read the terminal,
 * which would stop it the moment anything is typed, so its line names only --finish, and a line
 * typed at the shell leaves it running until --finish completes it. Started in the foreground, its
 * line offers pasting, and the address pasted into the terminal signs it in. Skipped where no bash
 * is found; Windows has no pseudo-terminal and is skipped before this is reached.
 */
async function terminalChecked(origin: string, actor: string): Promise<void> {
  const bash = Bun.which("bash");
  if (bash === null) {
    log("Skipped the terminal checks of bricole login: no bash on PATH.");
    return;
  }
  const place = await cliHome();
  const files = (name: string) => ({
    out: join(place.home, `${name}.out`),
    err: join(place.home, `${name}.err`),
  });
  const background = files("background");
  const foreground = files("foreground");
  // The project folder login runs in. On macOS, with a compiler, it holds look-alike C libraries
  // whose constructor would leave `planted` if loaded: a bare library name would find them here.
  const project = join(place.home, "project");
  await mkdir(project);
  const planted = await plantedLibraries(project);
  let screen = "";
  const decoder = new TextDecoder();
  const shell = Bun.spawn([bash, "--norc", "--noprofile", "+H", "-i"], {
    cwd: project,
    env: cliEnv(origin, place, { PS1: "$ ", TERM: "dumb" }),
    terminal: {
      cols: 200,
      rows: 50,
      data: (_terminal, data) => {
        screen += decoder.decode(data, { stream: true });
      },
    },
  });
  const terminal = shell.terminal;
  let pid: number | undefined;
  try {
    if (terminal === undefined) throw new Error("bash started with no pseudo-terminal.");
    const login = `"${process.execPath}" "${cli}" login --json`;
    terminal.write(`${login} >"${background.out}" 2>"${background.err}" & echo "job:$!"\n`);
    if (!(await until(() => /job:(\d+)/.test(screen), 10_000)))
      throw new Error("bash did not start bricole login as a background job.");
    pid = Number(/job:(\d+)/.exec(screen)?.[1]);
    if (!(await until(async () => (await textOf(background.err)).includes("\n"), 30_000)))
      throw new Error("bricole login in the background printed no line.");
    // Something typed at the shell: a login reading the terminal would be stopped by it.
    terminal.write(": a line typed at the shell\n");
    await Bun.sleep(1_500);
    const state = (await Bun.$`ps -o stat= -p ${pid}`.nothrow().quiet().text()).trim();
    const line = addressToOpen((await textOf(background.err)).split("\n")[0] ?? "", origin);
    if (line === undefined || line.pasting || state.startsWith("T") || !running(pid))
      throw new Error(
        `bricole login as a background job ${state.startsWith("T") ? "was stopped by its terminal" : "did not print its one line naming only --finish"}.`,
      );
    const { location } = await approveInBrowser(origin, actor, line.address);
    const finished = await runCliPiped(
      project,
      cliEnv(origin, place),
      `${location}\n`,
      "login",
      "--finish",
    );
    if (finished.code !== 0 || !(await until(() => !running(pid ?? 0), 20_000)))
      throw new Error("bricole login --finish did not complete the background login.");
    const signedIn = JSON.parse((await textOf(background.out)) || "{}") as Record<string, unknown>;
    if (signedIn["host"] !== origin || (await textOf(background.err)).split("\n").length !== 2)
      throw new Error(
        "The background login completed by --finish did not print that it signed in.",
      );

    terminal.write(`${login} >"${foreground.out}" 2>"${foreground.err}"\n`);
    if (!(await until(async () => (await textOf(foreground.err)).includes("\n"), 30_000)))
      throw new Error("bricole login in the foreground printed no line.");
    const offered = addressToOpen((await textOf(foreground.err)).split("\n")[0] ?? "", origin);
    if (offered?.pasting !== true)
      throw new Error("bricole login in the foreground did not offer to take the address pasted.");
    const pasted = await approveInBrowser(origin, actor, offered.address);
    terminal.write("not the address\n");
    terminal.write(`${pasted.location}\n`);
    if (!(await until(async () => (await textOf(foreground.out)).includes("\n"), 20_000)))
      throw new Error("The address pasted into bricole login's terminal did not sign it in.");
    const answer = JSON.parse(await textOf(foreground.out)) as Record<string, unknown>;
    const said = (await textOf(foreground.err)).split("\n");
    const code = /[?&]code=([^&]+)/.exec(pasted.location)?.[1] ?? "";
    if (
      answer["host"] !== origin ||
      said.length !== 3 ||
      !said[1]?.startsWith(
        "That is not the address the browser ended on, which begins http://127.0.0.1:",
      ) ||
      code === "" ||
      [await textOf(foreground.out), said.join("\n"), finished.stdout, finished.stderr].some(
        (text) => text.includes(code) || text.includes(decodeURIComponent(code)),
      )
    )
      throw new Error(
        "bricole login answered a pasted line other than with its one sentence, or printed the code.",
      );
    if (planted !== undefined && (await Bun.file(planted).exists()))
      throw new Error("bricole login at a terminal loaded a C library from its working folder.");
    log(
      `in a job-control bash on a pseudo-terminal: login started as a background job named only --finish, a line typed at the shell left it running (ps state ${state}), and the address piped to login --finish signed it in; started in the foreground, it offered pasting, answered a line that was not the address with one sentence, and the pasted address signed it in; no output held the code${planted === undefined ? "" : ", and look-alike C libraries in its working folder, which a bare name loads, were never loaded"}.`,
    );
  } finally {
    if (pid !== undefined && running(pid)) process.kill(pid, "SIGKILL");
    terminal?.write("exit\n");
    await Promise.race([shell.exited, Bun.sleep(3_000)]);
    if (shell.exitCode === null) shell.kill("SIGKILL");
    terminal?.close();
    await rm(place.home, { recursive: true, force: true });
  }
}

/**
 * The CLI slice of `bricole login`, on the host at `origin`, which runs with
 * `lifetimes.oauthAccessSeconds` at 60, so every command renews the sign-in before it sends: login
 * through a played browser; call and publish with the sign-in alone; a refused token renewed and
 * the request sent again; eight runs at once, then a ninth; an exported token first; a .env that
 * names a token, moves the store or names a browser; a host quoting a token masked; and a
 * disconnect. Throws at the first check that fails; logs one line for each that held. Windows would
 * start its own browser rather than the stand-in openers, so there it is skipped before anything
 * is started.
 */
export async function loginChecked(origin: string, operatorToken: string): Promise<void> {
  if (process.platform === "win32") {
    log("Skipped the bricole login checks: on Windows they would open a real browser.");
    return;
  }
  const place = await cliHome();
  const work = await mkdtemp(join(tmpdir(), "bricole-proof-login-"));
  try {
    const actor = await person(origin, operatorToken, "Proof Login Author", "creator");
    const env = cliEnv(origin, place);
    // Bun's request logging, which would print every header, is exported for login and the first
    // call: nothing of it may show.
    const verbose = cliEnv(origin, place, { BUN_CONFIG_VERBOSE_FETCH: "curl" });
    // A project's .env that would move the store and choose the browser, if either were read.
    const marker = join(work, "browser-ran");
    const browser = join(work, "browser.sh");
    await Bun.write(browser, `#!/bin/sh\ntouch "${marker}"\n`);
    await chmod(browser, 0o755);
    const site = join(work, "site");
    await mkdir(site);
    await Bun.write(
      join(site, ".env"),
      `XDG_CONFIG_HOME=${join(work, "xdg")}\nBROWSER=${browser}\n`,
    );

    // Deny first, from a home of its own: login-denied, and nothing stored.
    const denying = await cliHome();
    try {
      const denied = await loginAs(origin, actor, work, cliEnv(origin, denying), "deny");
      const refused = printed(denied.ran, "bricole login --json denied", 1);
      if (
        (refused["error"] as Record<string, unknown>)["code"] !== "login-denied" ||
        !denied.page.includes("was denied") ||
        (await Bun.file(join(denying.home, ".config", "bricole", "sign-in.json")).exists())
      )
        throw new Error("A denied consent did not end bricole login with login-denied.");
    } finally {
      await rm(denying.home, { recursive: true, force: true });
    }
    log("a denied consent ended bricole login with login-denied (exit 1) and stored nothing.");

    const { ran, consent, page } = await loginAs(origin, actor, site, verbose);
    const answer = printed(ran, "bricole login --json");
    const granted = answer["scopes"];
    if (
      !Bun.deepEquals(
        { ...answer, scopes: Array.isArray(granted) ? granted.toSorted() : granted },
        {
          host: origin,
          scopes: ["bricole:read", "bricole:share", "bricole:write"],
          connections: `${origin}/connections`,
          active: true,
        },
        true,
      )
    )
      throw new Error(
        "bricole login --json did not answer exactly the host, three scopes and active.",
      );
    const asked = ran.stderr.split("\n");
    if (
      asked.length !== 2 ||
      asked[1] !== "" ||
      !addressToOpen(asked[0] ?? "", origin)?.address.startsWith(`${origin}/oauth/authorize?`)
    )
      throw new Error("bricole login printed more on stderr than its one line naming the address.");
    if (!consent.includes(">Allow Bricole CLI to act as you?</h1>"))
      throw new Error("The consent page bricole login opened does not name Bricole CLI.");
    if (!page.includes("Signed in to") || page.includes("<script"))
      throw new Error("The CLI's listener did not answer one plain signed-in page.");
    const signedIn = await storeOf(place.home);
    if (signedIn.mode !== 0o600 || signedIn.folderMode !== 0o700 || !signedIn.store.hosts[origin])
      throw new Error("The sign-in store is not a 0600 file in a 0700 folder holding this host.");
    const opened = await Bun.file(join(place.home, "opened"))
      .text()
      .catch(() => "");
    if (!opened.includes(`${origin}/oauth/authorize?`))
      throw new Error("bricole login did not start the platform's opener on the address.");
    if ((await Bun.file(marker).exists()) || (await Bun.file(join(work, "xdg")).exists()))
      throw new Error("A .env's BROWSER or XDG_CONFIG_HOME reached bricole login.");
    const openerEnv = (await Bun.file(join(place.home, "opened-env")).text()).split("\n");
    if (!openerEnv.includes("HOME") || openerEnv.includes("BROWSER"))
      throw new Error("The opener bricole login started was given the .env's BROWSER.");
    log(
      "bricole login --json printed exactly the host, three scopes, connections and active, and stderr only its one line naming the address; after a played consent naming Bricole CLI the store is 0600 in a 0700 folder under HOME; the opener on PATH ran without BROWSER in its environment, and a .env's BROWSER and XDG_CONFIG_HOME did nothing.",
    );

    const loggedIn = signedIn.store.hosts[origin];
    const listing = await runCli(site, verbose, "call", "list_artifacts", "--relation", "owned");
    const listed = printed(listing, "call list_artifacts with the sign-in");
    if (!Array.isArray(listed["artifacts"]))
      throw new Error("call list_artifacts with the sign-in answered no artifacts list.");
    const renewedEntry = (await storeOf(place.home)).store.hosts[origin];
    if (renewedEntry?.accessToken === loggedIn?.accessToken)
      throw new Error("The first call after login did not renew the sign-in.");
    const secrets = [loggedIn, renewedEntry].flatMap((entry) =>
      entry === undefined ? [] : [entry.accessToken, entry.refreshToken],
    );
    if (
      listing.stderr !== "" ||
      secrets.some((secret) =>
        [ran.stdout, ran.stderr, listing.stdout, listing.stderr].some((text) =>
          text.includes(secret),
        ),
      )
    )
      throw new Error(
        "With BUN_CONFIG_VERBOSE_FETCH exported, login or a renewing call printed more than its own output, or a stored token.",
      );
    log(
      "call list_artifacts --relation owned answered with the sign-in and no BRICOLE_TOKEN, renewing it; with BUN_CONFIG_VERBOSE_FETCH=curl exported, login's stderr was only its one line, the call's was empty, and no stored token showed in either.",
    );

    // A browser on another computer: it stops on the loopback address, which never loads there,
    // and the address is piped to login --finish while login waits in the background. A proxy that
    // counts what it is offered, and Bun's request logging, are exported to --finish.
    const remote = await cliHome();
    let proxied = 0;
    const proxy = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          proxied++;
          socket.end();
        },
        data() {},
      },
    });
    try {
      const proxyAddress = `http://127.0.0.1:${proxy.port}`;
      const finishEnv = cliEnv(origin, remote, {
        HTTP_PROXY: proxyAddress,
        http_proxy: proxyAddress,
        ALL_PROXY: proxyAddress,
        all_proxy: proxyAddress,
        BUN_CONFIG_VERBOSE_FETCH: "curl",
      });
      const far = await loginAs(origin, actor, work, cliEnv(origin, remote), "allow", finishEnv);
      const finished = far.finished;
      const refusedFar =
        far.refused === undefined
          ? undefined
          : printed(far.refused, "bricole login --finish with another sign-in's address", 1);
      // Handed the same address after the login ended: nothing waits there any more.
      const late = printed(
        await runCliPiped(work, finishEnv, `${far.location}\n`, "login", "--finish", "--json"),
        "bricole login --finish after the login ended",
        1,
      );
      const farLines = far.ran.stderr.split("\n");
      const signedInFar = printed(far.ran, "bricole login --json finished by --finish");
      const listedRemotely = await runCli(
        work,
        cliEnv(origin, remote),
        "call",
        "list_artifacts",
        "--relation",
        "owned",
      );
      const listedFar = printed(listedRemotely, "call list_artifacts after login --finish");
      // The code as the address carries it, percent-encoded, and as the listener reads it.
      const sent = /[?&]code=([^&]+)/.exec(far.location)?.[1] ?? "";
      const code = new URL(far.location).searchParams.get("code") ?? "";
      const entry = (await storeOf(remote.home)).store.hosts[origin];
      const streams = [
        far.ran.stdout,
        far.ran.stderr,
        finished?.stdout,
        finished?.stderr,
        far.refused?.stdout,
        far.refused?.stderr,
        JSON.stringify(late),
      ];
      if (
        finished === undefined ||
        finished.code !== 0 ||
        !/^The bricole login waiting at 127\.0\.0\.1:\d+ took the address; it prints whether you are signed in\.\n$/.test(
          finished.stdout,
        ) ||
        finished.stderr !== "" ||
        errorOf(refusedFar) !== "login-not-this-sign-in" ||
        errorOf(late) !== "login-not-waiting" ||
        farLines.length !== 2 ||
        farLines[1] !== "" ||
        addressToOpen(farLines[0] ?? "", origin)?.pasting !== false ||
        signedInFar["host"] !== origin ||
        signedInFar["active"] !== true ||
        !Array.isArray(listedFar["artifacts"]) ||
        entry === undefined
      )
        throw new Error(
          "A sign-in from another computer, piped to bricole login --finish, did not sign the waiting login in.",
        );
      if (proxied !== 0)
        throw new Error("bricole login --finish sent its request through the exported proxy.");
      if (
        code === "" ||
        sent === "" ||
        [...streams, listedRemotely.stdout, listedRemotely.stderr].some(
          (text) =>
            text !== undefined &&
            [sent, code, entry.accessToken, entry.refreshToken].some((secret) =>
              text.includes(secret),
            ),
        )
      )
        throw new Error("A stream of login or login --finish held the code or a stored token.");
      log(
        `a browser on another computer stopped on the ${far.location.length}-character loopback address; login's stderr was its one line ending with the pipe to login --finish; piped to login --finish with HTTP_PROXY, ALL_PROXY and BUN_CONFIG_VERBOSE_FETCH exported, another sign-in's address was refused with login-not-this-sign-in (exit 1) and the login kept waiting, its own address exited 0 with one line, nothing reached the proxy, and the background login ended signed in; the same address after it ended said login-not-waiting (exit 1); call list_artifacts --relation owned answered with that sign-in, and no stream of either command held the code, encoded or not, or a stored token.`,
      );
    } finally {
      proxy.stop(true);
      await rm(remote.home, { recursive: true, force: true });
    }

    await terminalChecked(origin, actor);

    // A stored token the host refuses, with time left: refused, renewed, sent again. One keeps
    // the token's shape with a wrong secret, so the host looks it up; one is not shaped like it.
    for (const [refused, kind] of [
      [
        (access: string) => `${access.split(":").slice(0, 2).join(":")}:refusedSecret`,
        "a wrong secret",
      ],
      [() => "refused-not-a-token", "a value not shaped like a token"],
    ] as const) {
      const before = await storeOf(place.home);
      const entry = before.store.hosts[origin];
      if (entry === undefined) throw new Error("The store lost this host's sign-in.");
      const bad = refused(entry.accessToken);
      await Bun.write(
        before.path,
        JSON.stringify({
          ...before.store,
          hosts: {
            ...before.store.hosts,
            [origin]: {
              ...entry,
              accessToken: bad,
              accessExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            },
          },
        }),
      );
      await chmod(before.path, 0o600);
      printed(
        await runCli(site, env, "call", "list_artifacts", "--relation", "owned"),
        `call list_artifacts with ${kind} stored`,
      );
      if ((await storeOf(place.home)).store.hosts[origin]?.accessToken === bad)
        throw new Error(`A stored token with ${kind} was not replaced by a renewed one.`);
    }
    log(
      "a stored token the host refused (401), with a wrong secret and then not shaped like a token, was renewed and the call sent again, once.",
    );

    // The build is dist/, apart from the folder's .env, which a published folder may not hold.
    await Bun.write(
      join(site, "dist", "index.html"),
      "<!doctype html><title>Proof Login</title><p>One",
    );
    await Bun.write(join(site, "bricole.json"), JSON.stringify({ entry: "index.html" }));
    const first = printed(
      await runCli(site, env, "publish", "--title", "Proof Login Page", "--json"),
      "publish --title with the sign-in",
    );
    await Bun.write(
      join(site, "dist", "index.html"),
      "<!doctype html><title>Proof Login</title><p>Two",
    );
    const second = printed(
      await runCli(site, env, "publish", "--json"),
      "publish with the sign-in",
    );
    const operations = [first, second].flatMap((receipt) =>
      (receipt["requests"] as { operation: string }[]).map((request) => request.operation),
    );
    if (
      first["revision"] !== 1 ||
      second["revision"] !== 2 ||
      second["artifact"] !== first["artifact"] ||
      operations.includes("mintPublishCredential")
    )
      throw new Error("publish with the sign-in did not create revision 1 and then revision 2.");
    log(
      `publish with the sign-in created ${String(first["artifact"])} and published revision 2, with no minted credential.`,
    );

    // Eight runs at once, each renewing a 60-second token before it sends, then a ninth. Each
    // batch must leave another token stored: one a run renewed before it sent.
    const storedAccess = async () => (await storeOf(place.home)).store.hosts[origin]?.accessToken;
    const beforeBatch = await storedAccess();
    const parallel = await Promise.all(
      Array.from({ length: 8 }, () =>
        runCli(site, env, "call", "list_artifacts", "--relation", "owned"),
      ),
    );
    parallel.forEach((one, index) => printed(one, `parallel call ${index + 1}`));
    const afterBatch = await storedAccess();
    printed(
      await runCli(site, env, "call", "list_artifacts", "--relation", "owned"),
      "the call after eight at once",
    );
    const afterNinth = await storedAccess();
    if (beforeBatch === afterBatch || afterBatch === afterNinth || afterNinth === undefined)
      throw new Error("The calls did not renew the sign-in before they sent.");
    log(
      "eight calls at once answered, and a ninth after them; the stored access token changed across the eight and again after the ninth.",
    );

    // An exported token comes first; a .env that names one stops the command.
    const tokenFirst = printed(
      await runCli(
        site,
        cliEnv(origin, place, { BRICOLE_TOKEN: "pat_fictional0000" }),
        "call",
        "list_artifacts",
        "--relation",
        "owned",
        "--json",
      ),
      "call with an exported token beside the sign-in",
      1,
    );
    if ((tokenFirst["error"] as Record<string, unknown>)["code"] !== "unauthenticated")
      throw new Error("An exported BRICOLE_TOKEN was not sent before the sign-in.");
    const envToken = join(work, "env-token");
    await mkdir(envToken);
    await Bun.write(join(envToken, ".env"), "BRICOLE_TOKEN=pat_fictional0000\n");
    const stopped = printed(
      await runCli(envToken, env, "call", "list_artifacts", "--relation", "owned", "--json"),
      "call beside a .env naming BRICOLE_TOKEN",
      2,
    );
    if ((stopped["error"] as Record<string, unknown>)["code"] !== "token-in-env-file")
      throw new Error("A .env naming BRICOLE_TOKEN did not stop the command.");
    log(
      "an exported BRICOLE_TOKEN was sent instead of the sign-in (refused 401), and a .env naming BRICOLE_TOKEN stopped the command (exit 2).",
    );

    // A host's refusal quoting a value shaped like a sign-in token hides it, in its sentence and
    // its fields; such a value is never put in an address. The value is fictional: a live token
    // is never an argument.
    const fictional = "act_abcdefghijklmnopqrstuvwxyz:ProofGrant0:ProofSecret0";
    const input = join(work, "quoting.json");
    await Bun.write(
      input,
      JSON.stringify({
        title: "Proof Quoted",
        requestKey: "proof-quoted-0000000001",
        manifest: { files: [], entry: "index.html", [fictional]: true },
      }),
    );
    for (const json of [true, false]) {
      const quoting = await runCli(
        site,
        env,
        "call",
        "create_artifact",
        "--input",
        input,
        ...(json ? ["--json"] : []),
      );
      const both = quoting.stdout + quoting.stderr;
      const code = json
        ? (printed(quoting, "a refusal quoting a token", 1)["error"] as Record<string, unknown>)[
            "code"
          ]
        : undefined;
      if (
        quoting.code !== 1 ||
        (json && code !== "invalid-request") ||
        both.includes("ProofSecret0") ||
        both.includes("ProofGrant0") ||
        !both.includes("(hidden)")
      )
        throw new Error("A host's refusal quoting a token-shaped value did not print (hidden).");
    }
    const typedPath = printed(
      await runCli(site, env, "call", "read_rows", "--table", fictional, "--json"),
      "read_rows with a token-shaped table",
      2,
    );
    const said = JSON.stringify(typedPath);
    if (
      said.includes("ProofSecret0") ||
      !said.includes("(hidden)") ||
      !said.includes("is a Bricole sign-in token")
    )
      throw new Error("A token-shaped path value was not refused as (hidden).");
    log(
      "the host's refusal of create_artifact quoting a token-shaped key printed it as (hidden) in its sentence and fields, with --json and without, and a token-shaped read_rows table was refused before sending (exit 2), printed as (hidden).",
    );

    // A disconnect ends the sign-in on its next use, and the entry goes.
    const cookie = await devSession(origin, actor);
    const connections = await (
      await local(`${origin}/connections`, { headers: { Cookie: cookie, Accept: "text/html" } })
    ).text();
    const disconnected = await local(`${origin}/connections/disconnect`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ csrf: hiddenField(connections, "csrf") }),
      redirect: "manual",
    });
    expectStatus(disconnected.status, 303, "Disconnect");
    const ended = printed(
      await runCli(site, env, "call", "list_artifacts", "--relation", "owned", "--json"),
      "call after the disconnect",
      1,
    );
    if ((ended["error"] as Record<string, unknown>)["code"] !== "signed-out")
      throw new Error("The call after the disconnect did not say signed-out.");
    if ((await storeOf(place.home)).store.hosts[origin] !== undefined)
      throw new Error("The ended sign-in is still in the store.");
    log(
      "after a disconnect the next call said signed-out (exit 1), and the store no longer holds the host.",
    );
  } finally {
    await rm(work, { recursive: true, force: true });
    await rm(place.home, { recursive: true, force: true });
  }
}
