import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  hasCredentialPrefix,
  hiddenValue,
  nearestOption,
  optionName,
  printable,
  shellQuote,
  shown as shownValue,
  whyMasked,
  withoutTypedUrlSecrets,
} from "./typed.generated";

export { hiddenValue };

/**
 * The name the reader typed, in usage and in every `Try:` line: `bun create bricole`
 * when Bun launched the package (it sets npm_lifecycle_event to bunx) or it runs from node_modules,
 * else `bun <path to cli.ts>`, as a checkout runs it before the release.
 */
function programName(): string {
  const cli = join(import.meta.dir, "cli.ts");
  if (process.env["npm_lifecycle_event"] === "bunx" || cli.split(sep).includes("node_modules"))
    return "bun create bricole";
  const rel = relative(process.cwd(), cli);
  return `bun ${shellQuote(rel.startsWith(`..${sep}..`) ? cli : rel)}`;
}

export const program = programName();

export const defaultRef = "main";

/** A mistake in what was typed: exit 2, nothing read or written. `fix` is the `Try:` command. */
export class UsageError extends Error {
  readonly fix: string | undefined;
  constructor(message: string, fix: string | undefined) {
    super(message);
    this.fix = fix;
  }
}

/** The command was understood and failed: exit 1. */
export class Failure extends Error {
  readonly fix: string | undefined;
  constructor(message: string, fix?: string) {
    super(message);
    this.fix = fix;
  }
}

/** Where the catalog comes from when `--from` names another repository. */
export type Source = { readonly repository: string; readonly ref: string };

export type Command =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | { readonly kind: "list"; readonly json: boolean; readonly from?: Source }
  | {
      readonly kind: "create";
      /** Folders as typed, so messages show what the reader wrote, never an absolute path. */
      readonly dirs: readonly string[];
      /** Where each folder sits in argv, so a `Try:` line can drop it without dropping a value. */
      readonly at: readonly number[];
      readonly template?: string;
      readonly packages?: string;
      readonly from?: Source;
    };

/** A git URL in scp form, git@github.com:owner/repo.git. */
const scpLike = /^[\w.-]+@[\w.-]+:/;

/**
 * The repository git fetches from: a URL as given, or a local path made absolute against `cwd`.
 * A URL carrying userinfo other than an SSH user, a query or a fragment is refused, since
 * provenance writes it into template.json and the CLI prints it. Git's own credential helpers and
 * SSH keys reach a private repository.
 */
