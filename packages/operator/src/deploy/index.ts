import { tmpdir } from "node:os";
import { ancestorOfTarget, bundleEffects, rollbackEffects } from "./rollback";
import { mkdir, mkdtemp, readdir, open, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { check, describeRelease, manualSteps, passThrough, readJsonc } from "../check";
import { identityWorker, type Config } from "../config";
import { readOperatorSource } from "../file";
import { prepareSave } from "./save";
import {
  generateHost,
  generateIdentity,
  managedRoutes,
  relocate,
  type Wrangler,
} from "../generate";
import { CliError, shown, version } from "../program";
import { secretNeeds } from "../providers";
import { requireRelease, workFolder, type Release } from "../release";
import { identify as identifyCheckout } from "../release-identity";
import {
  createD1,
  createKv,
  deployWorker,
  migrateD1,
  readAccount,
  type Route,
  type Paths,
} from "./account";
import { writes } from "./calls";
import {
  hasGoogle,
  kvTitle,
  planDeploy,
  refusalConditions,
  senderDomain,
  type Flags,
  type Plan,
  type SecretUpload,
  type Step,
} from "./plan";
import { announce, resolveSecrets, secretsPrefix, sweepFolders } from "./secrets";

export type DeployOptions = Flags & {
  readonly kind: "plan" | "deploy";
  readonly json: boolean;
  readonly verbose: boolean;
  readonly save: boolean;
};

type Configs = { readonly host: Wrangler; readonly identity: Wrangler | undefined };

/** The generated configurations, in memory. */
async function generate(config: Config, release: Release): Promise<Configs> {
  return {
    host: generateHost(await readJsonc(join(release.hostDir, "wrangler.jsonc")), config),
    identity: generateIdentity(
      await readJsonc(join(release.identityDir, "wrangler.jsonc")),
      config,
    ),
  };
}

/** Writes one configuration into `dir`, its paths rewritten to hold from there. */
async function writeInto(config: Wrangler, fromDir: string, dir: string): Promise<string> {
  const path = join(dir, `${String(config["name"])}.json`);
  await mkdir(dir, { recursive: true });
  await Bun.write(path, `${JSON.stringify(relocate(config, fromDir, dir), null, 2)}\n`);
  return path;
}

/** Identify the exact checkout that supplies the deployment. */
async function checkoutRelease() {
  const { head: commit, tag, clean } = identifyCheckout(await version());
  if (!clean)
    throw new Error(
      "The deployable checkout must match a Git commit. Commit or restore local release changes before planning a deployment.",
    );
  return { tag, commit, message: `bricole-operator deploy of ${commit}` };
}

/**
 * The release's tag and commit. A bundle's come from its release.json, never from Git: installed,
 * the package sits in node_modules inside the operator's own repository, whose history is not
 * the release's.
 */
async function identify(release: Release) {
  const { manifest } = release;
  if (manifest === undefined) return checkoutRelease();
  return {
    tag: manifest.tag,
    commit: manifest.commit,
    // The bundle's digest too: two packs of one dirty HEAD share the commit, not the bytes.
    message: `bricole-operator deploy of ${manifest.commit} (release.json ${manifest.digest.slice(0, 16)})`,
  };
}

/** The operator-supplied secrets present in this shell, by name only. */
function supplied(config: Config): Set<string> {
  const names = [
    ...Object.entries(secretNeeds(config, "host")),
    ...Object.entries(secretNeeds(config, "identity")),
  ]
    .filter(([, need]) => need.from === "environment")
    .map(([name]) => name);
  return new Set(names.filter((name) => (process.env[name] ?? "") !== ""));
}

const command = (args: readonly string[]) =>
  `wrangler ${args.map((arg) => (/[\s"]/.test(arg) ? JSON.stringify(arg) : arg)).join(" ")}`;

function describeSecret(upload: SecretUpload): string {
  const source =
    upload.need.from === "generated"
      ? "generated, 32 random bytes"
      : upload.need.from === "file"
        ? "from the file"
        : "from this shell's environment";
  return `${upload.name} (${source}; ${upload.reason})`;
}

/** Promotion leaves the original OAuth issuer in place, separate from the control origin. */
function healthUrls(config: Config): string[] {
  const identity = identityWorker(config);
  const hosts = [config.domains.host];
  if (config.tenancy?.promotion) hosts.push("control." + config.tenancy.domain);
  if (identity?.binding === "GOOGLE_IDENTITY") hosts.push(identity.host);
  return hosts.map((host) => `https://${host}/healthz`);
}

/** The plan's steps, each with the Wrangler call that makes it. */
export function describeSteps(
  plan: Plan,
  config: Config,
  paths: Paths,
  tag: string,
  message: string,
): string[] {
  const lines: string[] = [];
  const printsSecrets = plan.steps.some(
    (s) =>
      s.kind === "deploy" &&
      s.role === "host" &&
      s.secrets.some((u) => u.need.from === "generated"),
  );
  let n = 0;
  const step = (text: string, args?: readonly string[]) => {
    lines.push(`  ${++n}. ${text}`);
    if (args !== undefined) lines.push(`       ${command(args)}`);
  };
  let printed = false;
  for (const s of plan.steps) {
    if (printsSecrets && !printed && (s.kind === "migrate-d1" || s.kind === "deploy")) {
      printed = true;
      lines.push(
        config.tenancy !== undefined
          ? "     Before the first deploy, save the operator token (OPERATOR_TOKEN). It is shown only once."
          : `     Before the first deploy, this prints the operator token (OPERATOR_TOKEN), then https://${config.domains.host}/setup and, on its own line, the setup code. The token and the code are shown only once: save both.`,
      );
    }
    switch (s.kind) {
      case "create-kv":
        step(
          `Create the KV namespace ${s.title}, take the ID its output prints, and print it to add as "resources": { "oauthKv": "<id>" }.`,
          writes.kvCreate(s.title, paths.host),
        );
        break;
      case "create-d1":
        step(
          `Create the D1 database ${s.name}, take the ID its output prints, and print it to add as ${identityWorker(config)?.path}.database.`,
          writes.d1Create(s.name, paths.identity ?? paths.host),
        );
        break;
      case "migrate-d1":
        step(
          `Apply the identity database's new migrations (apps/identity/migrations/).`,
          writes.d1Migrate(paths.identity ?? ""),
        );
        break;
      case "deploy": {
        const path = s.role === "host" ? paths.host : (paths.identity ?? "");
        const file = s.secrets.length > 0 ? "<private secrets file>" : undefined;
        step(
          `Deploy ${s.worker}${s.role === "identity" ? " (identity Worker, before the host)" : " (host)"}, tagged ${tag}.`,
          writes.deploy(path, tag, message, file),
        );
        lines.push(
          s.secrets.length === 0
            ? "       secrets uploaded: none (those on the Worker are kept)"
            : `       secrets uploaded: ${s.secrets.map(describeSecret).join(", ")}`,
        );
        break;
      }
      case "check":
        step(
          config.tenancy !== undefined
            ? `Check for ok at ${healthUrls(config).join(" and ")}${config.tenancy.promotion ? ` and the original OAuth issuer https://${config.domains.host}` : ""}, waiting up to three minutes for a new certificate; exit 1 on failure.`
            : `Check https://${s.host}/healthz answers ok and /.well-known/oauth-authorization-server names https://${s.host}, waiting up to three minutes for a new certificate; exit 1 if either does not.`,
        );
        break;
    }
  }
  return lines;
}

/** The file with the IDs this run created, so the deploy binds them rather than auto-provisioning. */
export function withCreated(
  config: Config,
  oauthKv: string | undefined,
  database: string | undefined,
): Config {
  const next = structuredClone(config);
  if (oauthKv !== undefined) next.resources = { oauthKv };
  if (database !== undefined) {
    const worker = identityWorker(next);
    if (!worker) throw new Error("No identity Worker to bind the D1 database to.");
    worker.service.database = database;
  }
  return next;
}

const record = (value: unknown): Wrangler =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Wrangler) : {};

