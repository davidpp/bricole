// A local Bricole host of the captures' own, as tools/proof.ts starts one: `wrangler dev` over
// HTTPS on a free port and a fresh state folder, with throwaway settings passed in its environment
// only (CLOUDFLARE_INCLUDE_PROCESS_ENV) and `--env-file /dev/null`, so a developer's .dev.vars and
// local state are never read or touched. It runs in its own process group, which `stop` ends.
import { join } from "node:path";

export type Host = {
  readonly url: string;
  readonly port: number;
  /** Stops the host's process group; answers whether every process in it has exited. */
  readonly stop: () => Promise<boolean>;
};

/** A fetch to this run's host, whose certificate is self-signed for localhost. */
export function local(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, tls: { rejectUnauthorized: false } });
}

export async function freePort(): Promise<number> {
  const listener = Bun.listen({ hostname: "localhost", port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The variables a child needs to find bun and its home; nothing else of this shell reaches it. */
export function baseEnv(): Record<string, string> {
  const kept = ["PATH", "HOME", "TMPDIR", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL"];
  return Object.fromEntries(
    kept.flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

export async function run(command: string[], cwd: string, env?: Record<string, string>) {
  const child = Bun.spawn(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0)
    throw new Error(`${command.join(" ")} failed in ${cwd}.\n${stdout}${stderr}`.trimEnd());
  return stdout;
}

export async function startHost(
  root: string,
  work: string,
  operatorToken: string,
  started: (stop: () => Promise<boolean>) => void,
): Promise<Host> {
  await run(["bun", "run", "--filter", "@bricole/shell", "build"], root);
  const port = await freePort();
  const logFile = join(work, "wrangler.log");
  const child = Bun.spawn(
    [
      "bun",
      "run",
      "dev",
      "--port",
      String(port),
      "--persist-to",
      join(work, "state"),
      "--env-file",
      "/dev/null",
      "--local-protocol",
      "https",
      "--show-interactive-dev-session=false",
    ],
    {
      cwd: join(root, "apps/host"),
      stdout: Bun.file(logFile),
      stderr: Bun.file(logFile),
      env: {
        ...baseEnv(),
        CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
        OPERATOR_TOKEN: operatorToken,
        APPS_DOMAIN: `localhost:${port}`,
        HOST_DOMAIN: "",
        DEV_SIGNIN: "1",
        TOOL_PROBE: "off",
        ACCESS_TEAM_DOMAIN: "",
        ACCESS_AUD: "",
      },
      detached: true,
    },
  );
  const stop = async () => {
    for (const [signal, patience] of [
      ["SIGTERM", 10_000],
      ["SIGKILL", 5_000],
    ] as const) {
      if (!groupAlive(child.pid)) return true;
      try {
        process.kill(-child.pid, signal);
      } catch {
        return !groupAlive(child.pid);
      }
      for (let waited = 0; waited < patience && groupAlive(child.pid); waited += 100)
        await Bun.sleep(100);
    }
    return !groupAlive(child.pid);
  };
  started(stop);
  const url = `https://localhost:${port}`;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && child.exitCode === null) {
    const healthy = await local(`${url}/healthz`).then(
      (r) => r.ok,
      () => false,
    );
    if (healthy) return { url, port, stop };
    await Bun.sleep(500);
  }
  const log = await Bun.file(logFile)
    .text()
    .catch(() => "");
  const why =
    child.exitCode === null
      ? " within 90 seconds"
      : `, and wrangler exited with code ${child.exitCode}`;
  throw new Error(
    `The host did not answer /healthz on port ${port}${why}.\n${log.split("\n").slice(-30).join("\n")}`,
  );
}
