// `check`: everything the installer does before it touches the account. It validates the file,
// builds what Wrangler bundles when it runs from a checkout (an installed package carries the
// release prebuilt), writes the generated configurations beside the file, dry-runs each and
// prints the plan and the manual steps. Nothing here reads or writes the Cloudflare account.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { identityWorker, type Config } from "./config";
import { diff, formatDiff } from "./diff";
import { readOperatorFile } from "./file";
import { generateHost, generateIdentity, relocate, type Wrangler } from "./generate";
import { formatLimit, policy, resolveLimits, type PolicyLimit } from "./limits.generated";
import { spawn } from "./process";
import { configFlag, program, shown, usageError } from "./program";
import { fromCheckout, requireRelease, workFolder, type Release } from "./release";
import { runWrangler } from "./wrangler";

const root = join(import.meta.dir, "..", "..", "..");

export { fromCheckout };

/** The pass-through as the reader types it, up to and including `--`. */
export const passThrough = (file: string) => `${program} wrangler${configFlag(file)} --`;

export async function readJsonc(path: string): Promise<Wrangler> {
  const parsed: unknown = Bun.JSONC.parse(await Bun.file(path).text());
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new Error(`${path} does not hold a JSON object.`);
  return parsed as Wrangler;
}

async function run(command: string[], cwd: string): Promise<void> {
  const child = spawn(command, { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if ((await child.exited) !== 0) throw new Error(`${command.join(" ")} failed:\n${out}${err}`);
}

/** The shell's assets and the facet wrapper, which the host's Wrangler configuration bundles. */
async function build(): Promise<void> {
  await run(["bun", "run", "--filter", "@bricole/shell", "build"], root);
  await run(["bun", "run", "--filter", "@bricole/host", "build:wrapper"], root);
}

type Generated = { readonly config: Wrangler; readonly path: string };

/** Writes one generated configuration into `dir`, its paths rewritten to hold from there. */
async function write(config: Wrangler, fromDir: string, dir: string): Promise<Generated> {
  const path = join(dir, `${String(config["name"])}.json`);
  const relocated = relocate(config, fromDir, dir);
  await mkdir(dir, { recursive: true });
  await Bun.write(path, `${JSON.stringify(relocated, null, 2)}\n`);
  return { config: relocated, path };
}

const indent = (text: string) =>
  text
    .trimEnd()
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");

function plan(config: Config, host: Generated, identity: Generated | undefined): string {
  const worker = identityWorker(config);
  const routes = (host.config["routes"] as Wrangler[]).map((r) =>
    r["custom_domain"] === true
      ? `${String(r["pattern"])} (Custom Domain)`
      : `${String(r["pattern"])} (zone route)`,
  );
  const objects =
    config.legacyMigrations === undefined
      ? `exports: ${Object.keys(host.config["exports"] as Wrangler).join(", ")}`
      : `legacyMigrations passed through (${config.legacyMigrations.length} tags)`;
  const lines = [
    "Plan",
    ...(identity === undefined
      ? []
      : [
          `  ${String(identity.config["name"])} (identity Worker, deployed first): ${shown(identity.path)}`,
          `    D1 DB: ${worker?.service.database ?? "no ID yet (a new installation)"}`,
          `    sender: ${config.identity.email?.from ?? "none (no invitation mail)"}`,
          `    secrets required: ${(identity.config["secrets"] as { required: string[] }).required.join(", ")}`,
          ...(worker?.oidc === undefined
            ? []
            : [
                `    ${worker.oidc.clientSecret.secret}: yours, never generated; deploy reads it from the shell's environment under that name on the deploy that first needs it`,
              ]),
        ]),
    `  ${config.worker} (host): ${shown(host.path)}`,
    `    sign-in: ${config.identity.provider}${config.tenancy?.google ? " and managed Google" : ""}`,
    ...(config.tenancy?.organization
      ? [
          `    organization sign-in: ${config.tenancy.organization.issuer} through the existing Worker ${config.tenancy.organization.worker} (bound, never deployed here)`,
        ]
      : []),
    ...(config.tenancy?.promotion
      ? [`    managed sign-in: Access; control: control.${config.tenancy.domain}`]
      : []),
    `    routes: ${routes.join(", ")}`,
    `    OAUTH_KV: ${config.resources?.oauthKv ?? "no ID yet (a new installation)"}`,
    `    Durable Objects: ${objects}`,
    `    secrets required: ${(host.config["secrets"] as { required: string[] }).required.join(", ")}`,
    config.tenancy !== undefined
      ? "    usage: not available for managed hosts"
      : config.analytics === undefined
        ? "    usage: not set up (add an analytics block to show the admin Usage page)"
        : `    usage: ${config.analytics.token.secret} is yours, a read-only Account Analytics token; deploy reads it from the shell's environment under that name on the deploy that first needs it`,
  ];
  return lines.join("\n");
}

/** Every policy limit's effective value, one line each, the ones the file sets marked. */
export function describeLimits(config: Config): string {
  const resolved = resolveLimits(config.limits);
  // The parse already ran resolveLimits on the same block; a refusal here is a bug.
  if (!resolved.ok) throw new Error("limits passed the parse but not resolveLimits.");
  const effective = resolved.limits as unknown as Record<string, Record<string, number>>;
  const given = (config.limits ?? {}) as Record<string, Record<string, number> | undefined>;
  const lines = (Object.entries(policy) as [string, Record<string, PolicyLimit>][]).flatMap(
    ([group, keys]) =>
      Object.entries(keys).map(([key, limit]) => {
        const value = formatLimit(effective[group]![key]!, limit.unit);
        return given[group]?.[key] === undefined
          ? `  ${group}.${key} ${value} (default)`
          : `  ${group}.${key} ${value} (set; default ${formatLimit(limit.default, limit.unit)})`;
      }),
  );
  const count = Object.values(given).reduce((n, keys) => n + Object.keys(keys ?? {}).length, 0);
  return [`Limits (${count === 0 ? "all defaults" : `${count} set in the file`})`, ...lines].join(
    "\n",
  );
}

/** Which release the run uses, and where it lives. */
export const describeRelease = (release: Release) =>
  release.manifest === undefined
    ? `Release: this checkout (${shown(root)}), built from its working tree.`
    : `Release: ${release.manifest.tag} (${release.manifest.commit}), the bundle in ${shown(dirname(release.hostDir))}.`;

/** Whether a manual step runs the pinned Wrangler against the account, which needs `login` first. */
export const setupUsesWrangler = (config: Config) => config.identity.email?.from !== undefined;

/** What no command can do for the operator: DNS, the sender domain, the Access application, the OIDC client. */
export function manualSteps(config: Config, file: string): string[] {
  const { apps, host } = config.domains;
  const { tenancy } = config;
  const zones = tenancy?.promotion
    ? [apps, tenancy.domain, tenancy.promotion.apps]
    : tenancy
      ? [tenancy.domain, apps]
      : [apps];
  const steps = [...new Set(zones)].map(
    (zone) => `In ${zone}'s DNS, add a proxied AAAA record * → 100:: unless one exists.`,
  );
  const from = config.identity.email?.from;
  if (tenancy?.trustedApps)
    steps.push(
      "Only run trusted apps on a zone shared with sign-in. Sibling origins can set parent-domain cookies. Use a separate registered domain for untrusted apps.",
    );
  if (from !== undefined)
    steps.push(
      `Enable Email Sending for the sender's domain: ${passThrough(file)} email sending enable ${from.slice(from.indexOf("@") + 1)}`,
    );
  if (config.identity.provider === "access")
    steps.push(
      tenancy?.promotion
        ? `Keep the existing Access application on ${host}/auth/access only, with the team domain and AUD tag in identity.access.`
        : `Create a Cloudflare Access application on ${tenancy ? `*.${tenancy.domain}` : host}/auth/access only, with the team domain and AUD tag in identity.access.`,
    );
  if (tenancy?.promotion)
    steps.push(
      `Create a separate Cloudflare Access application on *${tenancy.domain === apps ? tenancy.slugSuffix : ""}.${tenancy.domain}/auth/access only, with the team domain and AUD tag in tenancy.promotion.access. Leave the original host's sign-in unchanged.`,
      "After promotion, editing the Access settings in this file does not rotate either pair of deployed secrets.",
    );
  if (tenancy?.organization)
    steps.push(
      `Deploy the private identity adapter ${tenancy.organization.worker} for ${tenancy.organization.issuer} in this account first, with no public route or workers.dev address. This command only binds it.`,
    );
  const worker = identityWorker(config);
  if (worker?.oidc !== undefined)
    steps.push(
      `At ${worker.oidc.issuer}, register a client for ${worker.oidc.clientId} with the redirect URI https://${worker.host}/auth/oidc/callback/oidc and the scopes openid email, then export its secret as ${worker.oidc.clientSecret.secret} in the shell that runs deploy.`,
    );
  return steps;
}

/** `next` prints the command to run after a passing check; deploy, which runs check first, has none. */
export async function check(
  file: string,
  against: string | undefined,
  next = true,
): Promise<number> {
  const config = await readOperatorFile(file, "check");
  console.log(
    `${shown(file)} is valid (account ${config.account}, worker ${config.worker}, host ${config.domains.host}).`,
  );
  if (against !== undefined && !existsSync(against))
    throw usageError(
      `No Wrangler file at ${shown(against)}.`,
      `${program} check${configFlag(file)}`,
    );
  const release = await requireRelease([
    "check",
    "--config",
    file,
    ...(against === undefined ? [] : ["--diff", against]),
  ]);

  // Held before anything is written: --diff may name a configuration this run regenerates.
  const current =
    against === undefined
      ? undefined
      : await readJsonc(against).catch(() => {
          throw usageError(
            `${shown(against)} is not a Wrangler JSON or JSONC file holding one object.`,
            `${program} check${configFlag(file)}`,
          );
        });

  console.log(describeRelease(release));
  if (release.from === "checkout") {
    console.error(
      "Building the shell (packages/shell/dist/) and the facet wrapper (apps/host/dist/wrapper/)…",
    );
    await build();
  }

  const folder = await workFolder(file);
  const host = await write(
    generateHost(await readJsonc(join(release.hostDir, "wrangler.jsonc")), config),
    release.hostDir,
    folder,
  );
  const identityConfig = generateIdentity(
    await readJsonc(join(release.identityDir, "wrangler.jsonc")),
    config,
  );
  const identity =
    identityConfig === undefined
      ? undefined
      : await write(identityConfig, release.identityDir, folder);

  let failed = false;
  const outdir = await mkdtemp(join(tmpdir(), "bricole-operator-dry-run-"));
  try {
    for (const generated of [identity, host]) {
      if (generated === undefined) continue;
      const name = String(generated.config["name"]);
      const { code, output } = await runWrangler(
        ["deploy", "--dry-run", "--config", generated.path, "--outdir", join(outdir, name)],
        { account: config.account, cwd: dirname(generated.path), quiet: true, local: true },
      );
      console.error(`Dry run of ${name}: ${code === 0 ? "ok" : `failed (exit ${code})`}`);
      const diagnostics = output
        .split("\n")
        .filter(
          (line) =>
            line.trim() !== "--dry-run: exiting now." &&
            // The bundle's table of its additional modules, one row per stylesheet.
            !/^\s*(?:[┌├│└]|Attaching additional modules:)/.test(line) &&
            !/^\s*⛅.*wrangler .*\(update available\b/i.test(line),
        )
        .join("\n")
        .trim();
      if (diagnostics) console.error(indent(diagnostics));
      if (code !== 0) failed = true;
    }
  } finally {
    await rm(outdir, { recursive: true, force: true });
  }

  console.log(plan(config, host, identity));
  console.log(describeLimits(config));
  console.log("Before deploying:");
  // Signing in leads: a new host's install needs it, and so does any step that runs Wrangler
  // against the account.
  const signInFirst = next && (config.resources === undefined || setupUsesWrangler(config));
  [
    ...(signInFirst ? [`Sign in to Cloudflare: ${program} login`] : []),
    ...manualSteps(config, file),
  ].forEach((step, i) => console.log(`  ${i + 1}. ${step}`));

  if (against !== undefined && current !== undefined) {
    const match =
      [identity, host].find((g) => g !== undefined && g.config["name"] === current["name"]) ?? host;
    console.log(`Difference from ${shown(against)} (current) to ${shown(match.path)} (generated):`);
    console.log(formatDiff(diff(current, dirname(against), match.config, dirname(match.path))));
  }
  if (failed) {
    console.error(
      "Wrangler's dry run failed, so this release cannot deploy that file; its output is above.",
    );
    return 1;
  }
  if (!next) return 0;
  // A file that pins no KV namespace has never been installed, as far as it can tell: after the
  // sign-in and setup above, preview the install, then install, in the order init printed.
  if (config.resources === undefined) {
    console.log("Next, once the setup above is done:");
    console.log(`  ${program} plan --new${configFlag(file)}`);
    console.log(`  ${program} deploy --new --save${configFlag(file)}`);
  } else if (config.tenancy?.promotion)
    console.log(
      `Next: ${program} plan${configFlag(file)} (add --promote for the initial transition only).`,
    );
  else console.log(`Next: ${program} plan${configFlag(file)}`);
  return 0;
}
