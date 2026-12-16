// The name the reader types, and the errors every command raises. Installed, the
// program is `bricole-operator`. Started through a checkout's root script (`bun run operator`,
// `bun run admin`), it is not on the reader's PATH, so messages name the script.
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  hiddenValue,
  pasted as pastedValue,
  shown as displayValue,
  whyMasked,
  withoutTypedUrlSecrets,
} from "./typed.generated";

/** A value the reader typed, as an error may quote it, masked when it may be a secret. */
export { displayValue, hiddenValue };

const script = process.env["npm_lifecycle_event"];
const inCheckout = !import.meta.dir.split(sep).includes("node_modules");

function programName(): string {
  if (inCheckout) {
    if (script === "operator" || script === "admin") return "bun run operator";
    return `bun ${pasted(shown(join(import.meta.dir, "cli.ts")))}`;
  }
  const bin = Bun.which("bricole-operator");
  return bin && !bin.split(sep).includes("node_modules") && !bin.includes("bunx-")
    ? "bricole-operator"
    : "bunx bricole-operator";
}

export const program = programName();

/** Started by the checkout's `bun run admin` (tools/admin.ts), which sets the script name itself. */
export const devAdminWrapper = inCheckout && script === "admin";

/** What the reader types to run an admin command: `bun run admin` through the checkout's wrapper. */
export const adminProgram = devAdminWrapper ? "bun run admin" : `${program} admin`;

export const packageDir = join(import.meta.dir, "..");

export async function version(): Promise<string> {
  const manifest = (await Bun.file(join(packageDir, "package.json")).json()) as {
    version: string;
  };
  return manifest.version;
}

/** The operator file a command reads when `--config` names none. */
export const defaultConfig = "bricole.jsonc";

/**
 * A path as the reader would type it from the working directory, each part masked as a typed value
 * is. A URL given as a path is hidden whole when it carries userinfo, a query or a fragment, since
 * resolving it to a path has already collapsed its `//` and no part alone reads as a URL.
 */
export function shown(path: string, cwd = process.cwd()): string {
  const rel = relative(cwd, path);
  const display = rel === "" || isAbsolute(rel) || rel.startsWith(`..${sep}..`) ? path : rel;
  const asUrl = display
    .split(sep)
    .join("/")
    .replace(/([a-z][a-z0-9+.-]*:)\/(?!\/)/gi, "$1//");
  if (withoutTypedUrlSecrets(asUrl) !== asUrl) return "(hidden)";
  return display.split(sep).map(displayValue).join(sep);
}

/**
 * Why a typed path is refused, or undefined when printing it would mask nothing: a URL in it
 * carrying userinfo, a query or a fragment, or a part shaped like a token. Decided from the path as
 * typed, since resolving it collapses a URL's `//` and `..` and can leave nothing that reads as a
 * URL. The sentence shows the path with each such part as (hidden), so it names the part to change
 * without printing it, and says how to get past it.
 */
export function pathRefusal(typed: string, what: string): string | undefined {
  if (withoutTypedUrlSecrets(typed) !== typed)
    return `${what} ${whyMasked(typed)}, so it is neither read nor printed; name the file by its path on disk.`;
  // Even places hold the path's parts, odd ones the separators between them.
  const parts = typed.split(/([\\/])/);
  const masked = (index: number) => index % 2 === 0 && whyMasked(parts[index]!) !== undefined;
  const last = parts.findLastIndex((_, index) => masked(index));
  if (last === -1) return undefined;
  const shownPath = parts.map((part, index) => (masked(index) ? "(hidden)" : part)).join("");
  const why = whyMasked(parts[last]!);
  const several = parts.filter((_, index) => masked(index)).length > 1;
  return last === parts.length - 1
    ? `${what} ${shownPath} is not used: the file name shown as (hidden) ${why}, so no message may print it; rename the file.`
    : `${what} ${shownPath} is not used: the ${several ? "last " : ""}folder shown as (hidden) ${why}, so no message may print its name; rename that folder, or run from inside it and name the file from there.`;
}

/** Whether a typed path is refused, as `pathRefusal` says. */
export const maskedPath = (typed: string) => pathRefusal(typed, "") !== undefined;

/** ` --config <file>`, or nothing for the default file, as a command line names it. */
export function configFlag(path: string, cwd = process.cwd()): string {
  return resolve(cwd, defaultConfig) === path ? "" : ` --config ${pasted(shown(path, cwd))}`;
}

/**
 * A recovery command's word, or `hiddenValue` when it may be a secret, including a path `shown`
 * has already masked a part of.
 */
export function pasted(word: string): string {
  return word.includes("(hidden)") ? hiddenValue : pastedValue(word);
}

/**
 * An error the reader can act on: one sentence naming the value at fault, then the command that
 * fixes it. Exit 2 when the command was not understood or an input is missing or malformed, and
 * nothing was read or written; exit 1 when it was understood and failed.
 */
export class CliError extends Error {
  override name = "CliError";
  readonly try: string | null;
  readonly exitCode: 1 | 2;
  constructor(message: string, fix: string | undefined, exitCode: 1 | 2) {
    // Every reporter prints what is kept here: a sentence never shows the hidden-value marker, and
    // a command that would repeat a hidden value is no command at all.
    super(message.replaceAll(hiddenValue, "(hidden)"));
    this.try = fix === undefined || fix.includes(hiddenValue) ? null : fix;
    this.exitCode = exitCode;
  }
}

export const usageError = (message: string, fix?: string) => new CliError(message, fix, 2);
export const failure = (message: string, fix?: string) => new CliError(message, fix, 1);