/**
 * Refuses a configuration whose OAUTH_KV or DB has no ID: Wrangler would provision a fresh one
 * and write its ID into a file the next run overwrites.
 */
export function assertBound(installation: Configs): void {
  const kv = (installation.host["kv_namespaces"] as unknown[] | undefined)?.map(record) ?? [];
  if (!kv.some((n) => n["binding"] === "OAUTH_KV" && typeof n["id"] === "string"))
    throw new Error(
      `${String(installation.host["name"])}: OAUTH_KV has no ID; refusing to deploy.`,
    );
  if (installation.identity !== undefined) {
    const dbs = (installation.identity["d1_databases"] as unknown[] | undefined)?.map(record) ?? [];
    if (!dbs.some((db) => db["binding"] === "DB" && typeof db["database_id"] === "string"))
      throw new Error(
        `${String(installation.identity["name"])}: DB has no database ID; refusing to deploy.`,
      );
  }
}

/** Only an explicit answer from the existing control host clears a Google upgrade. */
export async function checkAuthOrigin(host: string, get: (url: string) => Promise<Response>) {
  try {
    const response = await get(`https://${host}/healthz?google`);
    if (response.status === 409) return "reserved";
    if (response.status === 200 && (await response.text()) === "auth available") return "available";
  } catch {
    // An unreachable control host cannot vouch for the registry.
  }
  return "unknown";
}