export function repositoryFrom(from: string, cwd: string): string {
  if (scpLike.test(from)) return from;
  let url: URL | undefined;
  try {
    url = /^[a-z][a-z0-9+.-]*:\/\//i.test(from) ? new URL(from) : undefined;
  } catch {
    throw new UsageError(
      `--from ${shown(from, "--from")} is not a URL git can read.`,
      `${program} --help`,
    );
  }
  if (url === undefined) return isAbsolute(from) ? from : resolve(cwd, from);
  // ssh://git@host/… names a user, not a secret; any other userinfo may be a token.
  const sshUser = url.protocol === "ssh:" && url.password === "";
  if (
    (url.username !== "" && !sshUser) ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new UsageError(
      "--from carries credentials, a query or a fragment in its URL; git reads credentials from its own helper or SSH keys.",
      `${program} --list --from ${pasted(url.protocol + "//" + url.host + url.pathname, "--from")}`,
    );
  return from;
}

export const usage = `Usage: ${program} [<dir>] [--template <name>]
       ${program} --list [--json]

Creates <dir> from a template, ready to build and publish to a Bricole host.
On a terminal it asks for whatever is missing; otherwise pass both.

Options:
  --template <name>  The template to copy. --list names them.
  --list             Print the templates and exit.
  --json             Print errors, the version and the --list catalog as JSON.
  --packages <dir>   Install Bricole's packages from the tarballs in <dir>.
  --from <source>    Read templates from a git URL or a local repository.
  --ref <ref>        With --from, a branch, tag or commit. Default ${defaultRef}.
  -h, --help         Show help
  --version          Show the version

Examples:
  ${program} my-app
  ${program} my-app --template <name>
  ${program} --list`;

const valued = ["--template", "--packages", "--from", "--ref"] as const;
const switches = ["--list", "--json", "--help", "--version"] as const;
// Accepted when the script is run directly. Under `bun create`, Bun 1.4 takes -t for itself,
// so help and the manual show the long form.
const short: Readonly<Record<string, string>> = {
  "-t": "--template",
  "-h": "--help",
  "-v": "--version",
};

/**
 * A typed value as an error quotes it, masked as every Bricole CLI masks one. A folder this CLI
 * would create, a repository and a full commit ID for `--ref` are shown at any length, since a long
 * name is expected there; one carrying a token's prefix is still hidden.
 */
export function shown(value: string, flag = ""): string {
  const folder = flag === "<dir>" || flag === "--packages";
  const commit = flag === "--ref" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
  if (!folder && !commit) return shownValue(value);
  return hasCredentialPrefix(value) ? "(hidden)" : printable(withoutTypedUrlSecrets(value));
}

/**
 * Refuses a folder name that masking would change, before anything is read, fetched or created, so
 * no later line, a creation's included, ever has to hide it. The sentence says what in the name is
 * at fault without quoting it.
 */
export function refuseMaskedFolder(name: string): void {
  if (shown(name, "<dir>") !== name)
    throw new UsageError(
      `The folder's name ${whyMasked(name)}, so it is neither created nor printed; choose another name.`,
      `${program} --help`,
    );
}

/**
 * A typed value for a `Try:` line, with a URL's credentials, query and fragment left out, or
 * `hiddenValue` when it may be a secret.
 */
export function pasted(raw: string, flag: string): string {
  const value = withoutTypedUrlSecrets(raw);
  return shown(value, flag) === value ? shellQuote(value) : hiddenValue;
}

export function command(args: readonly string[]): string {
  const parts = [program];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      parts.push("--", ...args.slice(i + 1).map((dir) => pasted(dir, "<dir>")));
      break;
    }
    const eq = arg.indexOf("=");
    const name = eq < 0 ? arg : arg.slice(0, eq);
    if (valued.some((key) => key === name) || name === "-t") {
      if (eq >= 0) parts.push(name + "=" + pasted(arg.slice(eq + 1), name));
      else {
        parts.push(name);
        if (i + 1 < args.length) parts.push(pasted(args[++i]!, name));
      }
    } else parts.push(pasted(arg, arg.startsWith("-") && arg !== "-" ? "" : "<dir>"));
  }
  return parts.join(" ");
}

/** `argv` without the flag `name` (long or short, spaced or with `=`) and its value. */
export function without(argv: readonly string[], name: string): string[] {
  const spellings = [name, ...Object.keys(short).filter((key) => short[key] === name)];
  const kept: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (spellings.includes(arg)) i++;
    else if (!arg.startsWith(`${name}=`)) kept.push(arg);
  }
  return kept;
}

/** `argv` without the arguments at `indices`, and without a `--` that then guards nothing. */
export function withoutAt(argv: readonly string[], indices: readonly number[]): string[] {
  const kept = argv.filter((_arg, at) => !indices.includes(at));
  const guard = kept.indexOf("--");
  return guard === kept.length - 1 ? kept.slice(0, guard) : kept;
}

/**
 * Reads argv into a command without touching the disk or the catalog. Positionals are folders, at
 * most one; whether the template exists is decided once the catalog is read (`plan` in plan.ts).
 */
