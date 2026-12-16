// `bun run catalog [--check]`: writes templates/index.json, the catalog agents and the create CLI
// read to choose a template, from every templates/*/template.json. The manifests are the one
// source; the index repeats their title, description and bindings and adds where each one lives.
// `--check` writes nothing and exits 1 when a manifest is invalid or the committed index is stale,
// so `bun run check` and `bun run proof` refuse a catalog that drifted from its templates. It also
// fails when a template's tsconfig.base.json has drifted from the repository's, and when a
// template's range for @bricole/sdk or @bricole/cli does not accept the workspace package's version: a
// copied template installs from the registry, so a stale range would quietly get an older release.
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

/** Licences a template may ship under: SPDX ids, never UNLICENSED. */
const licenses = new Set(["MIT", "Apache-2.0"]);
// The regular expression semver.org gives for SemVer 2.0.0.
const semver =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
// The same name rule and reserved name as `segment` and `reserved` in packages/create/src/catalog.ts.
const kebab = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// create-bricole reads `list` as its subcommand, so a template by that name could never be copied.
const reserved = new Set(["list"]);

// The three closed facets a manifest's `tags` names: one kind, any primitives, any uses.
const kinds = new Set(["document", "app", "prototype", "slides", "site", "example"]);
const primitives = new Set([
  "comments",
  "element-comments",
  "people",
  "database",
  "live",
  "mcp-tools",
  "server",
  "public-site",
]);
const uses = new Set(["engineering", "design", "operations", "household"]);
const facets = ["kind", "primitive", "use"];

/** The workspace packages a template depends on by range, and where each one's version lives. */
const workspacePackages = {
  "@bricole/sdk": "packages/sdk/package.json",
  "@bricole/cli": "packages/publish/package.json",
} as const;
const dependencyFields = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

/**
 * Each range in `templates/<dir>/package.json` for a workspace package that does not accept that
 * package's version, as a problem. A template with no package.json declares nothing; a range for a
 * workspace package whose own package.json cannot be read or has no version is a problem too.
 */
async function rangeProblems(
  root: string,
  dir: string,
  versions: (name: keyof typeof workspacePackages) => Promise<string | undefined>,
): Promise<string[]> {
  const path = `templates/${dir}/package.json`;
  const file = Bun.file(join(root, path));
  if (!(await file.exists())) return [];
  const pkg = record(await file.json().catch(() => undefined));
  if (pkg === undefined) return [`${path}: is not a JSON object.`];
  const problems: string[] = [];
  for (const field of dependencyFields)
    for (const [name, source] of Object.entries(workspacePackages)) {
      const range = record(pkg[field])?.[name];
      if (range === undefined) continue;
      const version = await versions(name as keyof typeof workspacePackages);
      if (version === undefined) {
        problems.push(
          `${path}: ${field}.${name} cannot be checked: ${source} is missing, unreadable or has no version.`,
        );
        continue;
      }
      if (typeof range !== "string" || !Bun.semver.satisfies(version, range))
        problems.push(
          `${path}: ${field}.${name} is ${JSON.stringify(range)}, which does not accept ${version}, the version in ${source}.`,
        );
    }
  return problems;
}

/** A manifest's `tags`: what the template is, which platform primitives it uses, and for what. */
type Tags = { kind: string; primitive: string[]; use: string[] };

/** A tsconfig's text without its whole-line comments: a template's copy explains itself there. */
const settings = (jsonc: string) =>
  jsonc
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");

/** One template in templates/index.json. The first eight fields predate generation; keep them. */
export type Entry = {
  name: string;
  kind?: string;
  title: string;
  description: string;
  bindings?: string[];
  path: string;
  manifest: string;
  skill: string;
  version: string;
  license: string;
  tags: Tags;
  default: boolean;
};

export type Catalog = { entries: Entry[]; problems: string[] };

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Why `value` is not a list of distinct words from `allowed`, or undefined when it is one. */
function facetList(value: unknown, allowed: ReadonlySet<string>): string | undefined {
  if (!Array.isArray(value)) return "is not a list";
  const unknown = value.filter((item) => typeof item !== "string" || !allowed.has(item));
  if (unknown.length > 0)
    return `has ${unknown.map((item) => JSON.stringify(item)).join(", ")}, not one of ${[...allowed].join(", ")}`;
  return new Set(value).size === value.length ? undefined : "repeats a value";
}

/** Each way `value` is not a valid `tags` object, as problems to report after "tags". */
function tagProblems(value: unknown): string[] {
  const tags = record(value);
  if (tags === undefined) return ['must be an object with "kind", "primitive" and "use"'];
  const problems = Object.keys(tags)
    .filter((key) => !facets.includes(key))
    .map((key) => `has ${JSON.stringify(key)}, which is not kind, primitive or use`);
  if (typeof tags["kind"] !== "string" || !kinds.has(tags["kind"]))
    problems.push(`kind must be exactly one of ${[...kinds].join(", ")}`);
  for (const [facet, allowed] of [
    ["primitive", primitives],
    ["use", uses],
  ] as const) {
    const why = facetList(tags[facet], allowed);
    if (why !== undefined) problems.push(`${facet} ${why}`);
  }
  return problems;
}

