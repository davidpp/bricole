import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const source = "apps/host/src/";

const targets = {
  "hosting/registry-object.ts": "export class HostRegistry {}",
  "hosting/registry-store.ts":
    "export type Host = { id: string }; export const provisionHost = () => {};",
};
const registry =
  'export const registry = (env: any) => { const namespace = env.HOST_REGISTRY; return namespace?.get(namespace.idFromName("host-registry")); };' +
  "export const lookupHost = registry; export const toolLabelSuffix = registry;";

const legitimate: Record<string, string> = {
  "hosting/scope.ts":
    'export const directory = (env: any) => env.DIRECTORY.get(env.DIRECTORY.idFromName("scoped"));' +
    'export const artifactObject = (env: any) => env.ARTIFACTS.get(env.ARTIFACTS.idFromName("scoped"));',
  "hosting/registry.ts": registry,
  "hosting/control.ts": 'import { provisionHost } from "./registry-store"; provisionHost();',
  "worker.ts": 'export { HostRegistry } from "./hosting/registry-object";',
  "object/directory/directory-object.ts":
    'export const original = (env: any, id: any) => env.DIRECTORY.idFromName("directory").equals(id);',
  "object/live/index.ts":
    'import { lookupHost, toolLabelSuffix } from "../../hosting/registry"; lookupHost({}); toolLabelSuffix({});',
  "edge/routes/organization.ts":
    'import { registry } from "../../hosting/registry"; import type { Host } from "../../hosting/registry-store";' +
    "export const host: Host | undefined = registry({});",
  "edge/routes/address.test.ts":
    'declare const env: any; env.DIRECTORY.get(env.DIRECTORY.idFromName("fixture"));',
  "edge/other-get.ts": 'export const read = (env: any) => env.OAUTH_KV.get("key");',
};

const invalid: [file: string, text: string, rules: string[]][] = [
  [
    "edge/address.ts",
    'export const open = (env: any) => env.DIRECTORY.idFromName("directory");',
    ["scoped-object-address"],
  ],
  [
    "runtime/alias.ts",
    "export const open = (env: any) => { const { ARTIFACTS } = env; return ARTIFACTS.idFromString('id'); };",
    ["scoped-object-address"],
  ],
  [
    "edge/access.ts",
    "export const open = (c: any, id: any) => [c.env.DIRECTORY.get(id), c.env.ARTIFACTS.get(id)];",
    ["scoped-object-access", "scoped-object-access"],
  ],
  [
    "object/directory/directory-object.ts",
    "export const open = (env: any, id: any) => env.DIRECTORY.get(id);",
    ["scoped-object-access"],
  ],
  [
    "hosting/binding.ts",
    "export const open = (env: any, id: any) => env.HOST_REGISTRY.get(id);",
    ["registry-binding"],
  ],
  [
    "edge/routes/internals.ts",
    'import { provisionHost } from "../../hosting/registry-store"; provisionHost();',
    ["registry-internals"],
  ],
  [
    "object/operations/raw.ts",
    'import { registry } from "../../hosting/registry"; registry({});',
    ["verified-registry-lookup"],
  ],
];

let dir: string;

function run(...cmd: string[]) {
  // A git hook exports GIT_DIR, which would point these commands at the real checkout.
  const env = { HOME: dir, PATH: process.env["PATH"] ?? "", GIT_CONFIG_NOSYSTEM: "1" };
  const result = Bun.spawnSync(cmd, { cwd: dir, env });
  return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
}

const fallow = (...args: string[]) => run(join(root, "node_modules/.bin/fallow"), ...args);

function git(...args: string[]) {
  const result = run("git", ...args);
  expect(result.code, result.err).toBe(0);
  return result.out;
}

/** Commits empty files, then their text, so the branch is clean and its last commit adds the code. */
async function commitBranch(files: Record<string, string>) {
  const all: Record<string, string> = { ...targets, "hosting/registry.ts": registry, ...files };
  const names = Object.keys(all);
  await Bun.write(
    join(dir, "package.json"),
    JSON.stringify({ name: "probe", private: true, main: "main.ts" }),
  );
  // The boundary config discovers its template zones, so it is invalid without a template.
  await Bun.write(join(dir, "templates/fixture/index.ts"), "");
  await Bun.write(
    join(dir, "main.ts"),
    names.map((name) => `import "./${source}${name.replace(/\.ts$/, "")}";`).join("\n"),
  );
  for (const text of [() => "", (name: string) => all[name] ?? ""]) {
    for (const name of names) await Bun.write(join(dir, source, name), text(name));
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "fixture",
    );
  }
  expect(git("status", "--porcelain")).toBe("");
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "bricole-policy-"));
  git("init", "-q");
  await Bun.write(join(dir, ".gitignore"), ".fallow/\n.cache/\nLibrary/\n");
  for (const config of [".fallowrc.json", "fallow.policy.json"])
    await copyFile(join(root, config), join(dir, config));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

test("the owners of an address, their callers and tests may use it", async () => {
  await commitBranch(legitimate);
  const checked = fallow("architecture", "--policy");
  expect(checked.code, checked.out + checked.err).toBe(0);
}, 20_000);

test("each policy refuses its invalid use on a clean committed branch", async () => {
  await commitBranch(Object.fromEntries(invalid.map(([file, text]) => [file, text])));
  expect(fallow("architecture").code).toBe(1);

  const audit = fallow("audit", "--base", "HEAD~1", "--format", "json");
  expect(audit.code, audit.err).toBe(1);
  const found: { path: string; rule_id: string; severity: string; introduced: boolean }[] =
    JSON.parse(audit.out).dead_code.policy_violations;
  expect(found.every((each) => each.severity === "error" && each.introduced)).toBe(true);
  expect(found.map((each) => `${each.path} ${each.rule_id}`).toSorted()).toEqual(
    invalid
      .flatMap(([file, , rules]) => rules.map((rule) => `${source}${file} ${rule}`))
      .toSorted(),
  );

  const policy: { rules: { id: string }[] } = await Bun.file(
    join(root, "fallow.policy.json"),
  ).json();
  expect([...new Set(found.map((each) => each.rule_id))].toSorted()).toEqual(
    policy.rules.map((rule) => rule.id).toSorted(),
  );
}, 20_000);
