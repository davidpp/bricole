// `bun run demo [--port <n>]`: a local Bricole to try from a fresh checkout. It writes
// apps/host/.dev.vars from the example when there is none, starts `bun run dev` over HTTPS, makes a
// fictional creator and an agent token for it through the operator routes, and prints how to sign
// in and publish. It stays in the foreground until Ctrl-C. A second run reuses the creator and
// issues another token; earlier ones keep working.
import { randomBytes } from "node:crypto";
import { closeSync, constants, openSync } from "node:fs";
import { link, mkdir, unlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

const root = join(import.meta.dir, "..");
const hostDir = join(root, "apps", "host");
const devVarsPath = join(hostDir, ".dev.vars");
const logPath = join(hostDir, ".wrangler", "demo.log");
const creatorLabel = "Avery Lund";

/** A setup step that failed; its message is the one sentence shown. */
class Failure extends Error {}

function portArgument(): number {
  const args = process.argv.slice(2);
  if (args.length === 0) return 8787;
  const value = args[0] === "--port" ? args[1] : args[0]?.match(/^--port=(.*)$/)?.[1];
  const port = Number(value);
  if (args.length > (args[0] === "--port" ? 2 : 1) || !Number.isInteger(port) || port < 1)
    throw new Failure("Usage: bun run demo [--port <n>]");
  return port;
}

/**
 * The operator token from .dev.vars. When the file is missing this writes it from the example: a
 * private temporary file, fully written, then linked into place, which fails rather than replace a
 * file another run wrote meanwhile; that run's file is then the one read.
 */
async function operatorToken(): Promise<string> {
  const temporary = `${devVarsPath}.${process.pid}.${randomBytes(4).toString("hex")}`;
  const example = await Bun.file(join(hostDir, ".dev.vars.example")).text();
  const fresh = randomBytes(32).toString("hex");
  await writeFile(temporary, example.replace(/^OPERATOR_TOKEN=.*$/m, `OPERATOR_TOKEN=${fresh}`), {
    mode: 0o600,
    flag: "wx",
  });
  try {
    await link(temporary, devVarsPath);
    console.log(`Wrote ${relative(root, devVarsPath)} with a fresh operator token.`);
    return fresh;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  } finally {
    await unlink(temporary);
  }
  const token = (await Bun.file(devVarsPath).text()).match(/^OPERATOR_TOKEN=(.*)$/m)?.[1]?.trim();
  if (token === undefined || token.length < 32)
    throw new Failure(
      `${relative(root, devVarsPath)} has no OPERATOR_TOKEN of 32 characters or more, so the operator routes are off.\n` +
        "Set one with the output of `openssl rand -hex 32`, or delete the file and run bun run demo again.",
    );
  return token;
}

/**
 * Fails when anything listens on `port` on either loopback address. Wrangler listens on both, and
 * a stranger on either would answer for `localhost` instead of this host.
 */
function ensurePortFree(port: number): void {
  for (const hostname of ["127.0.0.1", "::1"])
    try {
      Bun.listen({ hostname, port, socket: { data() {} } }).stop(true);
    } catch {
      throw new Failure(
        `Port ${port} is in use on ${hostname}. Stop what runs there, or pass another: bun run demo --port 8790`,
      );
    }
}

/** A bounded fetch to the local host, whose certificate is Wrangler's self-signed one. */
function local(url: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<Response> {
  return fetch(url, {
    ...init,
    tls: { rejectUnauthorized: false },
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function logTail(): Promise<string> {
  const log = await Bun.file(logPath)
    .text()
    .catch(() => "");
  return log.split("\n").slice(-30).join("\n");
}

let host: Bun.Subprocess | undefined;
let stopping = false;

/** Stops the host's whole process group and waits for it. */
async function stopHost(): Promise<void> {
  if (host === undefined) return;
  try {
    process.kill(-host.pid, "SIGTERM");
  } catch {}
  await host.exited;
}

for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, async () => {
    stopping = true;
    await stopHost();
    process.exit(0);
  });

/** Starts the host and makes the creator and its token; the host keeps running on success. */
async function setUp(): Promise<{ url: string; creator: string; agentToken: string }> {
  const port = portArgument();
  const url = `https://localhost:${port}`;
  // Wrangler listens on both loopback addresses, both free at start; the checks use the IPv4 one.
  const direct = `https://127.0.0.1:${port}`;
  const operatorSecret = await operatorToken();
  ensurePortFree(port);

  await mkdir(join(hostDir, ".wrangler"), { recursive: true });
  console.log(`Starting Bricole at ${url}. Wrangler's output goes to ${relative(root, logPath)}.`);
  const log = openSync(logPath, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, 0o600);
  host = Bun.spawn(
    [
      "bun",
      "run",
      "dev",
      "--port",
      String(port),
      "--local-protocol",
      "https",
      "--show-interactive-dev-session=false",
      // Artifact origins are art-<26>.<APPS_DOMAIN>; .dev.vars names port 8787.
      ...(port === 8787 ? [] : ["--var", `APPS_DOMAIN:localhost:${port}`]),
    ],
    {
      cwd: root,
      stdout: log,
      stderr: log,
      // Its own process group: `bun run dev` chains commands, so only the group reaches workerd.
      detached: true,
    },
  );
  closeSync(log);

  const deadline = Date.now() + 120_000;
  for (;;) {
    const healthy = await local(`${direct}/healthz`, {}, 2_000).then(
      (response) => response.ok,
      () => false,
    );
    if (healthy) break;
    if (host.exitCode !== null) throw new Failure("The local host stopped before it answered.");
    if (Date.now() > deadline)
      throw new Failure(`The local host did not answer ${url}/healthz within two minutes.`);
    await Bun.sleep(500);
  }

  /** An operator route's JSON answer. */
  async function operator(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const response = await local(`${direct}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${operatorSecret}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }).catch((error: Error) => {
      throw new Failure(`${method} ${path} failed: ${error.message}`);
    });
    const answer: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const said = (answer as { message?: unknown } | undefined)?.message;
      throw new Failure(`${method} ${path} answered ${response.status}: ${String(said ?? "")}`);
    }
    return answer;
  }

  type Actor = { id: string; label: string; hostRole: string; disabledAt: string | null };
  const listed = (await operator("GET", "/admin/actors")) as { actors?: Actor[] } | undefined;
  if (!Array.isArray(listed?.actors)) throw new Failure("/admin/actors answered no actor list.");
  const creator =
    listed.actors.find(
      (actor) =>
        actor.label === creatorLabel && actor.hostRole === "creator" && actor.disabledAt === null,
    )?.id ??
    (
      (await operator("POST", "/admin/actors", { label: creatorLabel, canCreate: true })) as
        | { actor?: Actor }
        | undefined
    )?.actor?.id;
  if (typeof creator !== "string") throw new Failure("/admin/actors answered no actor ID.");
  const issued = (await operator("POST", `/admin/actors/${creator}/tokens`, {})) as
    | { token?: unknown }
    | undefined;
  if (typeof issued?.token !== "string") throw new Failure("/admin answered no token.");
  return { url, creator, agentToken: issued.token };
}

let ready: Awaited<ReturnType<typeof setUp>>;
try {
  ready = await setUp();
} catch (error) {
  if (stopping) await new Promise(() => {});
  await stopHost();
  const message = error instanceof Failure ? error.message : String(error);
  console.error(host === undefined ? message : `${message}\n${await logTail()}`);
  process.exit(1);
}

// The token is the reader's own, for a local host with fictional data; like `bun run admin token`,
// it is shown once and written nowhere, so an agent running this can read it from the output.
console.log(`
Bricole is running at ${ready.url}. Press Ctrl-C to stop it.

Sign in as ${creatorLabel}, a fictional creator, in a browser that accepts the self-signed certificate:

  ${ready.url}/auth/dev?actor=${ready.creator}&next=/

Point the bricole CLI or an agent at it from another shell:

  export BRICOLE_URL=${ready.url}
  export BRICOLE_TOKEN=${ready.agentToken}
  export NODE_TLS_REJECT_UNAUTHORIZED=0   # the local certificate is self-signed
`);

await host!.exited;
if (!stopping) {
  console.error(`The local host stopped.\n${await logTail()}`);
  process.exit(1);
}
