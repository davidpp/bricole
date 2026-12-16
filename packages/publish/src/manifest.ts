import { Digest, Manifest, manifestIssues, type ManifestFile } from "@bricole/protocol";
import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Config } from "./config";
import { CliError, masked, program, shown } from "./errors";

// Builds a bundle's manifest from a folder and a bricole.json: the folder's files
// with their digests, sizes and media types, and what bricole.json declares about them. bricole.json
// is this CLI's convention, written by a template; the host never reads it.

/** A built bundle: its manifest, and each file's bytes by digest for the uploads a publish asks for. */
export type Bundle = {
  readonly manifest: Manifest;
  readonly bytes: ReadonlyMap<Digest, () => Promise<Uint8Array>>;
};

const mediaTypes: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  mp4: "video/mp4",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  wasm: "application/wasm",
  sql: "application/sql",
  pdf: "application/pdf",
  webmanifest: "application/manifest+json",
};

export function mediaType(path: string): string {
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase();
  return (extension && mediaTypes[extension]) || "application/octet-stream";
}

/**
 * A migration's name from its path: the file name without `.sql`, or, for drizzle-kit's layout of
 * one folder per migration holding `migration.sql`, the folder's name.
 */
export function migrationName(path: string): string {
  const parts = path.split("/");
  const file = parts.at(-1) ?? path;
  const base = file === "migration.sql" ? (parts.at(-2) ?? file) : file;
  return base.replace(/\.sql$/, "");
}

function digestOf(bytes: Uint8Array): Digest {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return Digest.parse(`sha256:${hasher.digest("hex")}`);
}

/** The bundle cannot be built: the command was understood and failed. */
const invalid = (message: string, code = "invalid-bundle", fix = `${program} publish --help`) =>
  new CliError(message, { code, try: fix, exit: 1 });

/** bricole.json is missing or malformed: the command was not understood, exit 2. */
const malformed = (message: string, code = "invalid-bundle", fix = `${program} publish --help`) =>
  new CliError(message, { code, try: fix, exit: 2 });

