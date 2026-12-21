// `bun run proof [--complete] [--previous <project>] [--port <n>]`: every template reaches the host through the one
// public path a builder agent has. It names no template. It starts a local
// `wrangler dev` with a fresh state folder and throwaway settings, creates a fictional actor and a
// pat_ token through /admin, then for each workspace under templates/ with a template.json:
// builds it with its own `build` script, publishes it with `bricole publish --new --json`, judges
// the CLI's log, reads the head back with `read` and its entry's and cover's bytes with `readBlob`
// (every template ships a cover), and calls
// the template's `proof.tool` over /a/{id}/mcp when it names one, then again as a page's relayed
// call with a browser session, which only a tool opted in for pages answers. Then it
// opens the template as a share-link visitor: after `proof.seed` writes the template's
// seed as its owner, the link's exchange, the entry onto the visitor origin, the anonymous context,
// a read of `proof.visit` (the entry by default) holding the seed's first record, or the entry's
// bytes, with no actor ID in any answer, and a write the host refuses as read only before app
// code. A template whose `proof.base` names a channel is also proved as a base: its head
// released on that channel, then one pinned and one following instance created with bricole,
// each serving the head after its tool answers with `proof.base.holds` and `answers`, each serving
// the base's skill through resources/read, and every instance listed by base across two pages;
// a second base revision adding one migration is released, the follower moves to it and runs the
// migration while the pinned one stays, and the channel moved back returns the follower with its
// schema kept; a second channel is created and removed and a release to a missing revision is
// refused. Every release and listing goes through `bricole call set_release`, `call
// list_releases` and `call list_artifacts` with `base`, whose pages the proof follows. A base
// without its tool, held strings, a database or a skill fails rather than skips. Once per run it also proves a page's relayed listing: refused until an admin's host-wide grant, then only
// the declared scope, and an instance's, which asks what its base asks: refused, then
// allowed by a grant on the instance itself. Before the host starts, the
// catalog's own `bun run catalog:check` must pass: templates/index.json, the catalog agents read,
// is generated from every template.json, so a stale or invalid one is refused here. With --complete the templates
// together must cover every manifest branch this host offers, and the host must refuse `files`;
// and two scratch folders linked to one artifact must each be refused with newer-revision after
// the other publishes, until --replace names the other's revision.
import {
  ApiDescription,
  ArtifactList,
  ArtifactRevision,
  BaseState,
  ReleaseChannel,
  TableList,
  listPageSize,
  metaKeys,
  operation,
  operations,
  PublishAnswer,
  ShareLink,
  type ArtifactRevision as Revision,
  type OperationDefinition,
} from "@bricole/protocol";
import { formatBytes, type Limits } from "@bricole/protocol/limits";
import { cp, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { words } from "./principle";
import { loginChecked, signInChecked } from "./proof-sign-in";

/** A workspace under templates/ that declares itself a template, as this run found it. */
export type Template = {
  /** Its directory under templates/. */
  readonly dir: string;
  /** The words it owns: its directory name and its template.json `vocabulary`. */
  readonly words: readonly string[];
  /** Whether its package.json has a `build` script; without one it cannot be published. */
  readonly buildable: boolean;
  /** A read-only tool to call over /a/{id}/mcp after publishing, from `proof.tool`. */
  readonly tool: string | undefined;
  /** A write tool to call with the template's seed file before the visit, from `proof.seed` and `seed.path`. */
  readonly seed: { readonly tool: string; readonly path: string } | undefined;
  /** What a share-link visitor reads, from `proof.visit`: a path in the app, `/` by default. */
  readonly visit: string;
  /**
   * From `proof.base`: the template is also proved as a base. Its published head is
   * released on `channel`, and two instances are created from it, one pinned and one following.
   * `holds` are strings the tool's answer must contain on each instance: what its starting data,
   * applied by the base's migrations, shows. `answers` is what the answer's structuredContent must
   * match where a string could appear by chance: objects by the keys it names, lists element for
   * element. A base names its tool and at least one held string, or discovery fails.
   */
  readonly base:
    | {
        readonly channel: string;
        readonly holds: readonly string[];
        readonly answers: Record<string, unknown> | undefined;
      }
    | undefined;
};

/** Operations a publish may use: create, upload and publish, and the head read. */
const publishOperations = new Set(["describe", "createArtifact", "read", "uploadBlob", "publish"]);

/** The manifest branches this host offers, which --complete requires the templates to cover. */
export const branches = ["static head", "server head", "database", "live", "mcp"] as const;
export type Branch = (typeof branches)[number];

export function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * A template's `proof.base`, which must name a channel, its tool and a non-empty list of held
 * strings, none empty: a base proof with nothing to hold would pass without proving its starting
 * data.
 */
function baseOf(dir: string, value: unknown, tool: unknown): NonNullable<Template["base"]> {
  const fail = (what: string) => {
    throw new Error(`templates/${dir}/template.json: proof.base ${what}.`);
  };
  const base = record(value) ?? fail("is not an object");
  const channel = base?.["channel"];
  const holds = base?.["holds"];
  const answers = base?.["answers"];
  if (!ReleaseChannel.safeParse(channel).success) fail("names no release channel");
  if (typeof tool !== "string") fail("needs proof.tool, whose answer it holds");
  if (
    !Array.isArray(holds) ||
    holds.length === 0 ||
    !holds.every((each) => typeof each === "string" && each.trim() !== "")
  )
    // An empty string is in every answer, so holding it would prove nothing.
    fail("holds must be a non-empty list of strings, none empty");
  if (answers !== undefined && record(answers) === undefined) fail("answers must be an object");
  return {
    channel: channel as string,
    holds: holds as string[],
    answers: record(answers),
  };
}

/**
 * Where `actual` fails to match `expected`, as a path, or undefined when it matches: an object
 * matches by the keys `expected` names, a list element for element and of the same length, any
 * other value by equality.
 */
export function mismatch(expected: unknown, actual: unknown, path = ""): string | undefined {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length)
      return `${path || "the answer"} is ${JSON.stringify(actual)}`;
    for (const [index, each] of expected.entries()) {
      const at = mismatch(each, actual[index], `${path}[${index}]`);
      if (at !== undefined) return at;
    }
    return undefined;
  }
  const object = record(expected);
  if (object !== undefined) {
    const into = record(actual);
    if (into === undefined) return `${path || "the answer"} is ${JSON.stringify(actual)}`;
    for (const [key, each] of Object.entries(object)) {
      const at = mismatch(each, into[key], path === "" ? key : `${path}.${key}`);
      if (at !== undefined) return at;
    }
    return undefined;
  }
  return Object.is(expected, actual)
    ? undefined
    : `${path || "the answer"} is ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`;
}

/** Every workspace under templates/ with both a package.json and a template.json, by name. */
export async function discover(root: string): Promise<Template[]> {
  const entries = await readdir(join(root, "templates"), {
    withFileTypes: true,
  }).catch(() => []);
  const found: Template[] = [];
  for (const entry of entries
    .filter((e) => e.isDirectory())
    .toSorted((a, b) => a.name.localeCompare(b.name))) {
    const dir = join(root, "templates", entry.name);
    const pkg = Bun.file(join(dir, "package.json"));
    const manifest = Bun.file(join(dir, "template.json"));
    if (!(await pkg.exists()) || !(await manifest.exists())) continue;
    const template = record(await manifest.json()) ?? {};
    const scripts = record(record(await pkg.json())?.["scripts"]);
    const vocabulary = Array.isArray(template["vocabulary"])
      ? template["vocabulary"].filter((word): word is string => typeof word === "string")
      : [];
    const proof = record(template["proof"]);
    const tool = proof?.["tool"];
    const seedTool = proof?.["seed"];
    const seedPath = record(template["seed"])?.["path"];
    const visit = proof?.["visit"];
    const base = proof?.["base"];
    found.push({
      dir: entry.name,
      words: [...new Set([...words(entry.name), ...vocabulary.flatMap(words)])],
      buildable: typeof scripts?.["build"] === "string",
      tool: typeof tool === "string" ? tool : undefined,
      seed:
        typeof seedTool === "string" && typeof seedPath === "string"
          ? { tool: seedTool, path: seedPath }
          : undefined,
      visit: typeof visit === "string" && visit.startsWith("/") ? visit : "/",
      base: base === undefined ? undefined : baseOf(entry.name, base, tool),
    });
  }
  return found;
}

/** One request as `bricole publish --json` logs it. */
export type LoggedRequest = {
  readonly operation: string;
  readonly method: string;
  readonly path: string;
  /** null when the request got no answer. */
  readonly status: number | null;
  /** The names of the headers the CLI set; Authorization is a name only. */
  readonly headers: readonly string[];
  /** The body's JSON key paths: array items as `[]`, keys that are data (digests, app JSON) as `*`. */
  readonly fields: readonly string[];
};

export type PushLog = {
  readonly artifact: string;
  readonly revision: number;
  readonly requests: readonly LoggedRequest[];
};

/**
 * The CLI's --json output, or a sentence saying why it is not a published revision. A failed push
 * prints `{artifact?, error, requests}`; its error is in the sentence.
 */
export function parseLog(stdout: string): PushLog | string {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return "bricole --json did not print one JSON object.";
  }
  const log = record(value);
  if (log !== undefined && log["error"] !== undefined)
    return `bricole failed: ${JSON.stringify(log["error"])}`;
  if (
    log === undefined ||
    typeof log["artifact"] !== "string" ||
    typeof log["revision"] !== "number" ||
    !Array.isArray(log["requests"])
  )
    return "bricole --json did not answer {artifact, revision, requests}.";
  const requests: LoggedRequest[] = [];
  for (const item of log["requests"]) {
    const request = record(item);
    const strings = (key: string) =>
      Array.isArray(request?.[key]) &&
      (request[key] as unknown[]).every((name) => typeof name === "string");
    if (
      request === undefined ||
      typeof request["operation"] !== "string" ||
      typeof request["method"] !== "string" ||
      typeof request["path"] !== "string" ||
      (typeof request["status"] !== "number" && request["status"] !== null) ||
      !strings("headers") ||
      !strings("fields")
    )
      return "A request in bricole's log lacks operation, method, path, status, headers or fields.";
    requests.push(request as LoggedRequest);
  }
  return { artifact: log["artifact"], revision: log["revision"], requests };
}

/**
 * What is wrong with one template's publish, judged from the CLI's log: an operation outside the
 * five a publish needs (the limits read, then the writes), or a header name, body field or path that holds a word the template owns.
 * The bundle's bytes and its title are the app's content and are not judged.
 */
export function judgeLog(log: PushLog, template: Template): string[] {
  const owned = new Set(template.words);
  const problems: string[] = [];
  if (log.requests.length === 0) problems.push("The publish made no request.");
  for (const request of log.requests) {
    const at = `${request.method} ${request.path}`;
    if (!publishOperations.has(request.operation))
      problems.push(
        `${at}: ${request.operation} is not one of ${[...publishOperations].join(", ")}.`,
      );
    // 422 missing-content is the publish loop's own step: upload what it names, then publish again.
    const missingContent =
      request.status === 422 && ["createArtifact", "publish"].includes(request.operation);
    if (request.status === null) problems.push(`${at}: got no answer.`);
    else if ((request.status < 200 || request.status >= 300) && !missingContent)
      problems.push(`${at}: answered ${request.status}.`);
    const named = [
      ...request.headers.map((name) => ["header", name] as const),
      ...request.fields.map((name) => ["field", name] as const),
      ["path", request.path] as const,
    ];
    for (const [kind, name] of named) {
      const hit = words(name).find((word) => owned.has(word));
      if (hit !== undefined)
        problems.push(`${at}: the ${kind} ${name} names the template (${hit}).`);
    }
  }
  return problems;
}

