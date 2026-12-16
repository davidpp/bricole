// `bricole login`: the one command that waits on a person and may start a browser. It asks the
// host for its own CLI client, sends the person to the host's consent page, and takes the
// authorization code back on a listener at 127.0.0.1. The code arrives in that address's query, as
// OAuth requires of a loopback redirect: it is single-use, bound to this run's PKCE verifier, and
// never printed or written. A browser on another computer ends on that address without reaching
// the listener, so the address can also be handed back: pasted into a login whose stdin is a
// terminal, or piped to `login --finish`, which requests it here. Nothing is ever asked.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createInterface } from "node:readline";
import { isatty } from "node:tty";
import { dlopen, FFIType } from "bun:ffi";
import { apiResource, CliClient, cliClientPath, cliRedirectUri, Scope } from "@bricole/protocol";
import { unreachable } from "./client";
import {
  hostFromEnvironment,
  requireHttps,
  refuseTokenInEnvFile,
  tokenExported,
  tokenFix,
} from "./environment";
import { CliError, program, shown, usageError } from "./errors";
import { quietFetch } from "./quiet-fetch";
import {
  authorizationServerOf,
  entryFrom,
  readStore,
  signInStorePath,
  storeSignIn,
  TokenAnswer,
  tokenRequest,
} from "./sign-in";

/** The address the host's CLI client may redirect to, at whatever port the listener gets. */
const registered = new URL(cliRedirectUri);

/** As long as the host keeps a consent open. */
export const loginWaitMs = 10 * 60_000;

