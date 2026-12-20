// What bricole prints when it stops: one sentence naming what went wrong, and the
// command that fixes it. Exit 2 when the command was not understood and nothing was read or
// written; exit 1 when it was understood and failed.
import {
  credentialPrefix,
  hiddenValue,
  pasted,
  shown,
  signInToken,
  tokenRun,
  withoutUrlSecrets,
} from "./typed";

export { hiddenValue, pasted, shown } from "./typed";

export type Failure = {
  /** A stable word for scripts: `usage`, a host's error code, or one of this CLI's. */
  readonly code: string;
  /**
   * The exact command that fixes it, or null when nothing the reader can run does, such as a host
   * role only an admin grants: the sentence then says who can.
   */
  readonly try: string | null;
  readonly exit: 1 | 2;
  /** The artifact the failed command reached or created, for the author to resume with. */
  readonly artifact?: string | undefined;
  /** Extra fields for `--json`, such as a host refusal's status and recovery fields. */
  readonly fields?: Readonly<Record<string, unknown>> | undefined;
};

export class CliError extends Error {
  readonly failure: Failure;
  /**
   * True when the sentence carries text this CLI did not write, such as a host's refusal or a
   * system error's message, which may quote a typed value as it was typed. Every other sentence is
   * the CLI's own, which quotes a typed value only through `shown`.
   */
  readonly quotes: boolean;

  constructor(message: string, failure: Failure, quotes = false) {
    super(message);
    this.failure = failure;
    this.quotes = quotes;
  }
}

/** The command was not understood: a typo, a missing or malformed input. */
export const usageError = (message: string, fix: string | null) =>
  new CliError(message, { code: "usage", try: fix, exit: 2 });

/**
 * The name the reader types: the bare `bricole` when it is installed globally, else
 * `bunx bricole`, which runs it from a project's node_modules, from a checkout's workspace, or
 * fetched by bunx.
 */
export function programName(script: string, bunInstall?: string): string {
  const path = script.replaceAll("\\", "/");
  const custom = bunInstall?.replaceAll("\\", "/").replace(/\/$/, "");
  const globalRoots = [
    "/.bun/install/global/",
    "/.bun/bin/",
    "/lib/node_modules/",
    "/npm/node_modules/",
    "/mise/installs/npm-",
    ...(custom === undefined || custom === ""
      ? []
      : [`${custom}/install/global/`, `${custom}/bin/`]),
  ];
  return globalRoots.some((root) => path.includes(root)) ? "bricole" : "bunx bricole";
}

export const program = programName(process.argv[1] ?? "", process.env["BUN_INSTALL"]);

/** The reader's command as they typed it, ready to paste, with any value that may be a secret replaced. */
export const commandLine = (argv: readonly string[]) => [program, ...argv.map(word)].join(" ");

/** One argument for a pasted command: `--flag=value` keeps the flag and masks only the value. */
function word(part: string): string {
  const attached = /^(--[a-z][\w-]*=)([\s\S]*)$/.exec(part);
  if (attached?.[1] !== undefined && shown(attached[1]) === attached[1])
    return `${attached[1]}${pasted(attached[2] ?? "")}`;
  return pasted(part);
}

/**
 * Text that quotes typed or file-system values in passing, such as a validator's issues: each
 * sign-in token is hidden whole first, wherever it sits, since a run-by-run rule could stop at one
 * of its colons; then each run shaped like a token, and the rest is kept.
 */
export const masked = (text: string) =>
  text
    .replace(signInTokens, "(hidden)")
    .replace(tokenShaped, "(hidden)")
    .replace(/\p{Cc}/gu, " ");

const signInTokens = new RegExp(signInToken.source, "gi");

/** Each whitespace-separated run holding a credential's prefix, and each run shaped like a token. */
const tokenShaped = new RegExp(
  String.raw`\S*${credentialPrefix.source}\S*|${tokenRun.source}`,
  "gi",
);