/** The manifest branches one head takes. */
export function branchesOf(head: Revision): Branch[] {
  const { manifest } = head;
  const taken: Branch[] = [manifest.server === undefined ? "static head" : "server head"];
  for (const binding of ["database", "live"] as const)
    if (manifest.bindings?.includes(binding)) taken.push(binding);
  if (manifest.mcp === true) taken.push("mcp");
  return taken;
}

/** The branches no head covers. */
export function uncovered(heads: readonly Revision[]): Branch[] {
  const covered = new Set(heads.flatMap(branchesOf));
  return branches.filter((branch) => !covered.has(branch));
}

/** Every template that cannot be published because it has no `build` script. None is exempt. */
export function notBuildable(templates: readonly Template[]): string[] {
  return templates
    .filter((template) => !template.buildable)
    .map(
      (template) =>
        `${template.dir}: its package.json has no build script, so it cannot be published.`,
    );
}

/**
 * A new artifact's push reads the host's limits first, once, from GET /api with no credential:
 * the token goes only where an operation needs it.
 */
export function limitsReadProblems(log: PushLog): string[] {
  const [first] = log.requests;
  const reads = log.requests.filter((request) => request.operation === "describe").length;
  const problems: string[] = [];
  if (first?.operation !== "describe" || first.method !== "GET" || first.path !== "/api")
    problems.push(
      `The push began with ${first === undefined ? "no request" : `${first.method} ${first.path}`}, not GET /api.`,
    );
  else if (first.headers.length > 0)
    problems.push(`GET /api sent ${first.headers.join(", ")}; it needs no credential.`);
  if (reads > 1) problems.push(`The push read GET /api ${reads} times, not once.`);
  return problems;
}

/**
 * A static head whose files fit the host's `inlineBytes` is created in one request, its files
 * inline: a push that wrote more, for such a build, did not use the one-request form. The CLI's
 * read of the host's limits, GET /api, writes nothing and is not counted.
 */
export function inlineProblems(log: PushLog, head: Revision, inlineBytes: number): string[] {
  const size = head.manifest.files.reduce((total, file) => total + file.size, 0);
  if (head.manifest.server !== undefined || size > inlineBytes) return [];
  const writes = log.requests.filter((request) => request.operation !== "describe");
  if (writes.length === 1 && writes[0]?.operation === "createArtifact") return [];
  const made = writes.map((request) => request.operation).join(", ");
  return [
    `A static build within ${formatBytes(inlineBytes)} is created in one request; this push made ${writes.length} (${made}).`,
  ];
}

/**
 * Every template ships a default cover, so every head names a preview, and the preview
 * is one of its files. The host checks the file's type and size; the proof checks it is there.
 */
export function previewProblems(head: Revision): string[] {
  const { preview, files } = head.manifest;
  if (preview === undefined)
    return ["The head names no preview; bricole.json names the template's cover as preview."];
  if (!files.some((file) => file.path === preview))
    return [`The head's preview ${preview} is not one of its files.`];
  return [];
}

/** An operation's HTTP route with its path parameters filled in. */
function route(name: string, params: Record<string, string>): { method: string; path: string } {
  const definition: OperationDefinition | undefined = operations.find((op) => op.name === name);
  if (definition === undefined) throw new Error(`The protocol has no ${name} operation.`);
  const path = definition.http.path.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = params[key];
    if (value === undefined) throw new Error(`${name} needs ${key}.`);
    return encodeURIComponent(value);
  });
  return { method: definition.http.method, path };
}

/**
 * A fetch to the run's own host. `wrangler dev --local-protocol https` serves a self-signed
 * certificate, which only this local run is told to accept: `__Host-` cookies need HTTPS.
 */
export function local(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, proxy: false, verbose: false, tls: { rejectUnauthorized: false } });
}

/** The publish limits the run's host enforces, as GET /api answers them. */
async function hostLimits(host: Host): Promise<Limits["publish"]> {
  const response = await local(`${host.url}/api`);
  if (!response.ok) throw new Error(`GET /api answered ${response.status}.`);
  const { limits } = ApiDescription.parse(await response.json());
  return limits.publish;
}

/** A local host: `wrangler dev` on its own port and state folder, with the run's settings. */
type Host = { readonly url: string; readonly hostname?: string };

/** Stops the host's process group; answers whether every process in it has exited. */
type Stop = () => Promise<boolean>;

async function freePort(): Promise<number> {
  const listener = Bun.listen({
    hostname: "localhost",
    port: 0,
    socket: { data() {} },
  });
  const { port } = listener;
  listener.stop(true);
  return port;
}

/** Whether any process of the group led by `pid` is still running. */
function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The variables a child needs to find bun and its home; nothing else of this shell reaches it. */
function baseEnv(): Record<string, string> {
  const kept = ["PATH", "HOME", "TMPDIR", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL"];
  return Object.fromEntries(
    kept.flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
}

/** The temporary config and the origin that should answer the readiness check. */
type WorkerConfig = {
  path: string;
  identityPath?: string;
  hostname: string;
  env: Record<string, string>;
};

/** Each proof owns one local Worker, its state and a throwaway operator credential. */
export async function proofRun(requestedPort?: string) {
  const root = join(import.meta.dir, "..");
  const port = Number(requestedPort ?? (await freePort()));
  const work = await mkdtemp(join(tmpdir(), "bricole-proof-"));
  const operatorToken = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64url",
  );
  let stopHost: Stop | undefined;
  let cleaning: Promise<void> | undefined;
  // Stops the host's group, then deletes the run's state, but only once the group has exited.
  const cleanup = () =>
    (cleaning ??= (async () => {
      if (stopHost === undefined || (await stopHost()))
        await rm(work, { recursive: true, force: true });
      else console.error(`proof: the host's processes did not exit; its state is left in ${work}.`);
    })());
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)
    process.on(signal, () => {
      console.error(`proof: ${signal}, stopping the host.`);
      void cleanup().finally(() => process.exit(code));
    });
  // A promotion restarts the same Worker on its existing state. Never open that state twice.
  const start = async (config?: WorkerConfig) => {
    if (stopHost && !(await stopHost())) throw new Error("The previous host did not exit.");
    return startHost(
      root,
      work,
      port,
      operatorToken,
      (stop) => {
        stopHost = stop;
      },
      config,
    );
  };
  return { work, operatorToken, start, cleanup };
}

/**
 * Starts the host the way `bun run dev` does: the shell built first, then the host's own `dev`
 * script, which builds the facet wrapper before `wrangler dev`. The settings, operator token
 * included, reach Wrangler in its environment only (CLOUDFLARE_INCLUDE_PROCESS_ENV), never in a
 * file or an argument; `--env-file /dev/null` keeps a developer's .dev.vars out. The host runs in
 * its own process group, and `started` receives the way to stop it as soon as it exists, so an
 * interrupted run can stop it too. Wrangler's output goes to a file in the run's folder, shown
 * only if the host fails to answer.
 */
async function startHost(
  root: string,
  work: string,
  port: number,
  operatorToken: string,
  started: (stop: Stop) => void,
  config?: WorkerConfig,
): Promise<Host> {
  await run(
    ["bun", "run", "--filter", "@bricole/shell", "build"],
    root,
    "The shell did not build.",
  );
  const logFile = join(work, "wrangler.log");
  const host = Bun.spawn(
    [
      "bun",
      "run",
      "dev",
      ...(config ? ["--config", config.path] : []),
      ...(config?.identityPath ? ["--config", config.identityPath] : []),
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
        ...(config?.env ?? {
          APPS_DOMAIN: `localhost:${port}`,
          HOST_DOMAIN: "",
          DEV_SIGNIN: "1",
          // The shortest access token a host allows, so every bricole command renews its sign-in.
          LIMITS: JSON.stringify({ lifetimes: { oauthAccessSeconds: 60 } }),
          TOOL_PROBE: "off",
          SIGN_IN_PROVIDER: "access",
          ACCESS_TEAM_DOMAIN: "",
          ACCESS_AUD: "",
        }),
      },
      // Its own process group: the host's `dev` script chains commands, so wrangler and workerd
      // are not the spawned process's direct children, and only the group reaches them all.
      detached: true,
    },
  );
  const stop: Stop = async () => {
    for (const [signal, patience] of [
      ["SIGTERM", 10_000],
      ["SIGKILL", 5_000],
    ] as const) {
      if (!groupAlive(host.pid)) return true;
      try {
        process.kill(-host.pid, signal);
      } catch {
        return !groupAlive(host.pid);
      }
      for (let waited = 0; waited < patience && groupAlive(host.pid); waited += 100)
        await Bun.sleep(100);
    }
    return !groupAlive(host.pid);
  };
  started(stop);
  const url = `https://localhost:${port}`;
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (host.exitCode !== null) break;
    const healthy = await local(`${url}/healthz`, {
      headers: config ? { Host: config.hostname } : {},
      signal: AbortSignal.timeout(3000),
    }).then(
      (r) => r.ok,
      () => false,
    );
    if (healthy) return { url };
    await Bun.sleep(500);
  }
  if (config) throw new Error(`${config.hostname} did not answer /healthz on port ${port}.`);
  const log = await Bun.file(logFile)
    .text()
    .catch(() => "");
  throw new Error(
    `The host did not answer /healthz on port ${port}.\n${log.split("\n").slice(-30).join("\n")}`,
  );
}

/** Runs a command to completion; its output is shown only when it fails. */
async function run(
  command: string[],
  cwd: string,
  failure: string,
  env?: Record<string, string>,
): Promise<string> {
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
  if (code !== 0) throw new Error(`${failure}\n${stdout}${stderr}`.trimEnd());
  return stdout;
}

/** Exercise the operator CLI with Bun's request tracing enabled, without echoing a failed trace. */
function checkAdminLogging(root: string, host: Host, operatorToken: string, actorId: string) {
  const result = Bun.spawnSync(["bun", "tools/admin.ts", "actor", "list"], {
    cwd: root,
    env: {
      ...baseEnv(),
      BRICOLE_URL: host.url,
      OPERATOR_TOKEN: operatorToken,
      BUN_CONFIG_VERBOSE_FETCH: "curl",
    },
  });
  if (result.stdout.includes(operatorToken) || result.stderr.includes(operatorToken))
    throw new Error("admin actor list printed the operator token with request tracing enabled.");
  if (result.exitCode !== 0 || !result.stdout.includes(actorId))
    throw new Error("admin actor list did not return the proof actor.");
}