/** What came back to the listener. */
export type Callback =
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "denied" }
  | { readonly kind: "error"; readonly error: string };

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** True when two strings are equal, taking the same time wherever they differ. */
function sameSecret(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * What the listener made of an arrival, named on its answer for `login --finish`, which cannot read
 * the page; a browser ignores it.
 */
const outcomeHeader = "Bricole-Login";

type Outcome = "signed-in" | "denied" | "failed" | "not-this-sign-in";

/** One plain page for the browser tab: no script, no asset, nothing it could leak a code to. */
function page(status: number, outcome: Outcome, sentence: string, close = false): Response {
  const text = sentence.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>bricole</title><p>${text}</p></html>\n`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
        [outcomeHeader]: outcome,
        ...(close ? { Connection: "close" } : {}),
      },
    },
  );
}

const notFound = () => new Response("Not found.\n", { status: 404 });

/** An address handed back, and the port as typed, which the URL leaves out when it is 80. */
type HandedBack = { readonly address: URL; readonly port: number };

/**
 * The address a browser ends on after the consent, as pasted or piped: exactly
 * `http://127.0.0.1:<port>/callback?<query>`, printable and without spaces or a fragment, rebuilt
 * from its parts, or undefined for anything else. It names this computer and nothing more, so
 * `login --finish` can never be made to request another address.
 */
export function callbackAddress(text: string): HandedBack | undefined {
  const parts = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/callback(\?[\x21-\x22\x24-\x7e]+)$/.exec(text);
  const port = Number(parts?.[1]);
  if (parts?.[2] === undefined || !(port >= 1 && port <= 65_535)) return undefined;
  const address = new URL(
    `${registered.protocol}//${registered.hostname}:${port}${registered.pathname}`,
  );
  address.search = parts[2];
  return { address, port };
}

/**
 * The listener the host's redirect comes back to, on 127.0.0.1 at a port the system picks. It
 * answers GET /callback carrying this run's `state` and, when the host names itself, `origin` as
 * the issuer; anything else is not this sign-in, and it keeps waiting. `arrive` takes an address
 * handed back by other means exactly as a request to it would be taken.
 */
export function callbackListener(origin: string, state: string) {
  const { promise: result, resolve: settle } = Promise.withResolvers<Callback>();
  let done = false;
  const host = new URL(origin).host;
  /** What this run makes of one arrival at /callback, from the browser or handed back. */
  const arrive = (url: URL): Response => {
    if (done) return notFound();
    const iss = url.searchParams.get("iss");
    if (!sameSecret(url.searchParams.get("state") ?? "", state) || (iss !== null && iss !== origin))
      return page(400, "not-this-sign-in", "This is not the sign-in bricole is waiting for.");
    const code = url.searchParams.get("code");
    const error = url.searchParams.get("error");
    done = true;
    if (code !== null && code !== "") {
      settle({ kind: "code", code });
      return page(200, "signed-in", `Signed in to ${host}. You can close this tab.`, true);
    }
    if (error === "access_denied") {
      settle({ kind: "denied" });
      return page(
        200,
        "denied",
        `The sign-in to ${host} was denied. You can close this tab.`,
        true,
      );
    }
    settle({ kind: "error", error: error ?? "no code" });
    return page(
      200,
      "failed",
      `The sign-in to ${host} did not complete. You can close this tab.`,
      true,
    );
  };
  const server = Bun.serve({
    hostname: registered.hostname,
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (request.method !== "GET" || url.pathname !== registered.pathname) return notFound();
      return arrive(url);
    },
  });
  const port = Number(server.port);
  const redirect = new URL(registered);
  redirect.port = String(port);
  return {
    redirectUri: redirect.href,
    port,
    arrive,
    result,
    /** Stops listening once the last page has been sent, or after two seconds whatever is open. */
    stop: async () => {
      await Promise.race([server.stop(), Bun.sleep(2_000)]);
      await server.stop(true);
    },
  };
}

type Listener = Pick<ReturnType<typeof callbackListener>, "port" | "arrive">;

/**
 * What a waiting login says back to one line typed or pasted into its terminal, or undefined when
 * there is nothing to say: an empty line, or this run's address, which is taken as the browser's
 * request would be. Every other line leaves it waiting, and the line itself is never repeated.
 */
export function pastedLine(line: string, listener: Listener): string | undefined {
  const text = line.trim();
  if (text === "") return undefined;
  const handed = callbackAddress(text);
  if (handed === undefined)
    return `That is not the address the browser ended on, which begins http://127.0.0.1:${listener.port}/callback?; bricole login is still waiting.`;
  if (handed.port === listener.port && listener.arrive(handed.address).status !== 400)
    return undefined;
  return "That address is from another sign-in; bricole login is still waiting for the one its own address ends on.";
}

/**
 * The C library to ask about the terminal, by a name nothing in a project can answer. A bare name
 * on macOS is also looked up in the working folder, where a project file could plant a library
 * whose constructor runs inside `bricole login`, so there it is the system's absolute path. On
 * glibc, `libc.so.6` is the soname of the library already loaded into this process, which dlopen
 * answers without searching; the library path it would search is the one fixed when the process
 * started, which a .env Bun loads afterwards cannot change. Anywhere else nothing is opened.
 */
export function terminalLibraries(platform: NodeJS.Platform): readonly string[] {
  if (platform === "darwin") return ["/usr/lib/libSystem.B.dylib"];
  if (platform === "linux") return ["libc.so.6"];
  return [];
}

/**
 * True when stdin is a terminal and this process is its foreground job. A background job that
 * reads its terminal is stopped by it until someone brings it forward, which would leave the sign-in
 * waiting for nothing, so only the foreground job reads. Node offers no way to ask, so the C
 * library is asked through Bun's FFI; wherever that fails, as on Windows, nothing is read.
 */
function foregroundOfTerminal(): boolean {
  if (!isatty(0)) return false;
  for (const name of terminalLibraries(process.platform))
    try {
      const libc = dlopen(name, {
        tcgetpgrp: { args: [FFIType.i32], returns: FFIType.i32 },
        getpgrp: { args: [], returns: FFIType.i32 },
      });
      try {
        const foreground = libc.symbols.tcgetpgrp(0);
        return foreground > 0 && foreground === libc.symbols.getpgrp();
      } finally {
        libc.close();
      }
    } catch {
      // Not loadable here, as with musl's own name: nothing is read.
    }
  return false;
}

/**
 * Reads lines from stdin while the login waits, when `pasting`; otherwise nothing is read, as an
 * agent's background run expects. Answers the function that stops reading, which may be called
 * more than once, so the run can end and a line pasted after the wait settled is not read.
 */
function readPasted(listener: Listener, pasting: boolean): () => void {
  if (!pasting) return () => {};
  const lines = createInterface({
    input: process.stdin,
    terminal: false,
    crlfDelay: Infinity,
  });
  lines.on("line", (line) => {
    const said = pastedLine(line, listener);
    if (said !== undefined) console.error(said);
  });
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    lines.close();
    process.stdin.pause();
  };
}

/**
 * Starts the platform's opener, found on the exported PATH, on `url`, with BROWSER removed from its
 * environment: xdg-open runs the command BROWSER names, a project's .env could set it, and a
 * project file must not choose a command bricole runs. On Windows the address goes to the URL
 * handler as one argument, never through a shell that would read its & as a separator. A failure
 * is ignored, since the address is printed too.
 */
export function openInBrowser(url: string): void {
  const [name, ...args] =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : ["xdg-open", url];
  const found = Bun.which(name ?? "");
  if (found === null) return;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "BROWSER"),
  );
  try {
    const child = Bun.spawn([found, ...args], {
      env,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    });
    child.unref();
    child.exited.catch(() => {});
  } catch {
    // Printed on stderr already.
  }
}