/** A content digest, which names public bytes. */
const digest = /sha256:[0-9a-f]{64}/;

/** True for a value that is one content digest, public whatever masking makes of its long run. */
const isContentDigest = (value: string) => new RegExp(`^${digest.source}$`).test(value);

/** True for a typed value an error never prints as typed: `shown` changes it, and it is no digest. */
const hiddenWhenTyped = (value: string) =>
  value !== "" && shown(value) !== value && !isContentDigest(value);

/**
 * `masked`, with each content digest kept: `sha256:` and 64 hex digits names public bytes, as an
 * upload's refusal does, and is never a credential.
 */
const maskedKeepingDigests = (text: string) =>
  text
    .split(new RegExp(`(${digest.source})`))
    .map((part, index) => (index % 2 === 1 ? part : masked(part)))
    .join("");

/**
 * Text that may quote what the reader typed, as a host's refusal does: a URL's credentials, query
 * and fragment removed, and each run shaped like a token hidden, with every content digest kept.
 */
export const redacted = (text: string) => maskedKeepingDigests(withoutUrlSecrets(text));

/**
 * `redacted` for text that may quote values the reader typed. Each typed value an error would not
 * print as typed is replaced whole by its masked form where it stands whole: after the start, a
 * space or an opening quote, and before the end or a space, punctuation between. A value holding a
 * space is then hidden entirely, and the full stop after it is kept. Everything else is `redacted`
 * as the host wrote it, so a typed value inside a longer run, as `pat_x` is in `pat_xyz`, leaves
 * that run to the run-by-run rule.
 */
function redactedOf(typed: readonly string[]): (text: string) => string {
  const quoted = typed.filter(hiddenWhenTyped).toSorted((a, b) => b.length - a.length);
  if (quoted.length === 0) return redacted;
  const escaped = quoted.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const whole = new RegExp(
    String.raw`(?<=^|\s|(?:^|\s)["'(\[])(?:${escaped.join("|")})(?=[.,;:!?)\]"']*(?:\s|$))`,
    "g",
  );
  return (text) => {
    let done = "";
    let from = 0;
    for (const match of text.matchAll(whole)) {
      done += redacted(text.slice(from, match.index)) + shown(match[0]);
      from = match.index + match[0].length;
    }
    return done + redacted(text.slice(from));
  };
}

/** Every string in a value, at any depth and its keys included, through `redact`. */
function redactedDeep<T>(value: T, redact: (text: string) => string): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactedDeep(item, redact)) as T;
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, member]) => [redact(key), redactedDeep(member, redact)]),
    ) as T;
  return value;
}

/**
 * A failure of `bricole call` as printed: every field and the Try line through `maskedFailure`, and
 * the sentence too when it quotes text the CLI did not write. The CLI's own sentence is printed as
 * written, so the agent token's placeholder in it is never mistaken for a credential.
 */
export function callFailure(
  error: CliError,
  typed: readonly string[] = [],
): { message: string; failure: Failure } {
  const hidden = maskedFailure(error.message, error.failure, typed);
  return error.quotes ? hidden : { message: error.message, failure: hidden.failure };
}

/**
 * A failure of `bricole call`, whose arguments are anything the reader typed and whose host may
 * quote one back in its sentence or recovery fields: the sentence and every field, key or value,
 * are masked, each typed flag value whole, and a Try line that would show one is left out.
 */
export function maskedFailure(
  message: string,
  failure: Failure,
  /** The flag values the reader typed, which a host may quote back. */
  typed: readonly string[] = [],
): { message: string; failure: Failure } {
  const fix = failure.try;
  const redact = redactedOf(typed);
  return {
    message: redact(message),
    failure: {
      ...failure,
      try: fix !== null && redact(fix) !== fix ? hiddenValue : fix,
      fields: failure.fields === undefined ? undefined : redactedDeep(failure.fields, redact),
    },
  };
}
