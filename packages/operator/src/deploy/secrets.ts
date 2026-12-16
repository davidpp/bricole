// Secret values on their way to a first deploy. A Worker that does not exist cannot
// take `wrangler secret put`, so they travel with `wrangler deploy --secrets-file`: a JSON file in a
// fresh private folder under the system temp folder, deleted when the deploy returns. Values never
// go in arguments, and only OPERATOR_TOKEN and SETUP_CODE are ever printed, by the caller, once.
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config";
import type { Plan, SecretUpload, Step } from "./plan";

export const secretsPrefix = "bricole-operator-secrets-";

/** 32 random bytes as base64url: 43 characters, within the host's 32 to 1,024. */
export const generateSecret = () => randomBytes(32).toString("base64url");

/**
 * Runs `use` with the path of a private file holding `values` as JSON, and deletes its folder
 * afterwards, whether `use` returns or throws. JSON, never dotenv: Wrangler expands `$VAR` in a
 * dotenv file and lets the process environment override it, and reads a JSON file as written.
 * The folder's name carries this process's ID, so a sweep can tell a live run's folder.
 */
export async function withSecretsFile<T>(
  values: Readonly<Record<string, string>>,
  use: (path: string) => Promise<T>,
  parent: string = tmpdir(),
): Promise<T> {
  // mkdtemp creates the folder with mode 0700.
  const dir = await mkdtemp(join(parent, `${secretsPrefix}${process.pid}-`));
  try {
    const path = join(dir, "secrets.json");
    await writeFile(path, JSON.stringify(values), { mode: 0o600, flag: "wx" });
    return await use(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else.
    return (error as { code?: string }).code !== "ESRCH";
  }
}

/**
 * Deletes the folders a killed run left behind and answers their names. A folder whose process
 * is still running belongs to a live run and is left alone, as is one whose name carries no ID.
 */
export async function sweepFolders(parent: string, prefix: string): Promise<string[]> {
  const left = (await readdir(parent, { withFileTypes: true })).filter((entry) => {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) return false;
    const pid = Number(/^(\d+)-/.exec(entry.name.slice(prefix.length))?.[1]);
    return Number.isInteger(pid) && pid > 0 && !alive(pid);
  });
  await Promise.all(
    left.map((entry) => rm(join(parent, entry.name), { recursive: true, force: true })),
  );
  return left.map((entry) => entry.name);
}

type Deploy = Extract<Step, { kind: "deploy" }>;

/**
 * Each deploy step's secret values, by the Worker's role: generated ones made here, once each,
 * file ones read from the config, operator-supplied ones from `env`.
 */
export function resolveSecrets(
  plan: Plan,
  config: Config,
  env: Readonly<Record<string, string | undefined>>,
  generate: () => string = generateSecret,
): Map<Deploy["role"], Record<string, string>> {
  const valueOf = (upload: SecretUpload): string => {
    switch (upload.need.from) {
      case "generated":
        return generate();
      case "file":
        return upload.need.value(config);
      case "environment": {
        const value = env[upload.name] ?? "";
        if (value === "") throw new Error(`${upload.name} is no longer set in this shell.`);
        return value;
      }
    }
  };
  const deploys = plan.steps.filter((s): s is Deploy => s.kind === "deploy");
  return new Map(
    deploys.map((s) => [s.role, Object.fromEntries(s.secrets.map((u) => [u.name, valueOf(u)]))]),
  );
}

/**
 * The only lines that ever show a secret: the operator token once, and
 * the setup code on its own line, apart from the /setup URL, which never carries it.
 */
export function announce(host: Readonly<Record<string, string>>, hostname: string): string[] {
  const lines: string[] = [];
  const token = host["OPERATOR_TOKEN"];
  const code = host["SETUP_CODE"];
  if (token !== undefined) lines.push(`OPERATOR_TOKEN (shown once, keep it): ${token}`);
  if (code !== undefined)
    lines.push(
      `Claim the host as its first admin: https://${hostname}/setup`,
      `Setup code: ${code}`,
    );
  return lines;
}