async function jsonOf(path: string, fail = invalid): Promise<unknown> {
  try {
    return JSON.parse(await Bun.file(path).text());
  } catch {
    throw fail(`${masked(path)} is not valid JSON.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether the working folder's package.json has a build script, so `bun run build` runs here. */
async function buildScript(): Promise<boolean> {
  const project: unknown = await Bun.file("package.json")
    .json()
    .catch(() => undefined);
  return (
    isRecord(project) &&
    isRecord(project["scripts"]) &&
    typeof project["scripts"]["build"] === "string"
  );
}

/**
 * What in a scanned folder shows it is a project or a checkout rather than a build: a repository,
 * installed packages, or a .env file, each named once by its path. Any of them would be served to
 * every reader of the artifact.
 */
function notABuild(paths: readonly string[]): string[] {
  const found = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    const at = parts.findIndex((part) => part === ".git" || part === "node_modules");
    const name = parts.at(-1) ?? "";
    if (at !== -1) found.add(`${parts.slice(0, at + 1).join("/")}/`);
    else if (name === ".env" || name.startsWith(".env.")) found.add(path);
  }
  return [...found].toSorted();
}

/** Up to three names as a sentence lists them, and how many more there are. */
function listed(names: readonly string[]): string {
  const shownNames = names.slice(0, 3);
  const more = names.length - shownNames.length;
  if (more > 0) return `${shownNames.join(", ")} and ${more} more`;
  return shownNames.length < 2
    ? (shownNames[0] ?? "")
    : `${shownNames.slice(0, -1).join(", ")} and ${shownNames.at(-1)}`;
}

/** A key or path part as an error may name it: whole, or `(hidden)` when it may be a secret. */
const named = (part: string | number) =>
  typeof part === "number" || shown(part) === part ? String(part) : "(hidden)";

/** A field path as a fault names it, each part on its own. */
const fieldPath = (path: readonly PropertyKey[]) =>
  path.map((part) => named(typeof part === "symbol" ? String(part) : part)).join(".");

/** The fields a based revision takes from its base: all but its own preview and source. */
const fromBase = Object.keys(Config.shape).filter(
  (field) => !["$schema", "preview", "source", "base"].includes(field),
);

/**
 * What bricole.json says, or every fault it has, each as `path: why`: those its schema finds, then
 * the rules between fields that no JSON Schema states, which mirror the host's. Those rules read the
 * raw object, so each is judged whatever else is wrong and one edit can fix them all; a rule that
 * depends on a field the schema found malformed is skipped, since it cannot be judged.
 */
function readConfig(raw: Record<string, unknown>): { config?: Config; faults: string[] } {
  const parsed = Config.safeParse(raw);
  const issues = parsed.success ? [] : parsed.error.issues;
  const faults = issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => `${fieldPath([...issue.path, key])}: unknown field`)
      : [`${fieldPath(issue.path) || "bricole.json"}: ${masked(issue.message)}`],
  );
  const broken = new Set(issues.map((issue) => String(issue.path[0])));
  const judged = (...fields: string[]) => fields.every((field) => !broken.has(field));
  const { base, entry, server, bindings, migrations, mcp, tools } = raw;
  if (base !== undefined) {
    if (judged("base"))
      for (const field of fromBase)
        if (raw[field] !== undefined)
          faults.push(
            `${field}: a revision with a base takes this from it; remove one or the other`,
          );
  } else {
    if (entry === undefined && server === undefined)
      faults.push('entry: missing; name the page served at /, such as "index.html", or set server');
    if (Array.isArray(bindings) && judged("bindings")) {
      if (new Set(bindings).size !== bindings.length)
        faults.push("bindings: a binding is declared twice");
      if (server === undefined && bindings.some((binding) => binding !== "live"))
        faults.push('bindings: without server, only "live"');
    }
    if (
      Array.isArray(migrations) &&
      migrations.length > 0 &&
      judged("bindings") &&
      !(Array.isArray(bindings) && bindings.includes("database"))
    )
      faults.push('migrations: need "database" in bindings');
    if (mcp === true && server === undefined)
      faults.push("mcp: needs server, since only server code answers /mcp");
    if (tools !== undefined && judged("mcp") && mcp !== true)
      faults.push('tools: need "mcp": true');
  }
  return parsed.success && faults.length === 0 ? { config: parsed.data, faults } : { faults };
}

/**
 * Reads the bricole.json at `configPath`, then every file under `folder`, into a manifest the host
 * accepts. A template keeps bricole.json at its root and builds into `dist/`; bricole.json, the
 * tool list and the CLI's own .bricole/ link folder are skipped if they lie inside the folder. A
 * folder that holds a repository, installed packages or a .env file is refused before any file is
 * read, since everything in it would be served.
 */
export async function buildBundle(configPath: string, folder: string): Promise<Bundle> {
  // Paths as the reader typed them, with any token-shaped part hidden.
  const shownConfig = masked(configPath);
  const shownFolder = masked(folder);
  const configFile = Bun.file(configPath);
  if (!(await configFile.exists()))
    throw malformed(
      configPath === "bricole.json"
        ? 'There is no bricole.json in this folder: write one here, such as {"entry": "index.html"} for a page served at /, or name another file with --config.'
        : `There is no ${shownConfig}.`,
      "missing-config",
    );
  const raw = await jsonOf(configPath, malformed);
  if (!isRecord(raw)) throw malformed(`${shownConfig} must hold one JSON object.`);
  const { config, faults } = readConfig(raw);
  if (config === undefined)
    throw malformed(
      `${shownConfig} has ${faults.length === 1 ? "one fault" : `${faults.length} faults`}: ${faults.join("; ")}.`,
    );
  const found = await stat(folder).catch(() => undefined);
  if (found === undefined)
    throw invalid(
      folder === "dist"
        ? "There is no dist/ folder to publish: build the project first, or name the folder that holds the build, such as . for this one."
        : `There is no folder named ${shownFolder} to publish.`,
      "missing-build",
      (await buildScript()) ? "bun run build" : `${program} publish --help`,
    );
  if (!found.isDirectory()) throw invalid(`${shownFolder} is a file, not a folder to publish.`);

  // $schema is for an editor and is never sent; the tool list is read from its own file while the
  // isolated probe is off, and each migration gets its name.
  const { $schema: _unsent, tools: toolsPath, migrations, ...declared } = config;
  let tools: unknown;
  if (toolsPath !== undefined) {
    const toolsFile = resolve(dirname(configPath), toolsPath);
    if (!(await Bun.file(toolsFile).exists()))
      throw invalid(
        `${shownConfig} names ${masked(toolsPath)} as its tool list, and there is no such file. Build the project first.`,
        "missing-build",
        (await buildScript()) ? "bun run build" : `${program} publish --help`,
      );
    tools = await jsonOf(toolsFile);
  }

  const skipped = new Set([
    resolve(configPath),
    ...(toolsPath === undefined ? [] : [resolve(dirname(configPath), toolsPath)]),
  ]);
  const paths: string[] = [];
  for await (const path of new Bun.Glob("**/*").scan({ cwd: folder, onlyFiles: true, dot: true }))
    if (!skipped.has(resolve(folder, path)) && !path.split("/").includes(".bricole"))
      paths.push(path);
  const unsafe = notABuild(paths);
  if (unsafe.length > 0)
    throw malformed(
      `${shownFolder} holds ${listed(unsafe.map(named))}: everything in the folder you publish is published and served to its readers, so publish the build folder instead.`,
      "not-a-build",
    );
  // Sorted by code unit, so the same folder always gives the same manifest and the same digest,
  // which is how the host recognizes a retry and a rollback.
  paths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const files: ManifestFile[] = [];
  const bytes = new Map<Digest, () => Promise<Uint8Array>>();
  for (const path of paths) {
    const file = Bun.file(`${folder}/${path}`);
    const content = await file.bytes();
    const digest = digestOf(content);
    files.push({ path, digest, size: content.byteLength, type: mediaType(path) });
    bytes.set(digest, () => file.bytes());
  }

  const candidate = {
    files,
    ...declared,
    ...(migrations === undefined
      ? {}
      : { migrations: migrations.map((path) => ({ name: migrationName(path), path })) }),
    ...(tools === undefined ? {} : { tools }),
  };
  const parsed = Manifest.safeParse(candidate);
  if (!parsed.success) {
    // bricole.json passed its schema, so what is left is a migration's file name that makes no name,
    // which is the file's: exit 2. Files and the tool list come from the build, so a problem there
    // is a failed build: exit 1.
    const fromBuild = parsed.error.issues.some((issue) =>
      ["files", "tools"].includes(String(issue.path[0])),
    );
    throw (fromBuild ? invalid : malformed)(
      `The manifest from ${shownConfig} is not valid: ${masked(parsed.error.issues.map((issue) => `${issue.path.join(".") || "manifest"}: ${issue.message}`).join("; "))}.`,
    );
  }
  const issues = manifestIssues(parsed.data, "publish");
  if (issues.length > 0)
    throw invalid(
      `The manifest from ${shownConfig} is not valid: ${masked(issues.map((issue) => `${issue.path}: ${issue.message}`).join("; "))}.`,
    );
  return { manifest: parsed.data, bytes };
}
