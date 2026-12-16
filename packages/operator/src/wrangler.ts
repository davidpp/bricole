// The pinned Wrangler: the one this package resolves from bun.lock, never a global install
// (`bunx --no-install wrangler` at the repository root found a global 4.152.0).
import { existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawn } from "./process";
import { maskedPath, program, pasted, shown, usageError } from "./program";

const packageDir = join(import.meta.dir, "..");

export function wranglerBin(): string {
  const manifest = Bun.resolveSync("wrangler/package.json", packageDir);
  return join(dirname(manifest), "bin", "wrangler.js");
}

/**
 * The environment every Wrangler call runs in: the file's account as CLOUDFLARE_ACCOUNT_ID. An
 * inherited value naming another account is refused rather than overridden, since it says the
 * shell meant a different account. A non-empty process variable wins over a `.env` file in
 * Wrangler 4.162.0 (its dotenv-expand keeps the process value), so a `.env` cannot override it.
 */
export function wranglerEnv(
  account: string,
  base: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const inherited = base["CLOUDFLARE_ACCOUNT_ID"];
  if (inherited !== undefined && inherited !== "" && inherited.toLowerCase() !== account)
    throw usageError(
      `CLOUDFLARE_ACCOUNT_ID in this shell names ${inherited}, another account than the file's ${account}; unset it, since the file chooses the account.`,
      "unset CLOUDFLARE_ACCOUNT_ID",
    );
  return { ...base, CLOUDFLARE_ACCOUNT_ID: account };
}

/** The value of `--name value` or `--name=value`, for any of `names`, when the arguments hold one. */
function option(args: readonly string[], names: readonly string[]): string | undefined {
  for (const [i, arg] of args.entries())
    for (const name of names) {
      if (arg === name) return args[i + 1];
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
    }
  return undefined;
}

function findUp(start: string, name: string): string | undefined {
  for (let dir = start; ; dir = dirname(dir)) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * Every Wrangler configuration file these arguments can make Wrangler 4.162.0 read: the one
 * `-c`/`--config` names, or else the first `wrangler.json`, `wrangler.jsonc` or `wrangler.toml`
 * found upward from `--cwd` (or the working directory), and the file a `.wrangler/deploy/
 * config.json` found upward redirects to (its `findWranglerConfig`).
 */
export async function wranglerConfigs(args: readonly string[], cwd: string): Promise<string[]> {
  const start = resolve(cwd, option(args, ["--cwd"]) ?? ".");
  const named = option(args, ["-c", "--config"]);
  if (named !== undefined) return [resolve(start, named)];
  // `wrangler deploy <script>` searches from the script's folder instead; any argument naming a
  // file is treated as a possible script, which can only add files to check.
  const scripts = args
    .filter((arg) => !arg.startsWith("-"))
    .map((arg) => resolve(start, arg))
    .filter((path) => existsSync(path) && statSync(path).isFile())
    .map(dirname);
  const found: string[] = [];
  for (const from of [start, ...scripts]) {
    const own = ["wrangler.json", "wrangler.jsonc", "wrangler.toml"]
      .map((name) => findUp(from, name))
      .find((path) => path !== undefined);
    if (own !== undefined) found.push(own);
    const redirect = findUp(from, join(".wrangler", "deploy", "config.json"));
    if (redirect !== undefined) {
      const target = (Bun.JSONC.parse(await Bun.file(redirect).text()) as { configPath?: unknown })
        .configPath;
      if (typeof target === "string") found.push(resolve(dirname(redirect), target));
    }
  }
  return [...new Set(found)];
}

/** Each `account_id` a Wrangler configuration sets, at the top and in every environment. */
async function accountIds(path: string): Promise<string[]> {
  const text = await Bun.file(path).text();
  const parsed = (path.endsWith(".toml") ? Bun.TOML.parse(text) : Bun.JSONC.parse(text)) as {
    account_id?: unknown;
    env?: Record<string, { account_id?: unknown }>;
  };
  return [parsed, ...Object.values(parsed.env ?? {})]
    .map((section) => section.account_id)
    .filter((id): id is string => typeof id === "string");
}

/**
 * Refuses every way the pass-through's arguments could select another account than the file's.
 * Wrangler 4.162.0's `getActiveAccountId` takes, in order: a `--temporary` preview account, the
 * configuration's `account_id`, CLOUDFLARE_ACCOUNT_ID, then a cached selection. The first two are
 * refused here when they differ, the third is set by wranglerEnv, and so the fourth never runs.
 */
export async function assertPinned(
  args: readonly string[],
  cwd: string,
  account: string,
  /** The pass-through as the reader typed it, through `--`, for the command a refusal suggests. */
  passThrough = `${program} wrangler --`,
): Promise<void> {
  if (args.some((arg) => arg === "--temporary" || arg.startsWith("--temporary=")))
    throw usageError(
      "--temporary selects a preview account rather than the file's, so the pass-through refuses it.",
      `${passThrough} ${args
        .filter((arg) => arg !== "--temporary" && !arg.startsWith("--temporary="))
        .map((arg) => pasted(arg))
        .join(" ")}`,
    );
  // A file `-c` names is shown from the name as typed, since resolving it can hide a URL's shape.
  const named = option(args, ["-c", "--config"]);
  const hidden = named !== undefined && maskedPath(named);
  for (const path of await wranglerConfigs(args, cwd)) {
    if (!existsSync(path)) continue;
    const other = (await accountIds(path)).find((id) => id.toLowerCase() !== account);
    if (other !== undefined)
      throw usageError(
        `${hidden ? "The Wrangler configuration -c names" : shown(path)} sets account_id ${other}, which Wrangler would use before the file's ${account}; name a Wrangler configuration without it, or with the same account, with -c after "--".`,
      );
  }
}

export type RunOptions = {
  readonly account?: string;
  readonly cwd?: string;
  readonly quiet?: boolean;
  /** For `check`: no telemetry, and no banner, whose update check asks the npm registry. */
  readonly local?: boolean;
};

/** Runs Wrangler and answers its exit code, with its output when `quiet`. */
export async function runWrangler(
  args: readonly string[],
  options: RunOptions = {},
): Promise<{ code: number; output: string }> {
  const env = options.account === undefined ? { ...process.env } : wranglerEnv(options.account);
  // spawn strips secret names in every mode: `login` and the pass-through need none, and a secret
  // is entered through stdin (`secret put`), which stays inherited.
  const child = spawn([wranglerBin(), ...args], {
    cwd: options.cwd ?? process.cwd(),
    env:
      options.local === true
        ? { ...env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" }
        : env,
    stdin: "inherit",
    stdout: options.quiet === true ? "pipe" : "inherit",
    stderr: options.quiet === true ? "pipe" : "inherit",
  });
  const output =
    options.quiet === true
      ? (
          await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
        ).join("")
      : "";
  return { code: await child.exited, output };
}