/** An /admin call with the run's operator token. */
async function admin(
  host: Host,
  operatorToken: string,
  path: string,
  body: unknown,
): Promise<Record<string, unknown>> {
  const response = await local(`${host.url}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      ...(host.hostname ? { Host: host.hostname } : {}),
      Authorization: `Bearer ${operatorToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const answer = record(await response.json().catch(() => undefined));
  if (!response.ok || answer === undefined) throw new Error(`${path} answered ${response.status}.`);
  return answer;
}

/** The run's fictional actor: its ID, for a local browser session, and its pat_ token. */
type ProofActor = { readonly id: string; readonly token: string };

/**
 * A fictional service actor with a pat_ token: by default a creator, which may create artifacts;
 * with `hostRole: "admin"`, one that may also grant for the whole host.
 */
export async function proofActor(
  host: Host,
  operatorToken: string,
  role: { label: string; hostRole: "creator" | "admin" } = {
    label: "Proof Run Test Agent",
    hostRole: "creator",
  },
): Promise<ProofActor> {
  const created = await admin(host, operatorToken, "/admin/actors", role);
  const id = record(created["actor"])?.["id"];
  if (typeof id !== "string") throw new Error("/admin/actors answered no actor ID.");
  const issued = await admin(host, operatorToken, `/admin/actors/${id}/tokens`, {});
  if (typeof issued["token"] !== "string") throw new Error("/admin answered no token.");
  return { id, token: issued["token"] };
}

/** A call to one operation over HTTP with the proof actor's token. */
async function call(
  host: Host,
  token: string,
  name: string,
  params: Record<string, string>,
  init: { headers?: Record<string, string>; body?: unknown } = {},
): Promise<Response> {
  const { method, path } = route(name, params);
  return local(`${host.url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

async function readHead(host: Host, token: string, artifact: string): Promise<Revision> {
  const response = await call(host, token, "read", { artifact });
  if (!response.ok) throw new Error(`read answered ${response.status}.`);
  return ArtifactRevision.parse(await response.json());
}

function sha256(bytes: Uint8Array): string {
  return `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;
}

/** One JSON-RPC message, or undefined for text that is not one. */
function message(text: string): Record<string, unknown> | undefined {
  try {
    return record(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/**
 * The answer to JSON-RPC request `id`, from a JSON body or a text/event-stream. A stream is read
 * event by event until that answer arrives, so a server that keeps it open is not waited on to the
 * end; past `deadline` milliseconds the wait fails. A body that ends without it answers undefined.
 */
export async function rpcAnswer(
  response: Response,
  id: number,
  deadline: number,
): Promise<Record<string, unknown> | undefined> {
  const reader = response.body?.getReader();
  if (reader === undefined) return undefined;
  const stream = (response.headers.get("Content-Type") ?? "").includes("text/event-stream");
  const decoder = new TextDecoder();
  let buffered = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`No answer to request ${id} within ${deadline} ms.`)),
      deadline,
    );
  });
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), expired]);
      if (!done) buffered += decoder.decode(value, { stream: true });
      if (stream) {
        // Events end with an empty line; each one's data lines join into one JSON message.
        const events = buffered.split(/\r?\n\r?\n/);
        buffered = done ? "" : (events.pop() ?? "");
        for (const event of events) {
          const data = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart())
            .join("\n");
          if (message(data)?.["id"] === id) return message(data);
        }
      }
      if (done) {
        const whole = stream ? undefined : message(buffered);
        return whole?.["id"] === id ? whole : undefined;
      }
    }
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => undefined);
  }
}

/** How long one MCP answer may take before the proof gives up on it. */
const rpcDeadline = 30_000;

/** Initializes an MCP endpoint and returns its session-aware POST function. */
export async function connectMcp(endpoint: string, token: string, hostname?: string) {
  let session: string | undefined;
  const post = async (body: Record<string, unknown>) => {
    const response = await local(endpoint, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...(hostname ? { Host: hostname } : {}),
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(session === undefined ? {} : { "Mcp-Session-Id": session }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
    });
    session = response.headers.get("Mcp-Session-Id") ?? session;
    return response;
  };
  const init = await post({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "bricole-proof", version: "1" },
    },
  });
  if (!init.ok || (await rpcAnswer(init, 1, rpcDeadline))?.["result"] === undefined)
    throw new Error(`${endpoint} did not initialize (${init.status}).`);
  await post({ method: "notifications/initialized" });
  return post;
}

/** An agent with only an artifact ID must see the same callable names and app schemas in both clients. */
async function inspectChecked(
  dir: string,
  host: Host,
  token: string,
  artifact: string,
  tool: string,
) {
  const post = await connectMcp(`${host.url}/mcp`, token);
  const request = async (id: number, name: string, args: Record<string, unknown>) => {
    const response = await post({
      id,
      method: "tools/call",
      params: { name, arguments: { artifact, ...args } },
    });
    const result = record((await rpcAnswer(response, id, rpcDeadline))?.["result"]);
    const body = record(result?.["structuredContent"]);
    if (!response.ok || result?.["isError"] === true || body === undefined)
      throw new Error(`${name} failed over /mcp (${response.status}).`);
    return body;
  };
  const inspected = await request(2, "inspect_artifact", {});
  const cli = await publishCliOk(dir, host, token, [
    "call",
    "inspect_artifact",
    "--artifact",
    artifact,
  ]);
  if (!isDeepStrictEqual(cli, inspected))
    throw new Error("inspect_artifact differs between bricole call and MCP.");
  const names = inspected["operations"];
  const tools = record(inspected["tools"])?.["list"];
  if (
    !Array.isArray(names) ||
    !names.some((item) => record(item)?.["name"] === "call_artifact_tool") ||
    !Array.isArray(tools) ||
    !tools.some((item) => record(item)?.["name"] === tool && record(item)?.["inputSchema"])
  )
    throw new Error(`inspect_artifact did not show how to call ${tool}.`);
  await request(3, "call_artifact_tool", { name: tool, arguments: {} });
}

/** Calls one of the template's tools over the artifact's own MCP endpoint; answers its result. */
async function callTool(
  host: Host,
  token: string,
  artifact: string,
  tool: string,
  args: unknown = {},
): Promise<Record<string, unknown>> {
  const post = await connectMcp(`${host.url}/a/${encodeURIComponent(artifact)}/mcp`, token);
  const answer = await post({
    id: 2,
    method: "tools/call",
    params: { name: tool, arguments: args },
  });
  const result = record((await rpcAnswer(answer, 2, rpcDeadline))?.["result"]);
  if (!answer.ok || result === undefined || result["isError"] === true)
    throw new Error(`${tool} over /a/{id}/mcp did not answer a result (${answer.status}).`);
  return result;
}

/** A browser session for the actor through /auth/dev, and the CSRF token its artifact page holds. */
async function browserSession(
  host: Host,
  actor: string,
  artifact: string,
): Promise<{ cookie: string; csrf: string }> {
  const signIn = await local(`${host.url}/auth/dev?actor=${actor}&next=/`, {
    redirect: "manual",
  });
  const cookie = signIn.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  if (cookie === "") throw new Error(`/auth/dev started no session (${signIn.status}).`);
  const page = await local(`${host.url}/a/${encodeURIComponent(artifact)}`, {
    headers: { Cookie: cookie, Accept: "text/html" },
  });
  const csrf = (await page.text()).match(/<meta name="bricole-csrf" content="([^"]+)">/)?.[1];
  if (csrf === undefined)
    throw new Error(`The artifact page carries no CSRF token (${page.status}).`);
  return { cookie, csrf };
}

/**
 * Page-relayed tool calls through the real HTTP path: a call the shell relays from a page, with the session, the
 * page's CSRF token and Bricole-From-Artifact, reaches `tool` only if it opted in for pages, and
 * is refused with any other credential; a relayed listing read needs the page's token.
 */
async function relayChecked(
  host: Host,
  actor: ProofActor,
  artifact: string,
  tool: string,
): Promise<void> {
  const discovered = record(await (await call(host, actor.token, "discover", { artifact })).json());
  const listed = record(discovered?.["tools"])?.["list"];
  const entry = Array.isArray(listed)
    ? listed.map(record).find((candidate) => candidate?.["name"] === tool)
    : undefined;
  if (entry === undefined) throw new Error(`discover lists no ${tool}.`);
  const { cookie, csrf } = await browserSession(host, actor.id, artifact);
  const relayed = { "Bricole-From-Artifact": artifact, "X-Bricole-CSRF": csrf };
  const asSession = await local(`${host.url}${route("callTool", { artifact, name: tool }).path}`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      Origin: host.url,
      "Content-Type": "application/json",
      ...relayed,
    },
    body: "{}",
  });
  const expected = entry["pages"] === true ? 200 : 403;
  if (asSession.status !== expected)
    throw new Error(
      `${tool} relayed from a page answered ${asSession.status}, not ${expected}: ${await asSession.text()}`,
    );
  const asToken = await call(
    host,
    actor.token,
    "callTool",
    { artifact, name: tool },
    { headers: relayed, body: {} },
  );
  if (asToken.status !== 403)
    throw new Error(`${tool} relayed with a pat_ token answered ${asToken.status}, not 403.`);
  const listing = (token: string) =>
    local(`${host.url}/api/artifacts?relation=owned`, {
      headers: { Cookie: cookie, ...relayed, "X-Bricole-CSRF": token },
    });
  const [right, wrong] = await Promise.all([listing(csrf), listing(`${csrf}x`)]);
  const codes = await Promise.all(
    [right, wrong].map(
      async (response) =>
        `${response.status} ${String(record(await response.json().catch(() => undefined))?.["error"])}`,
    ),
  );
  // This page asks to list nothing, so its own token is refused too, as forbidden rather than
  // csrf: the token is checked first. listingChecked proves the granted path.
  if (codes[0] !== "403 forbidden" || codes[1] !== "403 csrf")
    throw new Error(
      `A relayed listing answered ${codes[0]} with the page's token and ${codes[1]} with another, not 403 forbidden and 403 csrf.`,
    );
}

/** An actor ID as the protocol writes one: what a share-link visitor must never be sent. */
const actorId = /act_[a-z2-7]{26}/;

/** A record's public fields: the strings, numbers and booleans it holds at its top level. */
type Fields = Readonly<Record<string, string | number | boolean>>;

/**
 * The first record of a template's seed file: the first object in the first list among the file's
 * top-level values, as `{entries: [...]}` would hold them, with its public fields.
 */
export function seededRecord(seed: unknown): Fields | undefined {
  const list = Object.values(record(seed) ?? {}).find(Array.isArray);
  const first = record(list?.[0]);
  if (first === undefined) return undefined;
  const fields = Object.entries(first).filter(
    (entry): entry is [string, string | number | boolean] =>
      ["string", "number", "boolean"].includes(typeof entry[1]),
  );
  return fields.length === 0 ? undefined : Object.fromEntries(fields);
}

/** Whether some object anywhere in `value` holds every one of `fields` with the same value. */
export function holdsRecord(value: unknown, fields: Fields): boolean {
  if (Array.isArray(value)) return value.some((item) => holdsRecord(item, fields));
  const object = record(value);
  if (object === undefined) return false;
  if (Object.entries(fields).every(([key, field]) => object[key] === field)) return true;
  return Object.values(object).some((item) => holdsRecord(item, fields));
}

/** The host's own refusal of a visitor's write, answered on the visitor origin before app code. */
const readOnlyRefusal = {
  error: "forbidden",
  message: "A shared link opens this app read only.",
};

/** Throws when `body`, an answer to a share-link visitor, names an actor. */
function namesNoActor(what: string, body: string): void {
  if (actorId.test(body)) throw new Error(`${what} named an actor to a share-link visitor.`);
}