/** A GET on the host that needs no credential, worded as unreachable when nothing answers. */
async function hostGet(base: URL, path: string, again: string): Promise<Response> {
  try {
    return await quietFetch(new URL(path, base), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw unreachable(base, [error], again);
  }
}

const unsupported = () =>
  new CliError("This host does not offer bricole login; ask its admin for an agent token.", {
    code: "login-unsupported",
    try: tokenFix,
    exit: 1,
  });

/** The host's own CLI client, which it registers the first time anyone asks. */
async function cliClientOf(base: URL, again: string): Promise<string> {
  const response = await hostGet(base, cliClientPath, again);
  if (response.status === 404) throw unsupported();
  // The host is registering its client for another request at this moment: a later run finds it.
  if (response.status === 503)
    throw new CliError(`${base.origin} is setting up bricole login; run it again in a moment.`, {
      code: "failed",
      try: again,
      exit: 1,
    });
  const client = CliClient.safeParse(
    response.ok ? await response.json().catch(() => undefined) : undefined,
  );
  if (!client.success)
    throw new CliError(
      `${base.origin} answered ${response.status} when asked for its CLI client, so BRICOLE_URL may not be your Bricole host.`,
      {
        code: "unexpected-answer",
        try: `curl -sS ${base.origin}${cliClientPath}`,
        exit: 1,
      },
    );
  return client.data.client_id;
}

/**
 * Signs the person in through a browser and stores the sign-in for BRICOLE_URL's host, replacing
 * any earlier one there. Prints the address to open on stderr, waits up to `waitMs` for the
 * browser or the address handed back, and returns stdout's one line.
 */
export async function login(json: boolean, again: string, waitMs = loginWaitMs): Promise<string> {
  const base = hostFromEnvironment();
  requireHttps(base, "sign-in");
  const origin = base.origin;
  // A .env naming BRICOLE_TOKEN stops this command too, so `active` is never said of a token no
  // command would use.
  await refuseTokenInEnvFile();
  // A store that would be refused after the consent is refused before it, so no grant is made
  // that nothing on this computer could keep.
  await readStore(signInStorePath());
  const clientId = await cliClientOf(base, again);
  const server = await authorizationServerOf(
    origin,
    (why) =>
      new CliError(`${origin} could not start the sign-in: ${why}.`, {
        code: "failed",
        try: `${program} login`,
        exit: 1,
      }),
    (error) => unreachable(base, [error], again),
  );
  const scopes = [...Scope.options];
  const state = base64url(randomBytes(32));
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const listener = callbackListener(origin, state);
  let stopReading: (() => void) | undefined;
  try {
    const authorize = new URL(server.authorization_endpoint);
    for (const [key, value] of Object.entries({
      response_type: "code",
      client_id: clientId,
      redirect_uri: listener.redirectUri,
      scope: scopes.join(" "),
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: apiResource(origin),
    }))
      authorize.searchParams.set(key, value);
    const pasting = foregroundOfTerminal();
    // Printed as written: it holds no secret, and masking would hide the PKCE challenge.
    console.error(
      `To sign in to ${origin}, open ${authorize.href} in a browser; on another computer, the browser ends on an address beginning http://127.0.0.1 that does not load: ${pasting ? "paste that address here, or pipe it" : "pipe that address"} to ${program} login --finish.`,
    );
    openInBrowser(authorize.href);
    stopReading = readPasted(listener, pasting);

    let timer: Timer | undefined;
    const callback = await Promise.race([
      listener.result,
      new Promise<undefined>((resolve) => (timer = setTimeout(resolve, waitMs))),
    ]).finally(() => {
      clearTimeout(timer);
      // The wait is over: a line pasted from here on is not read, and nothing holds the run open.
      stopReading?.();
    });
    if (callback === undefined)
      throw new CliError(
        `No sign-in came back within ${Math.round(waitMs / 60_000)} minutes; a browser on another computer ends on an address beginning http://127.0.0.1 that does not load, and the next sign-in's own line says where to hand that address.`,
        { code: "login-timeout", try: `${program} login`, exit: 1 },
      );
    if (callback.kind === "denied")
      throw new CliError(`The sign-in to ${origin} was denied in the browser.`, {
        code: "login-denied",
        try: null,
        exit: 1,
      });
    if (callback.kind === "error")
      throw new CliError(
        `The sign-in to ${origin} did not complete: the host answered ${shown(callback.error)}.`,
        { code: "failed", try: `${program} login`, exit: 1 },
      );

    let response: Response;
    try {
      response = await tokenRequest(server.token_endpoint, {
        grant_type: "authorization_code",
        code: callback.code,
        redirect_uri: listener.redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: apiResource(origin),
      });
    } catch (error) {
      throw unreachable(base, [error], again);
    }
    const body: unknown = await response.json().catch(() => undefined);
    const answer = TokenAnswer.safeParse(body);
    if (!response.ok || !answer.success) {
      const code = (body as { error?: unknown } | undefined)?.error;
      throw new CliError(
        `${origin} did not complete the sign-in${typeof code === "string" ? `: it answered ${shown(code)}` : ""}.`,
        { code: "failed", try: `${program} login`, exit: 1 },
      );
    }
    const entry = entryFrom(answer.data, { clientId, scopes });
    await storeSignIn(signInStorePath(), origin, entry, again);
    const active = !tokenExported();
    const connections = `${origin}/connections`;
    return json
      ? JSON.stringify({
          host: origin,
          scopes: entry.scopes,
          connections,
          active,
        })
      : `Signed in to ${origin}; disconnect it at ${connections}.${active ? "" : " BRICOLE_TOKEN is set and is used first."}`;
  } finally {
    stopReading?.();
    await listener.stop();
  }
}

/** The longest line `login --finish` reads, far past any address the browser ends on. */
const pastedLimit = 8_192;

const tooLong = () =>
  usageError(
    `The first line on stdin runs past ${pastedLimit.toLocaleString("en-US")} characters, longer than any address the browser ends on, so nothing was sent.`,
    `${program} login --help`,
  );

/** A whole line read for the address, trimmed, refused when it runs past the limit. */
function completeLine(line: string): string {
  if (line.length > pastedLimit) throw tooLong();
  return line.trim();
}

/**
 * The first line on stdin that is not empty, trimmed, or "" when stdin ends without one. A line
 * counts once a newline or the end of input completes it, so a pipe that is still open is never
 * acted on in part; one past `pastedLimit` is refused whole.
 */
async function firstLine(): Promise<string> {
  const reader = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const lines = text.split("\n");
      const tail = lines.pop() ?? "";
      const line = lines.find((part) => part.trim() !== "");
      if (line !== undefined) return completeLine(line);
      if (tail.length > pastedLimit) throw tooLong();
      const chunk = await reader.read();
      if (chunk.done) return completeLine(tail + decoder.decode());
      text = tail + decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const notWaiting = (port: number) =>
  new CliError(
    `No bricole login is waiting at 127.0.0.1:${port}: the one that printed this sign-in's address has finished or stopped, so start a new one and hand it the address its browser ends on.`,
    { code: "login-not-waiting", try: `${program} login`, exit: 1 },
  );

/**
 * `login --finish`: reads the address the browser ended on from stdin and requests it here, so the
 * login waiting on this computer takes it as if the browser had reached it. The request goes
 * straight to 127.0.0.1, never through a proxy, and never follows a redirect; the address, which
 * holds the code, is never printed.
 */
export async function finishLogin(json: boolean): Promise<string> {
  const text = await firstLine();
  if (text === "")
    throw usageError(
      "No address came on stdin: it takes the one the browser ended on, as one line beginning http://127.0.0.1.",
      `${program} login --help`,
    );
  const handed = callbackAddress(text);
  if (handed === undefined)
    throw usageError(
      "That is not the address the browser ended on: it begins http://127.0.0.1, then a port and /callback?.",
      `${program} login --help`,
    );
  const { address, port } = handed;
  let response: Response;
  try {
    response = await quietFetch(address, {
      redirect: "manual",
      proxy: false,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw notWaiting(port);
  }
  const outcome = response.headers.get(outcomeHeader);
  await response.body?.cancel().catch(() => {});
  if (outcome === "signed-in")
    return json
      ? JSON.stringify({ taken: true })
      : `The bricole login waiting at 127.0.0.1:${port} took the address; it prints whether you are signed in.`;
  if (outcome === "denied")
    throw new CliError(
      "The sign-in was denied in the browser, so the waiting bricole login has stopped.",
      { code: "login-denied", try: null, exit: 1 },
    );
  if (outcome === "failed")
    throw new CliError(
      "The sign-in did not complete in the browser, so the waiting bricole login has stopped and says what the host answered.",
      { code: "failed", try: `${program} login`, exit: 1 },
    );
  if (outcome === "not-this-sign-in")
    throw new CliError(
      `The bricole login waiting at 127.0.0.1:${port} refused this address: it is not from the sign-in that login started.`,
      { code: "login-not-this-sign-in", try: `${program} login`, exit: 1 },
    );
  throw notWaiting(port);
}
