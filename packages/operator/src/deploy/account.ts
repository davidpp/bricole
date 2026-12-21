// The account layer: `deploy`'s only path to Cloudflare, a thin layer over the pinned Wrangler.
// It reads the state the plan needs and runs the plan's writes, each with the file's account
// pinned. None of it has run against a real account yet; the parsers
// follow Wrangler 4.162.0's source (node_modules/wrangler/wrangler-dist/cli.js), and an answer in
// any other shape is refused, never assumed.
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { spawn, withoutSecretNames } from "../process";
import { failure as cliFailure, program } from "../program";
import { assertPinned, wranglerBin, wranglerEnv } from "../wrangler";
import { reads, writes } from "./calls";
import type { AccountState, Binding, WorkerState } from "./plan";
import { withSecretsFile } from "./secrets";

export type Output = { readonly code: number; readonly stdout: string; readonly stderr: string };

/**
 * The environment of every call. Sanitised logs (`WRANGLER_LOG_SANITIZE`, cli.js:25358, which
 * hides request bodies such as a deploy's multipart upload with its secrets, cli.js:63080), no log
 * file (`WRANGLER_WRITE_LOGS=false`, cli.js:71000, else Wrangler appends every debug line to
 * `WRANGLER_LOG_PATH` or the `logs/` folder of its global configuration, cli.js:70962), the
 * default log level whatever the shell sets (`WRANGLER_LOG`, cli.js:71042), no telemetry, no
 * banner. Secret names and inherited output-file settings are removed.
 */
export function callEnv(account: string, outputFile: string | undefined): Record<string, string> {
  const dropped = [
    "WRANGLER_LOG_PATH",
    "WRANGLER_OUTPUT_FILE_PATH",
    "WRANGLER_OUTPUT_FILE_DIRECTORY",
  ];
  const env = Object.fromEntries(
    Object.entries(withoutSecretNames(wranglerEnv(account))).filter(
      ([name]) => !dropped.includes(name),
    ),
  );
  return {
    ...env,
    WRANGLER_LOG_SANITIZE: "true",
    WRANGLER_WRITE_LOGS: "false",
    WRANGLER_LOG: "log",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_HIDE_BANNER: "true",
    ...(outputFile === undefined ? {} : { WRANGLER_OUTPUT_FILE_PATH: outputFile }),
  };
}

/** One Wrangler call's result, with the `command-failed` entry Wrangler wrote, if any. */
export type Result = Output & {
  readonly failure: { readonly code?: unknown; readonly message?: unknown } | undefined;
};

/**
 * Runs one Wrangler call in `account`. Every call names its configuration with --config, which
 * assertPinned checks against the account. Stdin is closed, so Wrangler runs non-interactively
 * (its isTtyInteractive, cli.js:35395). A captured call writes Wrangler's structured output to
 * `outputFile` (cli.js:65408), whose `command-failed` entry carries the API error code
 * (cli.js:239329, set from the API's first error at cli.js:63348).
 */
async function wrangler(
  args: readonly string[],
  account: string,
  capture: { readonly outputFile: string } | undefined,
): Promise<Result> {
  const at = args.indexOf("--config");
  const config = at === -1 ? undefined : args[at + 1];
  if (config === undefined)
    throw new Error(`wrangler ${args.join(" ")}: every account call names its configuration.`);
  const cwd = dirname(config);
  await assertPinned(args, cwd, account);
  if (capture !== undefined) await rm(capture.outputFile, { force: true });
  const child = spawn([wranglerBin(), ...args], {
    cwd,
    env: callEnv(account, capture?.outputFile),
    stdin: "ignore",
    stdout: capture === undefined ? "inherit" : "pipe",
    stderr: capture === undefined ? "inherit" : "pipe",
  });
  const [stdout, stderr] =
    capture === undefined
      ? ["", ""]
      : await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  const code = await child.exited;
  let failure: Result["failure"];
  if (capture !== undefined) {
    const file = Bun.file(capture.outputFile);
    if (await file.exists())
      for (const line of (await file.text()).split("\n").filter(Boolean)) {
        const entry = JSON.parse(line) as { type?: unknown; code?: unknown; message?: unknown };
        if (entry.type === "command-failed") failure = entry;
      }
    await rm(capture.outputFile, { force: true });
  }
  return { code, stdout, stderr, failure };
}