/** A control origin serves health checks but is not a tenant's OAuth issuer. */
export async function verifyHost(
  config: Config,
  get: (url: string) => Promise<Response>,
): Promise<boolean> {
  const origin = `https://${config.domains.host}`;
  for (const url of healthUrls(config)) {
    const health = await get(url);
    if (!health.ok || (await health.text()).trim() !== "ok") return false;
  }
  if (config.tenancy && !config.tenancy.promotion) return true;
  const meta = await get(`${origin}/.well-known/oauth-authorization-server`);
  return meta.ok && record(await meta.json())["issuer"] === origin;
}

async function healthy(config: Config): Promise<boolean> {
  const deadline = Date.now() + 180_000;
  for (;;) {
    try {
      if (await verifyHost(config, (url) => fetch(url, { signal: AbortSignal.timeout(10_000) })))
        return true;
    } catch {
      // A new Custom Domain's certificate can take minutes; keep trying until the deadline.
    }
    if (Date.now() > deadline) return false;
    await Bun.sleep(10_000);
  }
}

/** Stand-ins for the IDs a create returns, so every local check runs before the first write. */
export const placeholders = {
  kv: "00000000000000000000000000000000",
  d1: "00000000-0000-0000-0000-000000000000",
} as const;

/** The configuration with each placeholder replaced by the ID its create returned. */
export function substitute(config: Wrangler, ids: { kv?: string; d1?: string }): Wrangler {
  let text = JSON.stringify(config);
  if (ids.kv !== undefined) text = text.replaceAll(`"${placeholders.kv}"`, `"${ids.kv}"`);
  if (ids.d1 !== undefined) text = text.replaceAll(`"${placeholders.d1}"`, `"${ids.d1}"`);
  if (text.includes(placeholders.kv) || text.includes(placeholders.d1))
    throw new Error(
      `${String(config["name"])}: a created resource's ID is missing; refusing to deploy.`,
    );
  return JSON.parse(text) as Wrangler;
}

/**
 * One real deploy per installation at a time, from this operator file's folder: a lock file
 * created exclusively, removed when the run ends. A lock left by a killed run is removed by hand,
 * as the refusal says.
 */
export async function lock(config: Config, dir: string): Promise<() => Promise<void>> {
  await mkdir(dir, { recursive: true });
  const name = `${config.account}-${config.worker}.lock`;
  const path = join(dir, name);
  try {
    const handle = await open(path, "wx");
    await handle.writeFile(`${process.pid}\n`);
    await handle.close();
  } catch (error) {
    if ((error as { code?: string }).code !== "EEXIST") throw error;
    const holder = (await Bun.file(path).text()).trim();
    throw new Error(
      `Another deploy of ${config.worker} holds ${join(shown(dir), name)} (process ${holder}). If none is running, delete that file and re-run.`,
      { cause: error },
    );
  }
  return () => rm(path, { force: true });
}

type Report = {
  verdict: string;
  /** For a release bundle, also the SHA-256 of its release.json and of each file it lists. */
  target: {
    tag: string;
    commit: string;
    bundle?: { digest: string; files: Readonly<Record<string, string>> };
  } | null;
  reasons: readonly string[];
  warnings: readonly string[];
  steps: string[];
  effects: string[];
  manual: string[];
  try: string | null;
  refusalConditions?: string[];
};

