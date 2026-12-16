#!/usr/bin/env bun
// create-bricole: copies a template into a new folder that builds and publishes on
// its own. It installs, builds and publishes nothing; it ends with the commands that do.
import { basename, join, relative, resolve } from "node:path";
import {
  Failure,
  UsageError,
  command,
  hiddenValue,
  parseCommand,
  refuseMaskedFolder,
  shown,
  usage,
  without,
  withoutAt,
  type Command,
} from "./args";
import { describe, firstSentence, type Entry } from "./catalog";
import { withoutUrlSecrets } from "./typed.generated";
import { agentsFile, closing, titleFrom } from "./closing";
import {
  assertNoLinks,
  claim,
  copyFolder,
  packageName,
  settlePackage,
  targetState,
  undo,
  writeGitignore,
  writeIfAbsent,
  writeProvenance,
} from "./copy";
import { readTarballs } from "./packages";
import { exampleDir, plan } from "./plan";
import { Cancelled, ask, interactive, select } from "./prompt";
import { version, withCatalog, type Catalog } from "./source";

const argv = process.argv.slice(2);
const cwd = process.cwd();

/** The first free folder of `base`, `base-2`, `base-3`…, starting at `from`. */
async function firstFree(base: string, from = 1): Promise<string> {
  for (let n = from; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if ((await targetState(resolve(cwd, candidate))) === "free") return candidate;
  }
}

/** A free folder to offer instead of `dir`: `field-station-2`, or `my-app` for the current one. */
const freeSibling = (dir: string): Promise<string> =>
  resolve(cwd, dir) === cwd ? firstFree(exampleDir) : firstFree(dir, 2);

/** The command line with `dir` as its folder, for a `Try:` line after a taken folder. */
function withDir(at: readonly number[], dir: string, template: string): string {
  const flags = withoutAt(argv, at);
  const named =
    flags.includes("--template") ||
    flags.includes("-t") ||
    flags.some((f) => f.startsWith("--template="));
  return command([dir, ...flags, ...(named ? [] : ["--template", template])]);
}

/** A folder that can take the copy: the one typed, or on a terminal, one asked for again. */
async function folderFor(dir: string, at: readonly number[], template: string): Promise<string> {
  for (let current = dir; ;) {
    // A typed name was refused as it was parsed; this one may have been asked for.
    refuseMaskedFolder(current);
    const state = await targetState(resolve(cwd, current));
    if (state === "free") return current;
    const problem =
      state === "blocked"
        ? `${shown(current, "<dir>")} cannot be created: part of its path is a file, not a folder.`
        : `${shown(current, "<dir>")} already exists and is not an empty folder.`;
    const instead = state === "blocked" ? await firstFree(exampleDir) : await freeSibling(current);
    if (json || !interactive()) throw new Failure(problem, withDir(at, instead, template));
    process.stderr.write(`${problem}\n`);
    current = await ask("Folder name", instead);
  }
}

async function create(
  input: Extract<Command, { kind: "create" }>,
  catalog: Catalog,
): Promise<string> {
  const planned = plan(input, catalog.entries, argv, !json && interactive());
  const tarballs =
    input.packages === undefined
      ? new Map<string, string>()
      : await readTarballs(input.packages, cwd, argv);
  const entry = planned.template ?? (await pickTemplate(catalog.entries));
  const typed = planned.dir ?? (await ask("Folder name", entry.name));
  // `field-station/` and `field-station` are one folder, and messages show it without the slash.
  const dir = await folderFor(typed.replace(/(.)\/+$/, "$1"), input.at, entry.name);

  await catalog.add(entry.path);
  const folder = join(catalog.root, "templates", entry.path);
  await assertNoLinks(folder);
  // The manifest and the skill are named relative to templates/, inside the entry's folder.
  const inFolder = (path: string) => relative(entry.path, path);
  const target = resolve(cwd, dir);
  const claimed = await claim(target);
  if (claimed === "taken")
    throw new Failure(
      `${shown(dir, "<dir>")} already exists and is not an empty folder.`,
      withDir(input.at, await freeSibling(dir), entry.name),
    );
  const name = packageName(basename(target));
  const title = titleFrom(basename(target));
  const skill = inFolder(entry.skill);
  // A file the template carries that is not JSON, named for the reader rather than the parser.
  const readable = (file: string) => (error: unknown) => {
    throw error instanceof SyntaxError
      ? new Failure(
          `The ${entry.name} template's ${file} is not valid JSON, so nothing was created.`,
          input.from === undefined ? undefined : command(withoutSource(argv)),
        )
      : error;
  };
  try {
    await copyFolder(folder, target);
    await writeGitignore(target);
    await writeProvenance(join(target, inFolder(entry.manifest)), catalog.copiedFrom).catch(
      readable(entry.manifest.slice(entry.path.length + 1)),
    );
    await settlePackage(target, name, tarballs).catch(readable("package.json"));
    await writeIfAbsent(join(target, "AGENTS.md"), agentsFile(entry, name, title, skill));
  } catch (error) {
    // The target was absent or empty, so whatever is in it now is this run's: a retry finds it free.
    await undo(target, claimed);
    throw error;
  }
  return closing(entry, dir, target === cwd, title, skill);
}