/** The `name=value` pairs a response sets, for a Cookie header to the same origin. */
function cookiesOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
}

const unescapeAttribute = (text: string) =>
  text
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/**
 * Link access through the real HTTP path, as a browser holding the link: the owner turns the share
 * link on; the link's secret, from its fragment, is exchanged at `POST /s/{id}` with the host's
 * Origin for the host's visit cookie; the frame's entry page hands a visit ticket to the visitor
 * origin, `view-<26>`, whose `/__bricole/enter` sets that origin's cookie. There the context is the
 * anonymous viewer, `visit` answers 200 with what `shows` names, and a POST to it is the host's own
 * read-only refusal, before app code. No answer on the way names an actor. Answers the read's size.
 * No secret, ticket, cookie or body is ever put in an error.
 */
async function visitChecked(
  host: Host,
  token: string,
  artifact: string,
  visit: string,
  shows: { readonly record: Fields } | { readonly digest: string },
): Promise<number> {
  const link = ShareLink.parse(
    await answered(
      await call(host, token, "setShareLink", { artifact }, { body: { enabled: true } }),
      200,
      "setShareLink",
    ),
  );
  if (link.url === null) throw new Error("setShareLink answered a link that is on without a URL.");
  const secret = new URL(link.url).hash.slice(1);
  const form = { "Content-Type": "application/x-www-form-urlencoded" };
  const exchanged = await local(`${host.url}/s/${encodeURIComponent(artifact)}`, {
    method: "POST",
    headers: { ...form, Origin: host.url },
    body: new URLSearchParams({ secret }),
  });
  if (exchanged.status !== 204)
    throw new Error(`The link's exchange answered ${exchanged.status}, not 204.`);
  const hostCookie = cookiesOf(exchanged);
  if (!hostCookie.startsWith("__Host-bricole_visit_"))
    throw new Error("The link's exchange set no visit cookie.");
  const entry = await local(`${host.url}/a/${encodeURIComponent(artifact)}/entry`, {
    headers: { Cookie: hostCookie, Accept: "text/html" },
  });
  const page = await entry.text();
  namesNoActor("The entry page", page);
  const action = page.match(/<form method="post" action="([^"]+)">/)?.[1];
  const ticket = page.match(/name="visit" value="([^"]+)"/)?.[1];
  if (entry.status !== 200 || action === undefined || ticket === undefined)
    throw new Error(`The entry page answered ${entry.status} without a visit's handover.`);
  // The run's APPS_DOMAIN is the host's own `localhost:<port>`, with no label suffix.
  const hostUrl = new URL(host.url);
  const expected = `${hostUrl.protocol}//view-${artifact.slice("art_".length)}.${hostUrl.host}/__bricole/enter`;
  if (unescapeAttribute(action) !== expected)
    throw new Error(
      "The entry page hands the visit somewhere other than this artifact's visitor origin.",
    );
  const enter = new URL(expected);
  const entered = await local(enter.href, {
    method: "POST",
    redirect: "manual",
    headers: { ...form, Origin: host.url },
    body: new URLSearchParams({ visit: unescapeAttribute(ticket), path: "/" }),
  });
  if (entered.status !== 303)
    throw new Error(`The visitor origin's enter answered ${entered.status}, not 303.`);
  const viewCookie = cookiesOf(entered);
  if (!viewCookie.startsWith("__Host-bricole_visit="))
    throw new Error("The visitor origin's enter set no visit cookie.");
  const asVisitor = (path: string, init: RequestInit = {}) =>
    local(`${enter.origin}${path}`, {
      ...init,
      headers: {
        Cookie: viewCookie,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  const context = await asVisitor("/__bricole/context");
  const contextText = await context.text();
  namesNoActor("The visitor's context", contextText);
  const viewer = record(record(JSON.parse(contextText) as unknown)?.["viewer"]);
  const actions = Array.isArray(viewer?.["actions"]) ? viewer["actions"].toSorted() : [];
  if (
    context.status !== 200 ||
    viewer?.["kind"] !== "anonymous" ||
    "id" in viewer ||
    "label" in viewer ||
    actions.join(" ") !== "artifact.read data.read"
  )
    throw new Error(
      `The visitor's context answered ${context.status} without an anonymous viewer holding artifact.read and data.read.`,
    );
  const read = await asVisitor(visit);
  const body = await read.text();
  namesNoActor(`The visitor's read of ${visit}`, body);
  if (read.status !== 200)
    throw new Error(`The visitor's read of ${visit} answered ${read.status}, not 200.`);
  if ("record" in shows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = undefined;
    }
    if (!holdsRecord(parsed, shows.record))
      throw new Error(
        `The visitor's read of ${visit} lacks the seed's first record with its public fields.`,
      );
  } else if (sha256(new TextEncoder().encode(body)) !== shows.digest)
    throw new Error(`The visitor's read of ${visit} is not the published entry's bytes.`);
  const write = await asVisitor(visit, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const refusal = await write.text();
  namesNoActor(`The visitor's write to ${visit}`, refusal);
  const said = record(JSON.parse(refusal || "null") as unknown);
  if (
    write.status !== 403 ||
    said?.["error"] !== readOnlyRefusal.error ||
    said["message"] !== readOnlyRefusal.message
  )
    throw new Error(
      `The visitor's write to ${visit} answered ${write.status}, not the host's read-only 403.`,
    );
  return new TextEncoder().encode(body).length;
}

/** A relayed listing: the page's request as the shell sends it, with the viewer's session. */
async function relayedListing(
  host: Host,
  session: { cookie: string; csrf: string },
  page: string,
  relation: "owned" | "shared",
  property: readonly string[] = [],
): Promise<{ status: number; body: unknown }> {
  const query = new URLSearchParams({ relation });
  for (const filter of property) query.append("property", filter);
  const response = await local(`${host.url}/api/artifacts?${query}`, {
    headers: {
      Cookie: session.cookie,
      "Bricole-From-Artifact": page,
      "X-Bricole-CSRF": session.csrf,
    },
  });
  return {
    status: response.status,
    body: await response.json().catch(() => undefined),
  };
}

/**
 * The IDs of a successful listing, parsed as the protocol's ArtifactList: a body that is not one,
 * or that has another page, fails rather than reading as empty. The check's few rows fit one page.
 */
function listedIds(body: unknown, what: string): string[] {
  const list = ArtifactList.safeParse(body);
  if (!list.success) throw new Error(`${what}: the listing is not an ArtifactList.`);
  if (list.data.nextCursor !== null) throw new Error(`${what}: the listing has a next page.`);
  return list.data.artifacts.map((row) => row.id);
}

/** A static manifest of one inline page titled `title`, and the content that carries its bytes. */
export function onePage(title: string) {
  const html = `<!doctype html><title>${title}</title><p>${title}</p>`;
  const bytes = new TextEncoder().encode(html);
  const digest = sha256(bytes);
  return {
    manifest: {
      entry: "index.html",
      files: [
        {
          path: "index.html",
          digest,
          size: bytes.length,
          type: "text/html; charset=utf-8",
        },
      ],
    },
    content: { [digest]: { utf8: html } },
  };
}

/** Creates a one-page static artifact as `token`, its manifest extended by `extra`. */
async function createPage(
  host: Host,
  token: string,
  title: string,
  extra: Record<string, unknown> = {},
): Promise<Revision> {
  const { manifest, content } = onePage(title);
  const response = await call(
    host,
    token,
    "createArtifact",
    {},
    { body: { title, manifest: { ...manifest, ...extra }, content } },
  );
  if (response.status !== 201)
    throw new Error(`createArtifact answered ${response.status}: ${await response.text()}`);
  return ArtifactRevision.parse(await response.json());
}

/** The body of `response`, which must have answered `status`. */
async function answered(response: Response, status: number, what: string): Promise<unknown> {
  const body: unknown = await response.json().catch(() => undefined);
  if (response.status !== status)
    throw new Error(`${what} answered ${response.status}, not ${status}: ${JSON.stringify(body)}`);
  return body;
}

/** The key the listing check tags with, and the scope its page asks for. */
const scopeKey = "project";
const scope = [`${scopeKey}=apollo`];

/**
 * A page's listing through the real relay: a page that declares `listing` is refused
 * until someone allows it; an admin's host-wide grant lets it list within the declared scope only,
 * in both relations, the page's own filters narrow that, and it never lists itself; removing the
 * grant, or a republish that asks for another scope, refuses it again. The viewer is the run's
 * actor, a creator; `grantor`, an admin, also shares two artifacts with it. Every title and value
 * is fictional.
 */
async function listingChecked(host: Host, viewer: ProofActor, grantor: ProofActor): Promise<void> {
  await answered(
    await call(
      host,
      grantor.token,
      "defineProperty",
      { key: scopeKey },
      { body: { key: scopeKey, name: "Project", cardinality: "many" } },
    ),
    200,
    `Defining ${scopeKey}`,
  );
  const page = await createPage(host, viewer.token, "Listing home", {
    listing: { property: scope },
  });
  if (JSON.stringify(page.manifest.listing) !== JSON.stringify({ property: scope }))
    throw new Error("The created head does not carry the listing it declared.");
  const inScope = await createPage(host, viewer.token, "Listing in scope");
  const outOfScope = await createPage(host, viewer.token, "Listing out of scope");
  const sharedIn = await createPage(host, grantor.token, "Shared listing in scope");
  const sharedOut = await createPage(host, grantor.token, "Shared listing out of scope");
  const tag = async (token: string, artifact: string, value: string) =>
    answered(
      await call(
        host,
        token,
        "setProperty",
        { artifact, key: scopeKey },
        { body: { add: [value] } },
      ),
      200,
      `Tagging ${artifact}`,
    );
  // The page is in scope too, so only the host's own exclusion keeps it out of its listing.
  await tag(viewer.token, page.id, "apollo");
  await tag(viewer.token, inScope.id, "apollo");
  await tag(viewer.token, outOfScope.id, "gemini");
  await tag(grantor.token, sharedIn.id, "apollo");
  await tag(grantor.token, sharedOut.id, "gemini");
  for (const shared of [sharedIn, sharedOut])
    await answered(
      await call(
        host,
        grantor.token,
        "grant",
        { artifact: shared.id, actor: viewer.id },
        { body: { role: "viewer" } },
      ),
      200,
      `Sharing ${shared.id}`,
    );
  // The listing index follows tags and shares a moment later: wait until the viewer's own
  // listings show every artifact by its tag, out of scope included, so its later absence counts.
  const expectations = [
    ["owned", `${scopeKey}=apollo`, [page.id, inScope.id]],
    ["owned", `${scopeKey}=gemini`, [outOfScope.id]],
    ["shared", `${scopeKey}=apollo`, [sharedIn.id]],
    ["shared", `${scopeKey}=gemini`, [sharedOut.id]],
  ] as const;
  for (const [relation, filter, ids] of expectations)
    for (let tries = 0; ; tries++) {
      const plain = await local(
        `${host.url}/api/artifacts?${new URLSearchParams({ relation, property: filter })}`,
        { headers: { Authorization: `Bearer ${viewer.token}` } },
      );
      const what = `The viewer's ${relation} listing of ${filter}`;
      const listed = listedIds(await answered(plain, 200, what), what);
      if (ids.every((id) => listed.includes(id))) break;
      if (tries === 100) throw new Error(`${what} never showed ${ids.join(", ")}.`);
      await Bun.sleep(100);
    }
  const session = await browserSession(host, viewer.id, page.id);
  const refused = async (what: string) => {
    for (const relation of ["owned", "shared"] as const) {
      const answer = await relayedListing(host, session, page.id, relation);
      if (answer.status !== 403 || record(answer.body)?.["error"] !== "forbidden")
        throw new Error(
          `${what}, the relayed ${relation} listing answered ${answer.status}, not 403 forbidden.`,
        );
    }
  };
  const lists = async (
    relation: "owned" | "shared",
    property: readonly string[],
    expected: readonly string[],
    what: string,
  ) => {
    const answer = await relayedListing(host, session, page.id, relation, property);
    if (answer.status !== 200)
      throw new Error(`${what}, the relayed ${relation} listing answered ${answer.status}.`);
    const listed = listedIds(answer.body, what);
    if (JSON.stringify(listed) !== JSON.stringify(expected))
      throw new Error(
        `${what}, the relayed ${relation} listing answered ${JSON.stringify(listed)}, not ${JSON.stringify(expected)}.`,
      );
  };
  /** Everything the grant allows: one in-scope artifact in each relation, never the page. */
  const allowed = async (what: string) => {
    await lists("owned", [], [inScope.id], what);
    await lists("shared", [], [sharedIn.id], what);
  };
  const grant = (token: string, artifact: string, body?: unknown) =>
    call(host, token, "setListingGrant", { artifact }, body === undefined ? {} : { body });
  await refused("Before any grant");
  await answered(await grant(viewer.token, page.id), 403, "A creator's host-wide grant");
  await answered(
    await grant(grantor.token, page.id, { property: [] }),
    400,
    "A grant naming its own scope",
  );
  await answered(
    await grant(grantor.token, inScope.id),
    400,
    "A grant on a page that declares no listing",
  );
  const granted = record(
    record(await answered(await grant(grantor.token, page.id), 200, "The admin's grant"))?.[
      "grant"
    ],
  );
  if (JSON.stringify(granted?.["scope"]) !== JSON.stringify(scope))
    throw new Error(`The grant's scope is ${JSON.stringify(granted?.["scope"])}, not the head's.`);
  const all = record(
    await answered(
      await call(host, grantor.token, "listListingGrants", {}),
      200,
      "Listing the host-wide grants",
    ),
  );
  const grants = Array.isArray(all?.["grants"]) ? all["grants"].map(record) : [];
  if (!grants.some((row) => row?.["artifact"] === page.id))
    throw new Error("The host-wide grants do not list the page's grant.");
  await allowed("After the grant");
  await lists("owned", scope, [inScope.id], "Filtered to the granted value");
  await lists("shared", scope, [sharedIn.id], "Filtered to the granted value");
  await lists("owned", [`!${scopeKey}`], [], "Narrowed to untagged artifacts");
  await lists("owned", [`${scopeKey}=gemini`], [], "Asking for a value outside the grant");
  await lists("shared", [`${scopeKey}=gemini`], [], "Asking for a value outside the grant");
  await answered(
    await call(host, grantor.token, "removeListingGrant", {
      artifact: page.id,
    }),
    200,
    "Removing the grant",
  );
  await refused("After the grant was removed");
  await answered(
    await call(host, grantor.token, "removeListingGrant", {
      artifact: page.id,
    }),
    404,
    "Removing it again",
  );
  // A republish that asks for another scope needs fresh consent: the copied scope stops answering.
  await answered(await grant(grantor.token, page.id), 200, "Granting again");
  await allowed("After granting again");
  const republished = PublishAnswer.parse(
    await answered(
      await call(
        host,
        viewer.token,
        "publish",
        { artifact: page.id },
        {
          headers: { "If-Match": `"r${page.revision}"` },
          body: {
            manifest: {
              ...onePage("Listing home").manifest,
              listing: { property: [] },
            },
          },
        },
      ),
      200,
      "Republishing with a wider scope",
    ),
  );
  if (JSON.stringify(republished.manifest.listing) !== JSON.stringify({ property: [] }))
    throw new Error("The republished head does not carry the wider listing it declared.");
  // The index's copy of the head follows the publish a moment later, but the relay also asks the
  // page's own head, so the old scope stops answering as soon as the publish has answered.
  await refused("Right after the page asked for a wider scope");
  // A host-wide grant made now takes the head's new scope, not the index's copy of the old one.
  const wider = record(
    record(await answered(await grant(grantor.token, page.id), 200, "Granting the wider scope"))?.[
      "grant"
    ],
  );
  if (JSON.stringify(wider?.["scope"]) !== "[]")
    throw new Error(`The wider grant's scope is ${JSON.stringify(wider?.["scope"])}, not [].`);
  await answered(
    await call(host, grantor.token, "removeListingGrant", { artifact: page.id }),
    200,
    "Removing the wider grant",
  );
  await refused("After the page asked for a wider scope");
}

/**
 * An instance's listing: a based instance asks what the base revision it
 * serves asks, and its grant is its own. A one-page base declaring `listing: {}`, built here, is
 * released and a follower created from it, which declares nothing itself; its first serve, by
 * discover, brings the base's request to the listing index. Its relayed listing is refused, an
 * admin's host-wide grant on it then succeeds and lets it list, never itself; with that grant
 * removed it is refused again, and the viewer's own Allow form lets it list again.
 */
async function instanceListingChecked(
  host: Host,
  viewer: ProofActor,
  grantor: ProofActor,
): Promise<void> {
  const channel = "stable";
  const base = await createPage(host, viewer.token, "Listing base", { listing: {} });
  // Any catalog template's directory runs the workspace's bricole.
  const templates = join(import.meta.dir, "..", "templates");
  const first = (await readdir(templates, { withFileTypes: true })).find((entry) =>
    entry.isDirectory(),
  );
  if (first === undefined) throw new Error("No template directory runs bricole.");
  const dir = join(templates, first.name);
  await release(dir, host, viewer.token, base.id, channel, base.revision);
  const instance = ArtifactRevision.parse(
    await answered(
      await call(
        host,
        viewer.token,
        "createArtifact",
        {},
        {
          body: {
            title: "Listing instance",
            manifest: { files: [], base: { artifact: base.id, channel } },
          },
        },
      ),
      201,
      "Creating an instance of the listing base",
    ),
  );
  if (instance.manifest.listing !== undefined)
    throw new Error("The instance's own manifest carries a listing.");
  await answered(
    await call(host, viewer.token, "discover", { artifact: instance.id }),
    200,
    "Discovering the instance",
  );
  const state = await baseStateOf(host, viewer.token, instance.id);
  if (state.serving !== base.revision)
    throw new Error(`The instance serves r${state.serving ?? "nothing"}, not r${base.revision}.`);
  const session = await browserSession(host, viewer.id, instance.id);
  const refused = async (what: string) => {
    const answer = await relayedListing(host, session, instance.id, "owned");
    if (answer.status !== 403 || record(answer.body)?.["error"] !== "forbidden")
      throw new Error(`${what}, the instance's relayed listing answered ${answer.status}.`);
  };
  const lists = async (what: string) => {
    const answer = await relayedListing(host, session, instance.id, "owned");
    if (answer.status !== 200)
      throw new Error(`${what}, the instance's relayed listing answered ${answer.status}.`);
    const listed = listedIds(answer.body, what);
    if (!listed.includes(base.id) || listed.includes(instance.id))
      throw new Error(
        `${what}, the instance's relayed listing answered ${JSON.stringify(listed)}.`,
      );
  };
  await refused("Before any grant on the instance");
  // The host-wide grant takes the scope the instance's head asks for as it serves, its base's.
  const given = record(
    record(
      await answered(
        await call(host, grantor.token, "setListingGrant", { artifact: instance.id }),
        200,
        "A host-wide grant on the instance",
      ),
    )?.["grant"],
  )?.["scope"];
  if (JSON.stringify(given) !== "[]")
    throw new Error(`The instance's grant has scope ${JSON.stringify(given)}, not [].`);
  // The listing index holds the instance's request once its first serve is delivered, a moment
  // after; until then the relayed listing is refused, never answered in another scope.
  for (let tries = 0; ; tries++) {
    const answer = await relayedListing(host, session, instance.id, "owned");
    if (answer.status === 200) break;
    if (answer.status !== 403 || tries === 100)
      throw new Error(`After the admin's grant, the instance's listing answered ${answer.status}.`);
    await Bun.sleep(100);
  }
  await lists("After the admin's grant on the instance");
  await answered(
    await call(host, grantor.token, "removeListingGrant", { artifact: instance.id }),
    200,
    "Removing the instance's grant",
  );
  await refused("After the instance's grant was removed");
  const allow = await local(`${host.url}/listing-grants/allow`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: session.cookie,
      Origin: host.url,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ csrf: session.csrf, artifact: instance.id, scope: "[]" }),
  });
  if (allow.status !== 303) throw new Error(`The instance's Allow form answered ${allow.status}.`);
  await lists("After the viewer allowed the instance");
}