async function run(
  { config, text }: { config: Config; text: string },
  path: string,
  flags: DeployOptions,
  release: Release,
  folder: string,
  report: Report,
): Promise<number> {
  const file = shown(path);
  if (flags.kind === "deploy") {
    const runs = await sweepFolders(dirname(folder), "run-");
    if (runs.length)
      console.error(`Deleted run folders a killed run left behind: ${runs.join(", ")}`);
    const swept = await sweepFolders(tmpdir(), secretsPrefix);
    if (swept.length)
      console.error(`Deleted secrets folders a killed run left behind: ${swept.join(", ")}`);
    const checked = await check(path, undefined, false);
    if (checked !== 0) return checked;
  }
  const { tag, message, commit } = await identify(release);
  const { manifest } = release;
  report.target = {
    tag,
    commit,
    ...(manifest === undefined
      ? {}
      : { bundle: { digest: manifest.digest, files: manifest.files } }),
  };
  const configs = await generate(config, release);
  const paths: Paths = {
    host: await writeInto(configs.host, release.hostDir, folder),
    identity:
      configs.identity === undefined
        ? undefined
        : await writeInto(configs.identity, release.identityDir, folder),
  };
  const worker = identityWorker(config);
  const service = worker?.service;
  const from = config.identity.email?.from;
  const account = await readAccount({
    account: config.account,
    database: service?.database,
    routes: configs.host["routes"] as Route[],
    claims: managedRoutes(config),
    names: {
      host: config.worker,
      identity: service?.worker,
      organization: config.tenancy?.organization?.worker,
    },
    senderDomain: from === undefined ? undefined : senderDomain(from),
    paths,
    migrationTag: !flags.new && config.legacyMigrations !== undefined,
    folder,
  });
  const authOrigin =
    !flags.new &&
    config.tenancy?.google &&
    account.host.state === "deployed" &&
    !hasGoogle(account.host)
      ? await checkAuthOrigin("control." + config.tenancy.domain, (url) =>
          fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) }),
        )
      : undefined;
  const plan = planDeploy({
    config,
    passThrough: passThrough(path),
    host: configs.host,
    identity: configs.identity,
    flags,
    migrations: service
      ? (await readdir(join(release.identityDir, "migrations")))
          .filter((name) => name.endsWith(".sql"))
          .toSorted()
      : [],
    release: tag,
    commit,
    message,
    source: release.from,
    // A bundle has no history to place a deployed commit in, so only semver orders releases.
    ancestorOfTarget: manifest === undefined ? ancestorOfTarget : () => undefined,
    supplied: supplied(config),
    account: { ...account, authOrigin },
  });
  const prior = account.host.state === "deployed" ? account.host.tag : undefined;
  const effects = plan.refusals.length
    ? ["No rollback floor changes because deploy is refused."]
    : manifest === undefined
      ? rollbackEffects(prior, tag, flags.new)
      : bundleEffects(prior, manifest.history, tag, flags.new);
  if (service)
    effects.unshift(`Pending identity D1 migrations: ${plan.pending.join(", ") || "none"}.`);
  effects.unshift(...plan.classes);
  Object.assign(report, {
    verdict: plan.verdict,
    reasons: plan.refusals,
    warnings: plan.warnings,
    steps: describeSteps(plan, config, paths, tag, message),
    effects,
    manual: [
      ...(flags.kind === "plan" ? ["Plan makes no account changes and generates no secrets."] : []),
      ...manualSteps(config, path),
      ...(config.tenancy === undefined
        ? [
            `Optionally set CREATORS with ${passThrough(path)} secret put CREATORS --name ${config.worker}.`,
          ]
        : []),
    ],
    ...(flags.verbose ? { refusalConditions: refusalConditions(config, flags, release.from) } : {}),
  } satisfies Partial<Report>);
  if (flags.json) console.log(JSON.stringify(report, null, 2));
  else {
    const print = plan.refusals.length ? console.error : console.log;
    print(report.verdict);
    for (const line of [...report.reasons, ...report.warnings]) print(line);
    print(report.steps.length ? "Steps:\n" + report.steps.join("\n") : "Steps: none");
    print(`Target: ${tag} (${commit})`);
    if (manifest !== undefined) {
      print(
        `Release bundle: ${Object.keys(manifest.files).length} files, release.json SHA-256 ${manifest.digest}`,
      );
      if (flags.verbose)
        for (const [name, digest] of Object.entries(manifest.files)) print(`  ${digest}  ${name}`);
    }
    print(report.effects.join("\n"));
    print("Not done by this command:\n" + report.manual.join("\n"));
    if (report.refusalConditions)
      print("Refusal conditions:\n" + report.refusalConditions.join("\n"));
  }
  if (plan.refusals.length > 0) return 1;
  if (flags.kind === "plan" || plan.steps.length === 0) return 0;

  // Everything decidable here is decided before the first write: the final configurations,
  // with placeholders where a create will return an ID, their bindings, and every secret value.
  const has = (kind: Step["kind"]) => plan.steps.some((s) => s.kind === kind);
  const final = await generate(
    withCreated(
      config,
      has("create-kv") ? placeholders.kv : undefined,
      has("create-d1") ? placeholders.d1 : undefined,
    ),
    release,
  );
  assertBound(final);
  const uploads = resolveSecrets(plan, config, process.env);

  const save = flags.save ? await prepareSave(path, text) : undefined;
  const ids: { kv?: string; d1?: string } = {};
  if (has("create-kv")) {
    ids.kv = await createKv(config.account, kvTitle(config), paths.host, folder);
    console.log(
      `Created KV ${kvTitle(config)}. ${save ? "Saving in" : "Add to"} ${file}: "resources": { "oauthKv": "${ids.kv}" }`,
    );
    await save?.("oauthKv", ids.kv);
  }
  if (has("create-d1") && service !== undefined) {
    ids.d1 = await createD1(config.account, service.worker, paths.identity ?? paths.host, folder);
    console.log(
      `Created D1 ${service.worker}. ${save ? "Saving in" : "Add to"} ${file}'s ${worker?.path}: "database": "${ids.d1}"`,
    );
    await save?.("database", ids.d1);
  }
  await writeInto(substitute(final.host, ids), release.hostDir, folder);
  if (final.identity !== undefined)
    await writeInto(substitute(final.identity, ids), release.identityDir, folder);

  // Printed before the first deploy, so a failure afterwards cannot lose them.
  for (const line of announce(uploads.get("host") ?? {}, config.domains.host)) console.log(line);

  for (const step of plan.steps) {
    if (step.kind === "migrate-d1" && paths.identity !== undefined)
      await migrateD1(config.account, paths.identity);
    if (step.kind === "deploy") {
      const target = step.role === "host" ? paths.host : paths.identity;
      if (target === undefined) throw new Error(`No configuration for ${step.worker}.`);
      await deployWorker(config.account, target, tag, message, uploads.get(step.role) ?? {});
      console.log(`Deployed ${step.worker} (tag ${tag}).`);
    }
  }

  const host = config.domains.host;
  const managed = config.tenancy !== undefined && !config.tenancy.promotion;
  if (!managed)
    console.log(`Connect an agent: claude mcp add --transport http bricole https://${host}/mcp`);
  if (await healthy(config)) {
    console.log(
      `Verified: ${healthUrls(config).join(" and ")} ok${managed ? "" : `; OAuth issuer https://${host}`}`,
    );
    return 0;
  }
  console.log(
    managed
      ? "Deployed, but not verified: a managed health check failed after three minutes. Check:"
      : `Deployed, but not verified: https://${host} did not answer ok with itself as OAuth issuer within three minutes (a new certificate can take longer). Check both:`,
  );
  for (const url of healthUrls(config)) console.log(`  curl ${url}`);
  if (!managed) console.log(`  curl https://${host}/.well-known/oauth-authorization-server`);
  return 1;
}