export class AccountError extends Error {
  override name = "AccountError";
}

function failed(args: readonly string[], output: Output): AccountError {
  return new AccountError(
    `wrangler ${args.join(" ")} failed (exit ${output.code}):\n${output.stderr}${output.stdout}`.trimEnd(),
  );
}

function json(args: readonly string[], output: Output): unknown {
  if (output.code !== 0) throw failed(args, output);
  try {
    return JSON.parse(output.stdout);
  } catch {
    throw new AccountError(`wrangler ${args.join(" ")} did not answer JSON:\n${output.stdout}`);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const unique = (values: readonly string[]) => new Set(values).size === values.length;

const hex32 = /^[0-9a-f]{32}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function shape(args: readonly string[], expected: string): AccountError {
  return new AccountError(`wrangler ${args.join(" ")}: expected ${expected}; refusing.`);
}

/**
 * `deployments status --json` (cli.js:357301): the active version, `absent` only on Wrangler's
 * structured failure with the API's "Worker not found" code 10007, `undeployed` only on its "has
 * no deployments" error. Any other failure is refused as itself, as is a split between versions.
 */
export function parseDeploymentStatus(
  args: readonly string[],
  worker: string,
  result: Result,
):
  | { readonly state: "absent" }
  | { readonly state: "undeployed" }
  | { readonly state: "deployed"; readonly version: string } {
  if (result.code !== 0) {
    if (result.failure?.code === 10007) return { state: "absent" };
    if (result.failure?.message === `The Worker ${worker} has no deployments.`)
      return { state: "undeployed" };
    throw failed(args, result);
  }
  const status = json(args, result);
  const versions = isRecord(status) && Array.isArray(status["versions"]) ? status["versions"] : [];
  const [only] = versions;
  if (versions.length !== 1 || !isRecord(only) || only["percentage"] !== 100)
    throw new AccountError(
      `wrangler ${args.join(" ")}: expected one version at 100% of traffic, found ${JSON.stringify(versions)}. Finish or roll back the gradual deployment first.`,
    );
  const version = only["version_id"];
  if (typeof version !== "string" || !uuid.test(version))
    throw shape(args, "a version_id that is a UUID");
  return { state: "deployed", version };
}

/** `versions view --json` (cli.js:358220): the version's tag, message and bindings, each name once. */
export function parseVersion(
  args: readonly string[],
  output: Output,
): { readonly tag: string | undefined; readonly message?: string; readonly bindings: Binding[] } {
  const version = json(args, output);
  const resources = isRecord(version) ? version["resources"] : undefined;
  const bindings = isRecord(resources) ? resources["bindings"] : undefined;
  if (
    !Array.isArray(bindings) ||
    !bindings.every(
      (b) => isRecord(b) && typeof b["name"] === "string" && typeof b["type"] === "string",
    ) ||
    !unique(bindings.map((b) => String((b as Record<string, unknown>)["name"])))
  )
    throw shape(args, "resources.bindings, each with a type and a name used once");
  const annotations = isRecord(version) ? version["annotations"] : undefined;
  const tag = isRecord(annotations) ? annotations["workers/tag"] : undefined;
  if (tag !== undefined && tag !== null && typeof tag !== "string")
    throw shape(args, "a string workers/tag annotation");
  const message = isRecord(annotations) ? annotations["workers/message"] : undefined;
  return {
    tag: typeof tag === "string" ? tag : undefined,
    ...(typeof message === "string" ? { message } : {}),
    bindings: bindings as Binding[],
  };
}

/** `secret list --format json` (cli.js:307597): the names of the Worker's `secret_text` secrets. */
export function parseSecrets(args: readonly string[], output: Output): string[] {
  const secrets = json(args, output);
  if (
    !Array.isArray(secrets) ||
    !secrets.every(
      (s) => isRecord(s) && typeof s["name"] === "string" && s["type"] === "secret_text",
    )
  )
    throw shape(args, 'a list of { name, type: "secret_text" }');
  const names = secrets.map((s) => String((s as Record<string, unknown>)["name"]));
  if (!unique(names)) throw shape(args, "each secret name once");
  return names;
}

/** `kv namespace list` (cli.js:299889): each namespace's id (32 hex) and title, each once. */
export function parseKv(args: readonly string[], output: Output) {
  const items = json(args, output);
  if (
    !Array.isArray(items) ||
    !items.every(
      (n) =>
        isRecord(n) &&
        typeof n["id"] === "string" &&
        hex32.test(n["id"]) &&
        typeof n["title"] === "string",
    )
  )
    throw shape(args, "a list of { id: 32 hex, title }");
  const namespaces = items.map((n) => ({
    id: String((n as Record<string, unknown>)["id"]),
    title: String((n as Record<string, unknown>)["title"]),
  }));
  if (!unique(namespaces.map((n) => n.id)) || !unique(namespaces.map((n) => n.title)))
    throw shape(args, "each namespace ID and title once");
  return namespaces;
}

/** `d1 list --json` (cli.js:241149): each database's uuid and name, each once. */
export function parseD1(args: readonly string[], output: Output) {
  const items = json(args, output);
  if (
    !Array.isArray(items) ||
    !items.every(
      (d) =>
        isRecord(d) &&
        typeof d["uuid"] === "string" &&
        uuid.test(d["uuid"]) &&
        typeof d["name"] === "string",
    )
  )
    throw shape(args, "a list of { uuid, name }");
  const databases = items.map((d) => ({
    uuid: String((d as Record<string, unknown>)["uuid"]),
    name: String((d as Record<string, unknown>)["name"]),
  }));
  if (!unique(databases.map((d) => d.uuid)) || !unique(databases.map((d) => d.name)))
    throw shape(args, "each database ID and name once");
  return databases;
}

/**
 * `email sending settings <domain>` (cli.js:294572), which prints text: enabled only when it names
 * this domain and has one line reading `Enabled: true`; not enabled when Wrangler finds no sending
 * subdomain of that name (its resolveSendingSubdomain).
 */
export function parseSender(args: readonly string[], domain: string, result: Result): boolean {
  if (result.code !== 0) {
    const message = result.failure?.message;
    if (
      typeof message === "string" &&
      message.startsWith(`No sending subdomain found for \`${domain}\`.`)
    )
      return false;
    throw failed(args, result);
  }
  const lines = result.stdout.split("\n");
  const header = lines.filter((line) => line.startsWith("Email Sending for "));
  const enabled = lines
    .map((line) => /^\s*Enabled:\s+(true|false)\s*$/.exec(line)?.[1])
    .filter((value) => value !== undefined);
  if (header.length !== 1 || header[0] !== `Email Sending for ${domain}:` || enabled.length !== 1)
    throw shape(args, `one "Email Sending for ${domain}:" block with one "Enabled:" line`);
  return enabled[0] === "true";
}

/**
 * The ID a create call printed, from the binding snippet Wrangler prints after it (its
 * createdResourceConfig and formatConfigSnippet): exactly one `"<key>": "<id>"` in the expected
 * shape, or a refusal that shows what it printed so the operator can find the resource.
 */
export function parseCreated(
  args: readonly string[],
  output: Output,
  key: "id" | "database_id",
): string {
  if (output.code !== 0) throw failed(args, output);
  const pattern = key === "id" ? /"id":\s*"([^"]*)"/g : /"database_id":\s*"([^"]*)"/g;
  const ids = [...output.stdout.matchAll(pattern)].map((m) => m[1] ?? "");
  const [id] = ids;
  if (ids.length !== 1 || id === undefined || !(key === "id" ? hex32 : uuid).test(id))
    throw new AccountError(
      `wrangler ${args.join(" ")} ran, but its output does not hold one ${key} in the expected shape. Find what it created and pin its ID in the file:\n${output.stdout}`,
    );
  return id;
}

/** The migration tag in the API's service metadata: `null` when the Worker has none. */
export function parseMigrationTag(body: unknown): string | null {
  const result = isRecord(body) && body["success"] === true ? body["result"] : undefined;
  const environment = isRecord(result) ? result["default_environment"] : undefined;
  const script = isRecord(environment) ? environment["script"] : undefined;
  if (!isRecord(script))
    throw new AccountError("The Worker's service metadata has no default_environment.script.");
  const tag = script["migration_tag"];
  if (tag === undefined || tag === null || tag === "") return null;
  if (typeof tag !== "string")
    throw new AccountError("The Worker's migration_tag is not a string.");
  return tag;
}

/**
 * Read zone, routing and Worker metadata with the credential of the pinned Wrangler.
 * The credential from `wrangler auth token --json` is captured and never printed.
 */
async function accountReader(account: string, config: string, outputFile: string) {
  const args = reads.authToken(config);
  const result = await wrangler(args, account, { outputFile });
  // This call's stdout holds the credential: it is parsed and never shown.
  if (result.code !== 0) {
    if (/not logged in/i.test(String(result.failure?.message) + result.stderr))
      throw cliFailure("Wrangler is signed out.", `${program} login`);
    throw cliFailure(
      `Wrangler could not obtain a Cloudflare credential (exit ${result.code}).`,
      `${program} login`,
    );
  }
  let auth: unknown;
  try {
    auth = JSON.parse(result.stdout);
  } catch {
    throw new AccountError("wrangler auth token --json did not answer JSON.");
  }
  const headers: Record<string, string> = {};
  if (
    isRecord(auth) &&
    (auth["type"] === "oauth" || auth["type"] === "api_token") &&
    typeof auth["token"] === "string"
  )
    headers["Authorization"] = `Bearer ${auth["token"]}`;
  else if (
    isRecord(auth) &&
    auth["type"] === "api_key" &&
    typeof auth["key"] === "string" &&
    typeof auth["email"] === "string"
  ) {
    headers["X-Auth-Key"] = auth["key"];
    headers["X-Auth-Email"] = auth["email"];
  } else throw new AccountError("wrangler auth token --json answered an unknown credential shape.");
  return async (path: string): Promise<unknown> => {
    const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      // Bun's request trace includes credential headers in full.
      verbose: false,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401)
      throw cliFailure("Wrangler's Cloudflare credential expired.", `${program} login`);
    if (!response.ok)
      throw new AccountError(`Cloudflare could not read ${path} (HTTP ${response.status}).`);
    return response.json();
  };
}

type Reader = Awaited<ReturnType<typeof accountReader>>;

async function rows(read: Reader, path: string) {
  const result: Record<string, unknown>[] = [];
  for (let page = 1; ; page++) {
    const body = await read(
      page === 1 ? path : `${path}${path.includes("?") ? "&" : "?"}page=${page}`,
    );
    if (
      !isRecord(body) ||
      body["success"] !== true ||
      !Array.isArray(body["result"]) ||
      !body["result"].every(isRecord)
    )
      throw new AccountError(`Cloudflare returned an unreadable list for ${path}.`);
    result.push(...body["result"]);
    const info = body["result_info"];
    const total = isRecord(info) ? info["total_pages"] : undefined;
    if (total === undefined || (typeof total === "number" && page >= total)) return result;
    if (typeof total !== "number" || !isRecord(info) || info["page"] !== page)
      throw new AccountError(`Unreadable pagination for ${path}.`);
  }
}

async function findZone(read: Reader, account: string, name: string) {
  const zones = await rows(read, `/zones?account.id=${account}&name=${name}`);
  if (zones.length === 0) return undefined;
  const id = zones[0]?.["id"];
  if (
    zones.length !== 1 ||
    zones[0]?.["name"] !== name ||
    typeof id !== "string" ||
    !hex32.test(id)
  )
    throw new AccountError(`Unreadable zone ${name} in the configured account.`);
  return id;
}

async function zoneRoutes(read: Reader, id: string, zone: string) {
  const existing = await rows(read, `/zones/${id}/workers/routes`);
  return existing.map((route) => {
    const pattern = route["pattern"];
    const script = route["script"];
    if (typeof pattern !== "string" || (script != null && typeof script !== "string"))
      throw new AccountError(`Cloudflare returned an unreadable route in ${zone}.`);
    return { pattern, script: script ?? undefined };
  });
}

export function shadowingRoutes(
  host: string,
  worker: string,
  routes: readonly { pattern: string; script: string | null | undefined }[],
) {
  const shadows = [];
  for (const { pattern, script } of routes) {
    if (!script || script === worker) continue;
    const [hostname] = pattern
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/");
    if (hostname?.startsWith("*") ? host.endsWith(hostname.slice(1)) : host === hostname)
      shadows.push({ pattern, worker: script });
  }
  return shadows;
}

type ManagedRoute = { pattern: string; zone_name: string };

function wildcardCovers(pattern: string, name: string) {
  return pattern.startsWith("*") && name.endsWith(pattern.slice(1));
}

/** A Worker route can intercept even a single path on an exact or wildcard authority. */
function overlapsRoute(pattern: string, claim: ManagedRoute): boolean {
  const host = pattern
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/", 1)[0]
    ?.replace(/\.$/, "");
  if (!host) throw new AccountError("Unreadable route hostname in " + claim.zone_name + ".");
  const wanted = claim.pattern.slice(0, -2);
  return host === wanted || wildcardCovers(wanted, host) || wildcardCovers(host, wanted);
}

export async function readRoutes(
  read: Reader,
  account: string,
  worker: string,
  routes: readonly Route[],
  claims: readonly ManagedRoute[],
) {
  const managed = claims.length > 0;
  const zones = new Map<string, Awaited<ReturnType<typeof zoneRoutes>>>();
  for (const route of routes) {
    if (route.custom_domain || zones.has(route.zone_name)) continue;
    const zone = route.zone_name;
    const id = await findZone(read, account, zone);
    if (!id) throw new AccountError(`Zone ${zone} was not found in the configured account.`);
    const existing = await zoneRoutes(read, id, zone);
    for (const claim of claims) {
      if (claim.zone_name !== zone) continue;
      for (const { pattern, script } of existing)
        if (script !== worker && overlapsRoute(pattern, claim))
          throw new AccountError(
            `Route ${pattern} (${script || "disabled"}) overlaps ${claim.pattern}.`,
          );
    }
    zones.set(zone, existing);
  }
  async function routesForDomain(host: string) {
    for (let name = host; name.includes("."); name = name.slice(name.indexOf(".") + 1)) {
      const cached = zones.get(name);
      if (cached) return cached;
      const zoneId = await findZone(read, account, name);
      if (zoneId) {
        const found = await zoneRoutes(read, zoneId, name);
        zones.set(name, found);
        return found;
      }
    }
    throw new AccountError(`No zone for ${host} in the configured account.`);
  }
  const domainPath = `/accounts/${account}/workers/domains`;
  // A new wildcard route takes precedence over custom domains, including other Workers' domains.
  const listed = await rows(read, managed ? domainPath : `${domainPath}?service=${worker}`);
  const ownDomains = [];
  for (const domain of listed) {
    const host = domain["hostname"];
    const service = domain["service"];
    if (typeof host !== "string" || typeof service !== "string" || (!managed && service !== worker))
      throw new AccountError(`Unreadable custom domains for ${worker}.`);
    if (service === worker) {
      ownDomains.push(domain);
      continue;
    }
    for (const claim of claims)
      if (overlapsRoute(host, claim))
        throw new AccountError(
          `Custom domain ${host} on Worker ${service} overlaps ${claim.pattern}.`,
        );
  }
  const extra = [
    ...[...zones.values()]
      .flat()
      .filter(
        (r) =>
          r["script"] === worker &&
          !routes.some((wanted) => !wanted.custom_domain && wanted.pattern === r["pattern"]),
      )
      .map((r) => String(r["pattern"])),
    ...ownDomains
      .filter(
        (d) => !routes.some((wanted) => wanted.custom_domain && wanted.pattern === d["hostname"]),
      )
      .map((d) => String(d["hostname"])),
  ];
  const owners = [];
  for (const route of routes) {
    let owner;
    let shadows;
    if (route.custom_domain) {
      shadows = shadowingRoutes(route.pattern, worker, await routesForDomain(route.pattern));
      const domains = await rows(
        read,
        `/accounts/${account}/workers/domains?hostname=${encodeURIComponent(route.pattern)}`,
      );
      if (
        domains.some((d) => d["hostname"] !== route.pattern || typeof d["service"] !== "string") ||
        domains.length > 1
      )
        throw new AccountError(`Cloudflare returned an unreadable domain for ${route.pattern}.`);
      owner = domains[0]?.["service"];
      if (domains[0]?.["enabled"] === false && owner === worker) owner = undefined;
    } else {
      const existing = zones.get(route.zone_name);
      if (!existing) throw new AccountError(`Missing routes for ${route.zone_name}.`);
      const match = existing.find((r) => r["pattern"] === route.pattern);
      owner = match === undefined ? undefined : (match["script"] ?? "(disabled)");
    }
    if (owner !== undefined && typeof owner !== "string")
      throw new AccountError(`Unreadable owner of ${route.pattern}.`);
    owners.push({ pattern: route.pattern, owner, ...(shadows && { shadows }) });
  }
  return { routes: owners, extraRoutes: extra };
}

export type Route =
  | { pattern: string; custom_domain: true }
  | { pattern: string; custom_domain?: false; zone_name: string };

// Wrangler's migration command can initialize the ledger. Inspect it with SELECTs only.
async function appliedMigrations(account: string, config: string, outputFile: string) {
  async function select(queryKind: "table" | "names") {
    const args = reads.migrationLedger(config, queryKind);
    const answer = json(args, await wrangler(args, account, { outputFile }));
    const query = Array.isArray(answer) && answer.length === 1 ? answer[0] : undefined;
    if (
      !isRecord(query) ||
      query["success"] !== true ||
      !Array.isArray(query["results"]) ||
      !query["results"].every((row) => isRecord(row) && typeof row["name"] === "string")
    )
      throw shape(args, "migration names");
    return query["results"].map((row: { name: string }) => row.name);
  }
  const tables = await select("table");
  return tables.length === 0 ? [] : select("names");
}

async function readWorker(
  account: string,
  name: string,
  config: string,
  outputFile: string,
  withMigrationTag: boolean,
  read: Reader,
): Promise<WorkerState> {
  const capture = { outputFile };
  const statusArgs = reads.deploymentStatus(name, config);
  const status = parseDeploymentStatus(
    statusArgs,
    name,
    await wrangler(statusArgs, account, capture),
  );
  if (status.state !== "deployed") return status;
  const viewArgs = reads.versionView(name, status.version, config);
  const version = parseVersion(viewArgs, await wrangler(viewArgs, account, capture));
  const secretArgs = reads.secretList(name, config);
  const secrets = parseSecrets(secretArgs, await wrangler(secretArgs, account, capture));
  return {
    state: "deployed",
    ...version,
    secrets,
    ...(withMigrationTag
      ? {
          migrationTag: parseMigrationTag(
            await read(`/accounts/${account}/workers/services/${name}`),
          ),
        }
      : {}),
  };
}

export type Paths = { readonly host: string; readonly identity: string | undefined };

/** Capture the installation before planning any writes. */
export async function readAccount(options: {
  readonly account: string;
  readonly names: {
    readonly host: string;
    readonly identity: string | undefined;
    /** An existing Worker the host binds; only its deployment status is read. */
    readonly organization?: string | undefined;
  };
  readonly database: string | undefined;
  readonly routes: readonly Route[];
  readonly claims: readonly ManagedRoute[];
  readonly senderDomain: string | undefined;
  readonly paths: Paths;
  /** Whether to read the host's migration tag: an upgrade whose file carries legacyMigrations. */
  readonly migrationTag: boolean;
  /** The invocation's folder, for Wrangler's structured output file. */
  readonly folder: string;
}): Promise<AccountState> {
  const { account, names, paths } = options;
  const outputFile = join(options.folder, "wrangler-output.jsonl");
  const capture = { outputFile };
  const read = await accountReader(account, paths.host, outputFile);
  const routing = await readRoutes(read, account, names.host, options.routes, options.claims);
  const host = await readWorker(
    account,
    names.host,
    paths.host,
    outputFile,
    options.migrationTag,
    read,
  );
  const identity =
    names.identity === undefined || paths.identity === undefined
      ? undefined
      : await readWorker(account, names.identity, paths.identity, outputFile, false, read);
  let organization: AccountState["organization"];
  if (names.organization !== undefined) {
    const args = reads.deploymentStatus(names.organization, paths.host);
    const output = await wrangler(args, account, capture);
    organization = parseDeploymentStatus(args, names.organization, output).state;
  }
  const kvArgs = reads.kvList(paths.host);
  const kv = parseKv(kvArgs, await wrangler(kvArgs, account, capture));
  const d1Args = reads.d1List(paths.identity ?? paths.host);
  const d1 = parseD1(d1Args, await wrangler(d1Args, account, capture));
  let sender: AccountState["sender"];
  if (options.senderDomain !== undefined) {
    const domain = options.senderDomain;
    const args = reads.senderSettings(domain, paths.identity ?? paths.host);
    sender = { domain, enabled: parseSender(args, domain, await wrangler(args, account, capture)) };
  }
  const applied =
    options.database && paths.identity && d1.some((db) => db.uuid === options.database)
      ? await appliedMigrations(account, paths.identity, outputFile)
      : [];
  return { host, identity, organization, kv, d1, sender, ...routing, applied };
}

async function write(args: readonly string[], account: string): Promise<void> {
  const output = await wrangler(args, account, undefined);
  if (output.code !== 0) throw failed(args, output);
}

/** Creates the KV namespace and answers the ID its creation printed. */
export async function createKv(
  account: string,
  title: string,
  config: string,
  folder: string,
): Promise<string> {
  const args = writes.kvCreate(title, config);
  const output = await wrangler(args, account, {
    outputFile: join(folder, "wrangler-output.jsonl"),
  });
  return parseCreated(args, output, "id");
}

/** Creates the D1 database and answers the ID its creation printed. */
export async function createD1(
  account: string,
  name: string,
  config: string,
  folder: string,
): Promise<string> {
  const args = writes.d1Create(name, config);
  const output = await wrangler(args, account, {
    outputFile: join(folder, "wrangler-output.jsonl"),
  });
  return parseCreated(args, output, "database_id");
}

export const migrateD1 = (account: string, config: string) =>
  write(writes.d1Migrate(config), account);

/** Deploys one Worker, with a private secrets file when it has secrets to upload. */
export async function deployWorker(
  account: string,
  config: string,
  tag: string,
  message: string,
  secrets: Readonly<Record<string, string>>,
): Promise<void> {
  if (Object.keys(secrets).length === 0)
    return write(writes.deploy(config, tag, message, undefined), account);
  return withSecretsFile(secrets, (path) =>
    write(writes.deploy(config, tag, message, path), account),
  );
}