/**
 * Republishes a server head's manifest with `files` added, which this host refuses at publish
 * step 3 with 400 invalid-request naming manifest.bindings, leaving the head where it was.
 */
async function filesRefused(host: Host, token: string, head: Revision): Promise<void> {
  const bindings = [...(head.manifest.bindings ?? []), "files"];
  const response = await call(
    host,
    token,
    "publish",
    { artifact: head.id },
    {
      headers: { "If-Match": `"r${head.revision}"` },
      body: { manifest: { ...head.manifest, bindings } },
    },
  );
  const answer = record(await response.json().catch(() => undefined));
  const issues = Array.isArray(answer?.["issues"]) ? answer["issues"] : [];
  if (
    response.status !== 400 ||
    answer?.["error"] !== "invalid-request" ||
    !issues.some((issue) => record(issue)?.["path"] === "manifest.bindings")
  )
    throw new Error(
      `A manifest declaring files answered ${response.status}, not 400 naming manifest.bindings.`,
    );
  const after = await readHead(host, token, head.id);
  if (after.revision !== head.revision) throw new Error("The refused publish moved the head.");
}

/** What one `bricole` run printed, and how it exited. */
type CliRun = { readonly stdout: string; readonly stderr: string; readonly code: number };

/**
 * Runs `bricole` as a command from the template's directory, which is how a builder agent
 * reaches it, with the host and the agent token in its environment: the CLI reads BRICOLE_TOKEN
 * from there only, so the token is never an argument.
 */