/**
 * The primitives a bricole.json declares, which `tags.primitive` must list exactly. Absent means
 * the template declares none; anything else by that name must be a regular file, never a symlink
 * (create-bricole refuses to copy one), holding a JSON object.
 */
async function declaredPrimitives(path: string): Promise<Set<string> | undefined> {
  const entry = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (entry !== null && !entry.isFile()) return undefined;
  const config = record(
    entry === null
      ? {}
      : await Bun.file(path)
          .json()
          .catch(() => undefined),
  );
  if (config === undefined) return undefined;
  const bindings = Array.isArray(config["bindings"]) ? config["bindings"] : [];
  return new Set([
    ...(config["server"] === undefined ? [] : ["server"]),
    ...["database", "live"].filter((binding) => bindings.includes(binding)),
    ...(config["mcp"] === true ? ["mcp-tools"] : []),
  ]);
}
const derived = ["server", "database", "live", "mcp-tools"];

/** Whether `path` is a regular file once symlinks are followed, and lies inside `folder`. */
async function fileInside(path: string, folder: string): Promise<boolean> {
  try {
    const real = await realpath(path);
    const within = relative(await realpath(folder), real);
    return (
      within !== "" &&
      !within.startsWith(`..${sep}`) &&
      !isAbsolute(within) &&
      (await stat(real)).isFile()
    );
  } catch {
    return false;
  }
}

/** Every folder under `root`/templates with a template.json, validated and sorted by name. */
export async function readCatalog(root: string): Promise<Catalog> {
  const at = join(root, "templates");
  const folders = (await readdir(at, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
  const entries: Entry[] = [];
  const problems: string[] = [];
  const base = Bun.file(join(root, "tsconfig.base.json"))
    .text()
    .then(settings, () => undefined);
  const known = new Map<string, Promise<string | undefined>>();
  const versions = (name: keyof typeof workspacePackages) => {
    let version = known.get(name);
    if (version === undefined) {
      version = Bun.file(join(root, workspacePackages[name]))
        .json()
        .then(
          (pkg: unknown) => {
            const value = record(pkg)?.["version"];
            return typeof value === "string" ? value : undefined;
          },
          () => undefined,
        );
      known.set(name, version);
    }
    return version;
  };
  for (const dir of folders) {
    const folder = join(at, dir);
    const path = join(folder, "template.json");
    // Absent means the folder is not a template; anything else by that name must be a valid one.
    const present = await lstat(path).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    if (!present) continue;
    // create-bricole copies by this name and refuses any other shape, so the folder must have it.
    if (!kebab.test(dir)) {
      problems.push(`templates/${dir}: the folder name must be lowercase kebab-case words.`);
      continue;
    }
    if (reserved.has(dir)) {
      problems.push(
        `templates/${dir}: the name is reserved, create-bricole reads it as a command.`,
      );
      continue;
    }
    if (!(await fileInside(path, folder))) {
      problems.push(`templates/${dir}: template.json is missing or not a file inside the folder.`);
      continue;
    }
    const manifest = record(
      await Bun.file(path)
        .json()
        .catch(() => undefined),
    );
    const wrong = (field: string, why: string) =>
      problems.push(`templates/${dir}/template.json: ${field} ${why}.`);
    if (manifest === undefined) {
      wrong("the file", "is not a JSON object");
      continue;
    }
    const before = problems.length;
    const { name, kind, title, description, bindings, version, license, tags } = manifest;
    if (name !== dir) wrong("name", `must be ${JSON.stringify(dir)}, its folder's name`);
    if (!text(title)) wrong("title", "must be a non-empty string");
    if (!text(description)) wrong("description", "must be a non-empty string");
    if (typeof version !== "string" || !semver.test(version))
      wrong("version", "must be a semver version such as 0.1.0");
    if (typeof license !== "string" || !licenses.has(license))
      wrong("license", `must be one of ${[...licenses].join(", ")}`);
    const tagged = tagProblems(tags);
    for (const why of tagged) wrong("tags", why);
    const declared = await declaredPrimitives(join(folder, "bricole.json"));
    if (declared === undefined)
      problems.push(
        `templates/${dir}/bricole.json: is not a regular file holding a JSON object; a symlink is refused.`,
      );
    else if (tagged.length === 0) {
      const listed = (tags as Tags).primitive;
      for (const primitive of derived)
        if (declared.has(primitive) !== listed.includes(primitive))
          wrong(
            "tags",
            declared.has(primitive)
              ? `primitive must include "${primitive}", which bricole.json declares`
              : `primitive lists "${primitive}", which bricole.json does not declare`,
          );
    }
    if (typeof manifest["default"] !== "boolean") wrong("default", "must be true or false");
    if (kind !== undefined && !text(kind)) wrong("kind", "must be a non-empty string when present");
    if (
      bindings !== undefined &&
      !(Array.isArray(bindings) && bindings.every((binding) => typeof binding === "string"))
    )
      wrong("bindings", "must be a list of strings when present");
    if (!(await fileInside(join(folder, "SKILL.md"), folder)))
      problems.push(`templates/${dir}: SKILL.md is missing or not a file inside the folder.`);
    // Absent means the template keeps no copy; a folder or an unreadable file by that name fails.
    const copy = await Bun.file(join(folder, "tsconfig.base.json"))
      .text()
      .catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? undefined : null));
    if (copy === null)
      problems.push(`templates/${dir}/tsconfig.base.json: is not a file that can be read.`);
    else if (copy !== undefined && settings(copy) !== (await base))
      problems.push(
        `templates/${dir}/tsconfig.base.json: differs from the repository's tsconfig.base.json beyond its comments; copy the root one again.`,
      );
    problems.push(...(await rangeProblems(root, dir, versions)));
    if (problems.length > before) continue;
    entries.push({
      name: dir,
      ...(kind === undefined ? {} : { kind: kind as string }),
      title: title as string,
      description: description as string,
      ...(bindings === undefined ? {} : { bindings: bindings as string[] }),
      path: dir,
      manifest: `${dir}/template.json`,
      skill: `${dir}/SKILL.md`,
      version: version as string,
      license: license as string,
      tags: {
        kind: (tags as Tags).kind,
        primitive: (tags as Tags).primitive,
        use: (tags as Tags).use,
      },
      default: manifest["default"] as boolean,
    });
  }
  if (entries.length === 0 && problems.length === 0)
    problems.push("templates/: no folder has a template.json.");
  return { entries, problems };
}