export function parseCommand(argv: readonly string[], cwd: string): Command {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  const at: number[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      for (let rest = i + 1; rest < argv.length; rest++) at.push(rest);
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      at.push(i);
      continue;
    }
    const typed = arg.startsWith("--") ? optionName(arg) : arg;
    const eq = typed === arg ? -1 : typed.length;
    const name = short[typed] ?? typed;
    if ((valued as readonly string[]).includes(name)) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined || value === "" || (eq === -1 && value.startsWith("-")))
        throw new UsageError(`${typed} needs a value.`, missingValueFix(name));
      values.set(name, value);
    } else if ((switches as readonly string[]).includes(name)) {
      if (eq !== -1) throw new UsageError(`${typed} takes no value.`, `${program} ${typed}`);
      flags.add(name);
    } else {
      const guess = nearestOption(typed, [...valued, ...switches]);
      // A switch is offered bare: with the value typed it would be refused again.
      const value = (switches as readonly string[]).includes(guess ?? "")
        ? ""
        : arg.slice(typed.length);
      throw new UsageError(
        guess === undefined
          ? `Unknown option "${shown(typed)}".`
          : `Unknown option "${shown(typed)}". Did you mean "${guess}"?`,
        guess === undefined ? `${program} --help` : retry(argv.with(i, `${guess}${value}`), cwd),
      );
    }
  }

  const dirs = at.map((index) => argv[index]!);
  if (flags.has("--help")) return { kind: "help" };
  if (flags.has("--version")) return { kind: "version" };

  const fromText = values.get("--from");
  const ref = values.get("--ref");
  if (ref !== undefined && fromText === undefined)
    throw new UsageError(
      "--ref goes with --from; without --from, the templates are the ones this version ships.",
      command(without(argv, "--ref")),
    );
  if (ref !== undefined && ref.startsWith("-"))
    throw new UsageError(
      `--ref ${shown(ref, "--ref")} is not a ref.`,
      `${program} --list --from . --ref HEAD`,
    );
  const from =
    fromText === undefined
      ? undefined
      : { repository: repositoryFrom(fromText, cwd), ref: ref ?? defaultRef };

  if (flags.has("--list")) {
    for (const flag of ["--template", "--packages"] as const)
      if (values.has(flag))
        throw new UsageError(
          `--list prints the templates and takes no ${flag}.`,
          command(without(argv, flag)),
        );
    if (dirs.length > 0)
      throw new UsageError(
        `--list takes no argument, so "${shown(dirs[0]!, "<dir>")}" is not understood.`,
        command(withoutAt(argv, at)),
      );
    return { kind: "list", json: flags.has("--json"), ...(from === undefined ? {} : { from }) };
  }
  const template = values.get("--template");
  // Two folders and no template may be the `<template> <dir>` order of other creators, which
  // plan answers once the catalog says whether the first names a template.
  if (dirs.length > 2 || (dirs.length === 2 && template !== undefined))
    throw new UsageError(
      `create-bricole takes one folder, so "${shown(dirs[1]!, "<dir>")}" is not understood.`,
      command(withoutAt(argv, at.slice(1))),
    );
  for (const dir of dirs) refuseMaskedFolder(dir);
  const packages = values.get("--packages");
  return {
    kind: "create",
    dirs,
    at,
    ...(template === undefined ? {} : { template }),
    ...(packages === undefined ? {} : { packages }),
    ...(from === undefined ? {} : { from }),
  };
}

/**
 * `argv` as a Try line when it only reads (`--list`, `--help`, `--version`), or the help: when
 * parsing it would be refused too, as for a second typo, and when it would create a folder, since a
 * typo is never corrected into a command that writes.
 */
function retry(argv: readonly string[], cwd: string): string {
  try {
    // As printed: a URL's credentials, query and fragment are left out of the Try line.
    if (parseCommand(argv.map(withoutTypedUrlSecrets), cwd).kind === "create")
      return `${program} --help`;
  } catch (error) {
    if (error instanceof UsageError) return `${program} --help`;
    throw error;
  }
  return command(argv);
}

/** A missing template is answered with the list; any other missing value with the help. */
function missingValueFix(flag: string): string {
  return flag === "--template" ? `${program} --list` : `${program} --help`;
}