async function publishCli(
  dir: string,
  host: Host,
  token: string,
  args: readonly string[],
  bin: readonly string[] = ["bun", "run", "bricole"],
): Promise<CliRun> {
  const child = Bun.spawn([...bin, ...args], {
    cwd: dir,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    // The CLI trusts the local host's self-signed certificate for this run only.
    env: {
      ...process.env,
      BRICOLE_URL: host.url,
      BRICOLE_TOKEN: token,
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
    },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

/** The one JSON object a `--json` run printed, or a failure naming the command. */
function cliJson(ran: CliRun, what: string): Record<string, unknown> {
  let printed: unknown;
  try {
    printed = JSON.parse(ran.stdout);
  } catch {
    printed = undefined;
  }
  const answer = record(printed);
  if (answer === undefined)
    throw new Error(
      `bricole ${what} did not print one JSON object (exit ${ran.code}).\n${ran.stderr}`.trimEnd(),
    );
  return answer;
}

/** Runs a `--json` command that must succeed, and answers what it printed. */
async function publishCliOk(
  dir: string,
  host: Host,
  token: string,
  args: readonly string[],
): Promise<Record<string, unknown>> {
  const ran = await publishCli(dir, host, token, [...args, "--json"]);
  const answer = cliJson(ran, args.join(" "));
  if (ran.code !== 0)
    throw new Error(
      `bricole ${args.join(" ")} failed (exit ${ran.code}): ${JSON.stringify(answer["error"])}.`,
    );
  return answer;
}

/**
 * Publishes one template with `bricole publish --json`, run from the template's directory
 * with the host and token in its environment. The title is the run's, so it names no template.
 */
async function push(
  dir: string,
  host: Host,
  token: string,
  args: readonly string[] = [],
): Promise<PushLog> {
  const { stdout, stderr, code } = await publishCli(dir, host, token, [
    "publish",
    "--json",
    "--title",
    "Proof run",
    ...args,
  ]);
  const log = parseLog(stdout);
  if (typeof log === "string" || code !== 0)
    throw new Error(
      `bricole publish failed (exit ${code}). ${typeof log === "string" ? log : ""}\n${stderr}`.trimEnd(),
    );
  return log;
}

/** The head's `baseState`, which only a read of a based head carries. */
async function baseStateOf(host: Host, token: string, artifact: string): Promise<BaseState> {
  const response = await call(host, token, "read", { artifact });
  if (!response.ok) throw new Error(`read answered ${response.status}.`);
  const state = record(await response.json())?.["baseState"];
  if (state === undefined) throw new Error("The instance's head read carries no baseState.");
  return BaseState.parse(state);
}

/** The table the proof's second base revision adds, by a migration no release before it ran. */
const releaseTable = "proof_release";

/** How long a follower may take to move: its channel memory lasts a minute. */
const moveDeadline = 90_000;

/**
 * Throws unless `tool`'s answer on `artifact` contains every string the template holds there and
 * its structuredContent matches the template's `answers`.
 */
async function holdsChecked(
  host: Host,
  token: string,
  artifact: string,
  tool: string,
  base: NonNullable<Template["base"]>,
  what: string,
): Promise<void> {
  const result = await callTool(host, token, artifact, tool);
  const answer = JSON.stringify(result);
  const lacking = base.holds.filter((each) => !answer.includes(each));
  if (lacking.length > 0)
    throw new Error(`${tool} on the instance ${what} answered without ${lacking.join(", ")}.`);
  if (base.answers === undefined) return;
  const wrong = mismatch(base.answers, result["structuredContent"]);
  if (wrong !== undefined)
    throw new Error(`${tool} on the instance ${what} answered where ${wrong}.`);
}

/** The names of the tables in the artifact's own database, by inspectStorage. */
async function tablesOf(host: Host, token: string, artifact: string): Promise<string[]> {
  const response = await call(host, token, "inspectStorage", { artifact });
  if (!response.ok) throw new Error(`inspectStorage answered ${response.status}.`);
  return TableList.parse(await response.json()).tables.map((table) => table.name);
}

/**
 * Moves `channel` of the base to `revision`, or removes it with `null`, with `bricole call
 * set_release`; the host's answer must name the channel and where it now points.
 */
async function release(
  dir: string,
  host: Host,
  token: string,
  base: string,
  channel: string,
  revision: number | null,
): Promise<void> {
  const args = [
    "call",
    "set_release",
    "--artifact",
    base,
    "--channel",
    channel,
    "--revision",
    String(revision),
  ];
  const answer = await publishCliOk(dir, host, token, args);
  // The operation's own answer schema: a move must also say when and by whom.
  const moved = operation("setRelease").responses[0].body.schema.safeParse(answer);
  if (!moved.success || moved.data.channel !== channel || moved.data.revision !== revision)
    throw new Error(`bricole ${args.join(" ")} answered ${JSON.stringify(answer)}.`);
}

/** The base's channels and their revisions, by `bricole call list_releases`. */
async function releases(
  dir: string,
  host: Host,
  token: string,
  base: string,
): Promise<Map<string, number>> {
  const args = ["call", "list_releases", "--artifact", base];
  const answer = await publishCliOk(dir, host, token, args);
  const listed = operation("listReleases").responses[0].body.schema.safeParse(answer);
  if (!listed.success)
    throw new Error(`bricole ${args.join(" ")} answered ${JSON.stringify(answer)}.`);
  return new Map(listed.data.releases.map((each) => [each.channel, each.revision]));
}

/**
 * The IDs `bricole call list_artifacts` answers for the artifacts you own on `base`, page by page,
 * following `nextCursor` as a caller of `call` must. A cursor the host hands back twice fails
 * rather than loop.
 */
async function instancesListed(
  dir: string,
  host: Host,
  token: string,
  base: string,
): Promise<string[][]> {
  const pages: string[][] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const args = [
      "call",
      "list_artifacts",
      "--relation",
      "owned",
      "--base",
      base,
      ...(cursor === null ? [] : ["--cursor", cursor]),
    ];
    const list = ArtifactList.safeParse(await publishCliOk(dir, host, token, args));
    if (!list.success) throw new Error(`bricole ${args.join(" ")} did not answer an ArtifactList.`);
    pages.push(list.data.artifacts.map((row) => row.id));
    cursor = list.data.nextCursor;
    if (cursor !== null && seen.has(cursor))
      throw new Error(`bricole ${args.join(" ")} answered a nextCursor it had answered before.`);
    if (cursor !== null) seen.add(cursor);
  } while (cursor !== null);
  return pages;
}

/**
 * Requests the follower through its app origin until it serves `revision`, which it learns within
 * a minute of the channel's move. A move the instance records as blocked fails at once.
 */
async function followed(
  host: Host,
  token: string,
  follower: string,
  tool: string,
  revision: number,
): Promise<void> {
  const until = Date.now() + moveDeadline;
  for (;;) {
    await callTool(host, token, follower, tool);
    const state = await baseStateOf(host, token, follower);
    if (state.serving === revision && state.pending === undefined) return;
    const reason = state.pending?.reason;
    if (reason === "migration-failed" || reason === "differs")
      throw new Error(
        `The follower is blocked moving to r${state.pending?.revision}: ${reason}${state.pending?.failed === undefined ? "" : ` (${state.pending.failed.name}: ${state.pending.failed.message})`}.`,
      );
    if (Date.now() > until)
      throw new Error(
        `The follower serves r${state.serving ?? "nothing"} ${moveDeadline / 1000} s after its channel moved to r${revision}.`,
      );
    await Bun.sleep(3_000);
  }
}

/**
 * Publishes the base's next revision: the template's own build and bricole.json, copied, with one
 * migration appended that adds a table. Every earlier migration stays byte for byte, so a follower's
 * history is a prefix of the new list.
 */
async function nextRevision(
  dir: string,
  host: Host,
  token: string,
  template: Template,
  head: Revision,
): Promise<Revision> {
  const work = await mkdtemp(join(tmpdir(), "bricole-proof-release-"));
  try {
    await cp(join(dir, "dist"), join(work, "dist"), { recursive: true });
    const config = record(await Bun.file(join(dir, "bricole.json")).json()) ?? {};
    const migrations = Array.isArray(config["migrations"]) ? config["migrations"] : [];
    const added = "proof/9999_release.sql";
    await Bun.write(
      join(work, "dist", added),
      `CREATE TABLE IF NOT EXISTS \`${releaseTable}\` (\`id\` integer PRIMARY KEY NOT NULL);\n`,
    );
    await Bun.write(
      join(work, "bricole.json"),
      JSON.stringify({ ...config, migrations: [...migrations, added] }),
    );
    const log = await push(dir, host, token, [
      join(work, "dist"),
      "--config",
      join(work, "bricole.json"),
      "--artifact",
      head.id,
    ]);
    const problems = judgeLog(log, template);
    if (problems.length > 0) throw new Error(`\n  ${problems.join("\n  ")}`);
    const next = await readHead(host, token, head.id);
    if (next.revision !== head.revision + 1)
      throw new Error(`The base's next revision is r${next.revision}, not r${head.revision + 1}.`);
    return next;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

/**
 * Proves a template as a base: releases its head on the template's channel, then
 * creates two instances with bricole from an empty folder and a bricole.json holding only
 * `base`, one pinned to the head and one following the channel. Each must ship no file and record
 * the head as its base revision; the template's tool must answer on each over /a/{id}/mcp with
 * what `proof.base.holds` and `answers` name, which is the instance's first serve, after which each
 * serves the head; each serves the head's skill bytes through resources/read; with enough more
 * pinned instances to fill a page, `bricole call list_artifacts` with `base`, its pages followed,
 * must answer exactly all of them over more than one page.
 * The base then publishes a revision adding one migration and releases it:
 * the follower must serve it with the new table, the pinned one must stay without it, and moving
 * the channel back must return the follower with the table kept. A second channel is created and
 * removed, and a release to a revision the base lacks must be refused, all with `bricole`.
 * A base without a database or a skill fails. Answers the summary and the base's head, which the second revision moved.
 */
async function baseChecked(
  dir: string,
  template: Template,
  host: Host,
  token: string,
  head: Revision,
): Promise<{ readonly summary: string; readonly head: Revision }> {
  const { base: proved, tool } = template;
  if (proved === undefined) return { summary: "", head };
  if (tool === undefined) throw new Error("The base names no proof.tool.");
  const { channel, holds } = proved;
  // Each check below runs on every base: one the head cannot support fails rather than skips.
  if (!head.manifest.bindings?.includes("database"))
    throw new Error("The base's head binds no database, so no release can carry a migration.");
  const skillFile = head.manifest.files.find((file) => file.path === head.manifest.skill);
  if (skillFile === undefined)
    throw new Error(
      `The base's head ships no skill${head.manifest.skill === undefined ? "" : ` at ${head.manifest.skill}`}.`,
    );
  await release(dir, host, token, head.id, channel, head.revision);
  if ((await releases(dir, host, token, head.id)).get(channel) !== head.revision)
    throw new Error(`bricole call list_releases does not show ${channel} at r${head.revision}.`);
  const skillResponse = await call(host, token, "readBlob", {
    artifact: head.id,
    digest: skillFile.digest,
  });
  if (!skillResponse.ok)
    throw new Error(`readBlob of the base's skill answered ${skillResponse.status}.`);
  const skillText = await skillResponse.text();
  const pinned = { artifact: head.id, revision: head.revision };
  const following = { artifact: head.id, channel };
  const instances = new Map<typeof pinned | typeof following, string>();
  for (const base of [pinned, following]) {
    const work = await mkdtemp(join(tmpdir(), "bricole-proof-instance-"));
    try {
      await mkdir(join(work, "files"));
      await Bun.write(join(work, "bricole.json"), JSON.stringify({ base }));
      const log = await push(dir, host, token, [
        join(work, "files"),
        "--config",
        join(work, "bricole.json"),
        "--new",
      ]);
      const problems = judgeLog(log, template);
      if (problems.length > 0) throw new Error(`\n  ${problems.join("\n  ")}`);
      const instance = await readHead(host, token, log.artifact);
      const what = base === following ? `following ${channel}` : `pinned to r${head.revision}`;
      if (instance.manifest.files.length > 0)
        throw new Error(`The instance ${what} ships ${instance.manifest.files.length} files.`);
      if (
        instance.base?.artifact !== head.id ||
        instance.base.revision !== head.revision ||
        instance.base.channel !== (base === following ? channel : undefined)
      )
        throw new Error(`The instance ${what} records base ${JSON.stringify(instance.base)}.`);
      await holdsChecked(host, token, instance.id, tool, proved, what);
      const state = await baseStateOf(host, token, instance.id);
      if (state.serving !== head.revision)
        throw new Error(
          `The instance ${what} serves ${state.serving ?? "nothing"}, not r${head.revision}${state.pending === undefined ? "" : ` (pending: ${state.pending.reason})`}.`,
        );
      const post = await connectMcp(`${host.url}/a/${encodeURIComponent(instance.id)}/mcp`, token);
      const listed = await post({ id: 2, method: "skills/list", params: {} });
      const skills = record((await rpcAnswer(listed, 2, rpcDeadline))?.["result"])?.["skills"];
      const uri =
        Array.isArray(skills) && skills.length === 1 ? record(skills[0])?.["uri"] : undefined;
      if (typeof uri !== "string")
        throw new Error(`The instance ${what} lists no skill, though its base names one.`);
      const read = await post({
        id: 3,
        method: "resources/read",
        params: { uri },
      });
      const contents = record((await rpcAnswer(read, 3, rpcDeadline))?.["result"])?.["contents"];
      const text = Array.isArray(contents) ? record(contents[0])?.["text"] : undefined;
      if (text !== skillText)
        throw new Error(
          `resources/read of the instance ${what}'s skill is not the base's ${skillFile.path}.`,
        );
      instances.set(base, instance.id);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }
  // Enough more pinned instances, created over HTTP, that listing by base spans a second page,
  // which the proof reaches by following nextCursor through `call`.
  const pinnedHead = await readHead(host, token, instances.get(pinned) ?? "");
  const extra: string[] = [];
  while (instances.size + extra.length <= listPageSize.default) {
    const batch = Math.min(10, listPageSize.default + 1 - instances.size - extra.length);
    extra.push(
      ...(await Promise.all(
        Array.from({ length: batch }, async () => {
          const made = await call(
            host,
            token,
            "createArtifact",
            {},
            { body: { title: "Proof run", manifest: pinnedHead.manifest } },
          );
          if (!made.ok)
            throw new Error(`createArtifact of a pinned instance answered ${made.status}.`);
          return ArtifactRevision.parse(await made.json()).id;
        }),
      )),
    );
  }
  const expected = [...instances.values(), ...extra].toSorted();
  // Every instance exactly once, spread over at least two pages that each carry some.
  const listedPages = await instancesListed(dir, host, token, head.id);
  const ids = listedPages.flat();
  const listed = ids.toSorted();
  const pages = listedPages.filter((page) => page.length > 0).length;
  if (listed.join() !== expected.join() || new Set(ids).size !== ids.length || pages < 2)
    throw new Error(
      `bricole call list_artifacts with base answered ${ids.length} IDs (${new Set(ids).size} distinct) over ${pages} pages with instances, not its ${expected.length} instances each once over more than one.`,
    );
  const instanceCount = expected.length;
  const created =
    `; as a base, released on ${channel}, two instances with no file, one pinned and one following, each serving r${head.revision}` +
    ` after ${tool} answered with ${holds.length} held strings${proved.answers === undefined ? "" : ` and ${Object.keys(proved.answers).join(", ")} as expected`}, its skill through resources/read, and all ${instanceCount} instances over ${pages} pages by bricole call list_artifacts with base`;
  const follower = instances.get(following);
  const pinnedId = instances.get(pinned);
  if (follower === undefined || pinnedId === undefined)
    throw new Error("The base's instances were not both created.");

  // The channel moves to a revision with one more migration: the follower takes it, the pin stays.
  const next = await nextRevision(dir, host, token, template, head);
  await release(dir, host, token, head.id, channel, next.revision);
  await followed(host, token, follower, tool, next.revision);
  if (!(await tablesOf(host, token, follower)).includes(releaseTable))
    throw new Error(`The follower serves r${next.revision} without its migration's table.`);
  await holdsChecked(host, token, follower, tool, proved, `following ${channel}`);
  await holdsChecked(host, token, pinnedId, tool, proved, `pinned to r${head.revision}`);
  const pinnedState = await baseStateOf(host, token, pinnedId);
  if (pinnedState.serving !== head.revision)
    throw new Error(
      `The pinned instance serves r${pinnedState.serving ?? "nothing"} after ${channel} moved, not r${head.revision}.`,
    );
  if ((await tablesOf(host, token, pinnedId)).includes(releaseTable))
    throw new Error(`The pinned instance ran r${next.revision}'s migration.`);

  // The channel moves back: the follower returns to the older revision, its schema kept.
  await release(dir, host, token, head.id, channel, head.revision);
  await followed(host, token, follower, tool, head.revision);
  if (!(await tablesOf(host, token, follower)).includes(releaseTable))
    throw new Error(`The follower lost r${next.revision}'s table when ${channel} moved back.`);
  await holdsChecked(host, token, follower, tool, proved, `following ${channel}`);

  // A second channel is created and removed, and a release to a revision the base lacks is
  // refused with the host's error, every one through bricole.
  const extraChannel = channel === "proof-extra" ? "proof-other" : "proof-extra";
  await release(dir, host, token, head.id, extraChannel, next.revision);
  const withExtra = await releases(dir, host, token, head.id);
  if (withExtra.get(extraChannel) !== next.revision || withExtra.get(channel) !== head.revision)
    throw new Error(
      `bricole call list_releases answered ${JSON.stringify([...withExtra])} after ${extraChannel} was created at r${next.revision}.`,
    );
  const absent = next.revision + 1000;
  const refusedArgs = [
    "call",
    "set_release",
    "--artifact",
    head.id,
    "--channel",
    extraChannel,
    "--revision",
    String(absent),
  ];
  const refusedRun = await publishCli(dir, host, token, [...refusedArgs, "--json"]);
  const refusal = record(cliJson(refusedRun, refusedArgs.join(" "))["error"]);
  const refusedStatus = refusal?.["status"];
  // `call` prints the host's refusal as it came, so its code and status are the host's own.
  if (
    refusedRun.code !== 1 ||
    refusedStatus !== 404 ||
    refusal?.["code"] !== "not-found" ||
    typeof refusal["message"] !== "string"
  )
    throw new Error(
      `bricole ${refusedArgs.join(" ")} exited ${refusedRun.code} with ${JSON.stringify(refusal)}, not the host's 404 not-found.`,
    );
  if ((await releases(dir, host, token, head.id)).get(extraChannel) !== next.revision)
    throw new Error(`The refused release moved ${extraChannel}.`);
  await release(dir, host, token, head.id, extraChannel, null);
  const without = await releases(dir, host, token, head.id);
  if (without.has(extraChannel) || without.get(channel) !== head.revision)
    throw new Error(
      `bricole call list_releases answered ${JSON.stringify([...without])} after ${extraChannel} was removed.`,
    );
  return {
    summary:
      `${created}; r${next.revision} with one more migration released on ${channel}: the follower moved to it and ran the migration while the pinned one stayed on r${head.revision} without it, ` +
      `and ${channel} moved back returned the follower to r${head.revision} with the migration's table kept; ` +
      `${extraChannel} created and removed, and a release to r${absent} refused ${refusedStatus} ${String(refusal?.["code"])} with the channel unmoved, every release and listing through bricole`,
    head: next,
  };
}

/**
 * Proves two folders linked to one artifact: A's first publish creates it and writes
 * the link; B, holding a copy of that link, publishes over A's revision; A is then refused with
 * newer-revision, naming B's revision as current and its own as expected; A with --replace of B's
 * revision publishes; and B is refused in turn. Each folder lies in the run's state folder, which
 * the signal cleanup removes, and outside the workspace, so `bricole` runs as the workspace's bin from there. Only codes and revision numbers
 * are judged, never the wording. Answers a summary.
 */
async function linkedFoldersChecked(
  root: string,
  work: string,
  host: Host,
  token: string,
): Promise<string> {
  const publishPackage = record(
    await Bun.file(join(root, "packages", "publish", "package.json")).json(),
  );
  const entry = record(publishPackage?.["bin"])?.["bricole"];
  if (typeof entry !== "string")
    throw new Error("packages/publish/package.json names no bricole bin.");
  const bin = ["bun", join(root, "packages", "publish", entry)];
  const scratch = await mkdtemp(join(work, "linked-"));
  try {
    const folders = { a: join(scratch, "a"), b: join(scratch, "b") };
    let step = 0;
    /** One publish from `dir` with a page of its own, so every revision ships new bytes. */
    const publishFrom = async (dir: string, extra: readonly string[] = []) => {
      step += 1;
      await Bun.write(
        join(dir, "dist", "index.html"),
        `<!doctype html><title>Field notes</title><p>Field notes, draft ${step}.</p>\n`,
      );
      await Bun.write(join(dir, "bricole.json"), JSON.stringify({ entry: "index.html" }));
      const ran = await publishCli(
        dir,
        host,
        token,
        ["publish", "--json", "--title", "Proof run linked folders", ...extra],
        bin,
      );
      return { ran, answer: cliJson(ran, `publish from ${dir === folders.a ? "A" : "B"}`) };
    };
    const published = async (dir: string, what: string, extra: readonly string[] = []) => {
      const { ran, answer } = await publishFrom(dir, extra);
      if (ran.code !== 0 || typeof answer["revision"] !== "number")
        throw new Error(`${what} failed (exit ${ran.code}): ${JSON.stringify(answer["error"])}.`);
      return { artifact: answer["artifact"], revision: answer["revision"] };
    };
    const refused = async (dir: string, what: string, current: number, expected: number) => {
      const { ran, answer } = await publishFrom(dir);
      const error = record(answer["error"]);
      if (
        ran.code !== 1 ||
        error?.["code"] !== "newer-revision" ||
        error["currentRevision"] !== current ||
        error["expectedRevision"] !== expected
      )
        throw new Error(
          `${what} was not refused as newer-revision r${current} over r${expected} (exit ${ran.code}): ${JSON.stringify(error)}.`,
        );
    };
    await mkdir(folders.a, { recursive: true });
    const first = await published(folders.a, "A's first publish");
    if (typeof first.artifact !== "string" || first.revision !== 1)
      throw new Error(
        `A's first publish answered ${first.artifact} r${first.revision}, not a new artifact at r1.`,
      );
    await cp(join(folders.a, ".bricole"), join(folders.b, ".bricole"), { recursive: true });
    const fromB = await published(folders.b, "B's publish with A's link");
    if (fromB.artifact !== first.artifact || fromB.revision !== 2)
      throw new Error(
        `B's publish answered ${fromB.artifact} r${fromB.revision}, not ${first.artifact} r2.`,
      );
    await refused(folders.a, "A's publish after B's", 2, 1);
    const replaced = await published(folders.a, "A's publish with --replace 2", ["--replace", "2"]);
    if (replaced.artifact !== first.artifact || replaced.revision !== 3)
      throw new Error(
        `A's --replace 2 answered ${replaced.artifact} r${replaced.revision}, not ${first.artifact} r3.`,
      );
    await refused(folders.b, "B's publish after A's --replace", 3, 2);
    const head = await readHead(host, token, first.artifact);
    if (head.revision !== 3)
      throw new Error(`The refused publishes left the head at r${head.revision}, not r3.`);
    return `${first.artifact}: A r1, B with A's link r2, A refused newer-revision (current 2, expected 1), A --replace 2 r3, B refused newer-revision (current 3, expected 2), head r3`;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Proves one template; answers its head, or throws with what failed. */
async function prove(
  root: string,
  template: Template,
  host: Host,
  actor: ProofActor,
): Promise<Revision> {
  const { token } = actor;
  const dir = join(root, "templates", template.dir);
  await run(["bun", "run", "build"], dir, "Its build failed.");
  const log = await push(dir, host, token, ["--new"]);
  const head = await readHead(host, token, log.artifact);
  const problems = [
    ...judgeLog(log, template),
    ...limitsReadProblems(log),
    ...inlineProblems(log, head, (await hostLimits(host)).inlineBytes),
    ...previewProblems(head),
  ];
  if (head.revision !== log.revision)
    problems.push(`The head is r${head.revision}, but the CLI published r${log.revision}.`);
  if (problems.length > 0) throw new Error(`\n  ${problems.join("\n  ")}`);
  const entry = head.manifest.files.find((file) => file.path === head.manifest.entry);
  const preview = head.manifest.files.find((file) => file.path === head.manifest.preview);
  for (const file of [entry, preview]) {
    if (file === undefined) continue;
    const response = await call(host, token, "readBlob", {
      artifact: head.id,
      digest: file.digest,
    });
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!response.ok || sha256(bytes) !== file.digest)
      throw new Error(`readBlob of ${file.path} did not answer its bytes (${response.status}).`);
    // bricole publishes dist/ by default, so the host's bytes must be the local build's.
    const built = Bun.file(join(dir, "dist", file.path));
    if (!(await built.exists()) || !Buffer.from(await built.bytes()).equals(bytes))
      throw new Error(`${file.path} as the host answers it is not dist/${file.path} as built.`);
  }
  if (template.tool !== undefined) {
    await inspectChecked(dir, host, token, head.id, template.tool);
    await callTool(host, token, head.id, template.tool);
    await relayChecked(host, actor, head.id, template.tool);
  }
  // Seeded as its owner, so a member's read names actors the visitor's must leave out, and the
  // visitor's read must show the seed's first record. Without a seed, the visitor reads the entry.
  let shows: { readonly record: Fields } | { readonly digest: string } | undefined =
    template.visit === "/" && entry !== undefined ? { digest: entry.digest } : undefined;
  if (template.seed !== undefined) {
    const seed: unknown = await Bun.file(join(dir, template.seed.path)).json();
    const first = seededRecord(seed);
    if (first === undefined) throw new Error(`${template.seed.path} holds no record to look for.`);
    shows = { record: first };
    await callTool(host, token, head.id, template.seed.tool, seed);
    if (template.tool !== undefined) {
      const member = JSON.stringify(await callTool(host, token, head.id, template.tool));
      if (!actorId.test(member))
        throw new Error(
          `${template.tool} after the seed names no actor, so the visit proves nothing.`,
        );
    }
  }
  if (shows === undefined)
    throw new Error(
      `proof.visit ${template.visit} needs proof.seed, so the visit has a record to find.`,
    );
  const visited = await visitChecked(host, token, head.id, template.visit, shows);
  const asBase = await baseChecked(dir, template, host, token, head);
  const requests = log.requests.map((r) => `${r.operation} ${r.status}`).join(", ");
  console.log(
    `proof: ${template.dir}: r${head.revision} in ${log.requests.length} request${log.requests.length === 1 ? "" : "s"} (${requests}); ` +
      `head read${[entry, preview].flatMap((file) => (file === undefined ? [] : [`, ${file.path} matches the local build`])).join("")}${template.tool === undefined ? "" : `, ${template.tool} answered and its page relay was gated`}; ` +
      `as a share-link visitor${template.seed === undefined ? "" : ` after ${template.seed.tool} seeded it`}, entered this artifact's view-<26>, read an anonymous context and GET ${template.visit} 200 (${visited} bytes, ${template.seed === undefined ? "the published entry's bytes" : "the seed's first record intact"}) naming no actor, POST ${template.visit} the host's read-only 403; ` +
      `${branchesOf(head).join(", ")}${asBase.summary}.`,
  );
  return asBase.head;
}

async function installedVersion(folder: string): Promise<string> {
  const pkg: { version: string } = await Bun.file(join(folder, "package.json")).json();
  return pkg.version;
}

/** Run the old build and CLI outside this workspace, with only their locked dependencies. */
async function provePrevious(source: string, work: string, host: Host, actor: ProofActor) {
  for (const file of ["template.json", "package.json", "bun.lock"])
    if (!(await Bun.file(join(source, file)).exists()))
      throw new Error(`--previous needs a standalone project with its ${file}.`);
  const root = join(work, "previous");
  const dir = join(root, "templates", "prior-app");
  await cp(source, dir, {
    recursive: true,
    filter: (path) => {
      const name = basename(path);
      return (
        ![".git", ".bricole", "node_modules", "dist", ".env"].includes(name) &&
        !name.startsWith(".env.")
      );
    },
  });
  const [template] = await discover(root);
  if (!template?.tool)
    throw new Error(
      "--previous needs a server template with a read tool in template.json's proof.tool.",
    );
  await run(
    ["bun", "install", "--frozen-lockfile"],
    dir,
    "Installing the previous project failed.",
  );
  const cli = await run(
    ["bun", "run", "bricole", "--version"],
    dir,
    "Reading the previous CLI version failed.",
  );
  // A locked project may predate the CLI package rename. Follow its installed executable.
  const cliDir = dirname(await realpath(join(dir, "node_modules/.bin/bricole")));
  if (cli.trim() !== `bricole ${await installedVersion(cliDir)}`)
    throw new Error("The CLI did not report the version installed in the previous project.");
  const sdk = await installedVersion(join(dir, "node_modules/@bricole/sdk"));
  console.log(`proof: previous project with ${cli.trim()} and @bricole/sdk ${sdk}.`);
  await prove(root, template, host, actor);
}

if (import.meta.main) {
  const {
    values: { complete, previous, port: requestedPort },
  } = parseArgs({
    args: process.argv.slice(2),
    options: {
      complete: { type: "boolean" },
      previous: { type: "string" },
      port: { type: "string" },
    },
  });
  const root = join(import.meta.dir, "..");
  const templates = await discover(root);
  const refused = notBuildable(templates);
  if (templates.length === 0) refused.push("No workspace under templates/ has a template.json.");
  if (refused.length > 0) {
    for (const problem of refused) console.error(`proof: ${problem}`);
    process.exit(1);
  }
  // The catalog is the templates' own generator; the proof runs it as a command, never imports it.
  const catalog = Bun.spawn(["bun", "run", "catalog:check"], {
    cwd: root,
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await catalog.exited) !== 0) {
    console.error("proof: templates/index.json does not match the templates' template.json files.");
    process.exit(1);
  }
  const { work, operatorToken, start, cleanup } = await proofRun(requestedPort);
  let failed = false;
  try {
    const host = await start();
    const actor = await proofActor(host, operatorToken);
    checkAdminLogging(root, host, operatorToken, actor.id);
    const { token } = actor;
    for (const count of [20, 21]) {
      const query = new URLSearchParams({ relation: "owned" });
      for (let i = 0; i < count; i++) query.append("property", `tag-${i}=value`);
      const response = await local(`${host.url}/api/artifacts?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const expected = count === 20 ? 200 : 400;
      if (response.status !== expected)
        throw new Error(`${count} property filters answered ${response.status}, not ${expected}.`);
      if (count === 21 && record(await response.json())?.["error"] !== "invalid-request")
        throw new Error("Too many property filters did not answer invalid-request.");
      console.log(`proof: ${count} property filters answered ${expected}.`);
    }
    const emptyFilter = new URLSearchParams({
      relation: "owned",
      property: "tags= ",
    });
    const emptyResponse = await local(`${host.url}/api/artifacts?${emptyFilter}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (
      emptyResponse.status !== 400 ||
      record(await emptyResponse.json())?.["error"] !== "invalid-request"
    )
      throw new Error("A whitespace-only property filter did not answer 400 invalid-request.");
    console.log("proof: a whitespace-only property filter answered 400 invalid-request.");
    const post = await connectMcp(`${host.url}/mcp`, token);
    const response = await post({
      id: 2,
      method: "tools/call",
      params: {
        name: "list_artifacts",
        arguments: {
          relation: "owned",
          property: Array.from({ length: 21 }, (_, i) => `tag-${i}=value`),
        },
      },
    });
    const result = record((await rpcAnswer(response, 2, rpcDeadline))?.["result"]);
    if (
      !response.ok ||
      result?.["isError"] !== true ||
      record(result["structuredContent"])?.["error"] !== "invalid-request" ||
      record(result["_meta"])?.[metaKeys.status] !== 400
    )
      throw new Error("21 property filters over MCP did not answer 400 invalid-request.");
    console.log("proof: 21 property filters over MCP answered 400 invalid-request.");
    const listingAdmin = await proofActor(host, operatorToken, {
      label: "Proof Run Test Admin",
      hostRole: "admin",
    });
    await listingChecked(host, actor, listingAdmin);
    console.log(
      "proof: a page declaring listing was refused, listed only its scope of owned and shared artifacts after an admin's grant, never itself, and was refused again after the grant was removed and after it asked for another scope.",
    );
    await instanceListingChecked(host, actor, listingAdmin);
    console.log(
      "proof: an instance of a base declaring listing was refused, then listed after an admin's grant on the instance and again after the viewer's own Allow.",
    );
    if (previous !== undefined) await provePrevious(previous, work, host, actor);
    const heads: Revision[] = [];
    for (const template of templates) {
      try {
        heads.push(await prove(root, template, host, actor));
      } catch (error) {
        failed = true;
        console.error(
          `proof: ${template.dir}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (complete && !failed) {
      const missing = uncovered(heads);
      if (missing.length > 0) {
        failed = true;
        console.error(`proof --complete: no template covers ${missing.join(", ")}.`);
      }
      console.log(
        `proof: two folders linked to one artifact: ${await linkedFoldersChecked(root, work, host, token)}.`,
      );
      const server = heads.find((head) => head.manifest.server !== undefined);
      if (server !== undefined) {
        await filesRefused(host, token, server);
        console.log(
          "proof: a manifest declaring files is refused with 400 naming manifest.bindings.",
        );
      }
      await signInChecked(host.url, operatorToken, join(work, "state"));
      await loginChecked(host.url, operatorToken);
    }
  } catch (error) {
    failed = true;
    console.error(`proof: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await cleanup();
  }
  if (failed) process.exit(1);
  console.log(
    `proof: ${templates.length} template${templates.length === 1 ? "" : "s"} published through the public path.`,
  );
}