/** The index as committed: the generated JSON, formatted by the repository's oxfmt. */
export async function render(root: string, entries: readonly Entry[]): Promise<string> {
  const json = JSON.stringify({
    name: "bricole-templates",
    description:
      "Templates an agent starts from to make something on a Bricole host. Each entry is a folder with a manifest (template.json) and an Agent Skills SKILL.md.",
    templates: entries,
  });
  const format = Bun.spawn(
    [join(root, "node_modules", ".bin", "oxfmt"), "--stdin-filepath", "templates/index.json"],
    { cwd: root, stdin: new Blob([json]), stdout: "pipe", stderr: "pipe" },
  );
  const [out, err, code] = await Promise.all([
    new Response(format.stdout).text(),
    new Response(format.stderr).text(),
    format.exited,
  ]);
  if (code !== 0) throw new Error(`oxfmt could not format templates/index.json: ${err.trim()}`);
  return out;
}

/**
 * Why the committed index's bytes are not the generated ones, or undefined when they are. Bytes,
 * not decoded text: decoding would drop a leading BOM, and the file must be exactly what is written.
 */
export function staleness(committed: Uint8Array, fresh: string): string | undefined {
  const expected = new TextEncoder().encode(fresh);
  if (Buffer.from(committed).equals(Buffer.from(expected))) return undefined;
  const decoded = new TextDecoder("utf-8", { ignoreBOM: true }).decode(committed);
  return decoded === fresh
    ? "its bytes differ from the generated file"
    : firstDifference(decoded, fresh);
}

/** The first line where `committed` and `fresh` differ, for a readable stale-index message. */
export function firstDifference(committed: string, fresh: string): string {
  const was = committed.split("\n");
  const now = fresh.split("\n");
  for (let line = 0; line < Math.max(was.length, now.length); line++)
    if (was[line] !== now[line])
      return `line ${line + 1}: committed ${JSON.stringify(was[line] ?? "")}, generated ${JSON.stringify(now[line] ?? "")}`;
  return "no line differs";
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const index = join(root, "templates", "index.json");
  const { entries, problems } = await readCatalog(root);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`catalog: ${problem}`);
    process.exit(1);
  }
  const fresh = await render(root, entries);
  if (process.argv.includes("--check")) {
    const committed = await Bun.file(index)
      .bytes()
      .catch(() => new Uint8Array());
    const stale = staleness(committed, fresh);
    if (stale !== undefined) {
      console.error(
        `catalog: templates/index.json is stale (${stale}). Run \`bun run catalog\` and commit it.`,
      );
      process.exit(1);
    }
    console.log(`catalog: templates/index.json matches the ${entries.length} template.json files.`);
  } else {
    await Bun.write(index, fresh);
    console.log(`catalog: wrote templates/index.json with ${entries.length} templates.`);
  }
}