async function runWithConfig(
  path: string,
  options: DeployOptions,
  report: Report,
): Promise<number> {
  const source = await readOperatorSource(path, options.kind);
  const { config } = source;
  if (options.kind === "deploy")
    console.error(
      `${options.new ? "Installing" : "Upgrading"} ${config.domains.host} from ${shown(path)} (account ${config.account}, worker ${config.worker}).`,
    );
  const release = await requireRelease([
    options.kind,
    "--config",
    path,
    ...(options.new ? ["--new"] : []),
    ...(options.promote ? ["--promote"] : []),
    ...(options.save ? ["--save"] : []),
    ...(options.acceptChange ? ["--accept-change"] : []),
    ...(options.json ? ["--json"] : []),
    ...(options.verbose ? ["--verbose"] : []),
  ]);
  // deploy runs check, which names the release.
  if (options.kind === "plan" && !options.json) console.error(describeRelease(release));
  // plan writes nothing beside the file: its folder is in the system's temporary folder.
  const work = options.kind === "deploy" ? await workFolder(path) : undefined;
  const unlock = work === undefined ? undefined : await lock(config, work);
  try {
    const folder = await mkdtemp(
      work === undefined
        ? join(tmpdir(), "bricole-operator-plan-")
        : join(work, `run-${process.pid}-`),
    );
    try {
      return await run(source, path, options, release, folder, report);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  } finally {
    await unlock?.();
  }
}

export async function deploy(path: string, options: DeployOptions): Promise<number> {
  const report: Report = {
    verdict: "Refused",
    target: null,
    reasons: [],
    warnings: [],
    steps: [],
    effects: [],
    manual: [],
    try: null,
    ...(options.verbose ? { refusalConditions: [] } : {}),
  };
  try {
    return await runWithConfig(path, options, report);
  } catch (error) {
    if (options.kind === "deploy") throw error;
    const reason = error instanceof Error ? error.message : String(error);
    const retry = error instanceof CliError ? error.try : null;
    report.reasons = [reason];
    report.try = retry;
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else {
      if (!(error instanceof CliError && error.exitCode === 2)) console.error("Refused");
      console.error(reason);
      if (retry) console.error(`Try: ${retry}`);
    }
    return error instanceof CliError ? error.exitCode : 1;
  }
}