function pickTemplate(entries: readonly Entry[]): Promise<Entry> {
  return select(
    "Template",
    entries.map((e) => ({ name: e.name, hint: firstSentence(e.description) })),
  ).then((name) => entries.find((e) => e.name === name)!);
}

/** What an operating system error means to the reader, without its code. */
const systemReasons: Readonly<Record<string, string>> = {
  EACCES: "permission denied",
  EPERM: "permission denied",
  ENOSPC: "the disk is full",
  EROFS: "the file system is read-only",
  ENOTDIR: "part of the path is a file, not a folder",
  ENAMETOOLONG: "the name is too long",
};

/** Prints an error the way every Bricole command does, and exits with its code. */
function fail(error: unknown, json: boolean): never {
  let code = 1;
  let kind = "failed";
  let message: string;
  let fix: string | undefined;
  if (error instanceof Cancelled) {
    process.stderr.write("\nCancelled. Nothing was created.\n");
    process.exit(130);
  } else if (error instanceof UsageError) {
    code = 2;
    kind = "usage";
    message = error.message;
    fix = error.fix;
  } else if (error instanceof Failure) {
    message = error.message;
    fix = error.fix;
  } else {
    // A system error's own text names its code and a path; the reader gets what it means instead.
    const system = (error as NodeJS.ErrnoException | undefined)?.code;
    message =
      system === undefined
        ? error instanceof Error
          ? error.message
          : String(error)
        : `Could not finish: ${systemReasons[system] ?? "the system refused a file operation"}.`;
  }
  message = withoutUrlSecrets(message).replaceAll(hiddenValue, "(hidden)");
  // A Try line that would repeat a hidden value is left out rather than printed with a stand-in.
  if (fix?.includes(hiddenValue)) fix = undefined;
  if (json)
    process.stdout.write(
      `${JSON.stringify({ error: { code: kind, message, try: fix ?? null } }, null, 2)}\n`,
    );
  else process.stderr.write(`${message}\n${fix === undefined ? "" : `Try: ${fix}\n`}`);
  process.exit(code);
}

/** argv reading the templates this version ships instead of `--from`. */
function withoutSource(args: readonly string[]): string[] {
  return without(without(args, "--from"), "--ref");
}

const json = argv
  .slice(0, argv.includes("--") ? argv.indexOf("--") : argv.length)
  .includes("--json");
try {
  const parsed = parseCommand(argv, cwd);
  if (parsed.kind === "help") console.log(usage);
  else if (parsed.kind === "version")
    console.log(
      json
        ? JSON.stringify({ name: "create-bricole", version }, null, 2)
        : `create-bricole ${version}`,
    );
  else if (parsed.kind === "list") {
    const entries = await withCatalog(parsed.from, async (catalog) => catalog.entries);
    console.log(
      parsed.json
        ? JSON.stringify(entries, null, 2)
        : describe(entries, process.stdout.isTTY ? process.stdout.columns : undefined),
    );
  } else console.log(await withCatalog(parsed.from, (catalog) => create(parsed, catalog)));
} catch (error) {
  fail(error, json);
}
