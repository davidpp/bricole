// bricole's grammar: the commands, their one positional and their flags, the help each prints,
// and the router that reads an argument vector against them. node:util's parseArgs splits the
// words, with each one's place in argv; the router finds the command, gives each flag its value and
// words every refusal itself. Apart from the CLI so tests run real argument vectors through it.
import { parseArgs } from "node:util";
import { ArtifactId, mcpArgumentNames, type Operation } from "@bricole/protocol";
import manifest from "../package.json" with { type: "json" };
import {
  argumentsFromFlags,
  asToolSpelling,
  checkPathArguments,
  helpLine as helpOfOperation,
  missingArgument,
  kebab,
  listing,
  listingDocument,
  operationHelp,
  resolve,
  startExamples,
  toolName,
  toolNames,
  toolOf,
  unknownArgument,
  writeOnly,
  type CallCommand,
} from "./call";
import { configHelp } from "./config";
import { hostFromEnvironment } from "./environment";
import { CliError, commandLine, hiddenValue, program, shown, usageError } from "./errors";
import { distance, nearest, nearestOption, optionName } from "./typed";

type Option = {
  readonly type: "string" | "boolean";
  /** The value's placeholder in help, for a string option. */
  readonly value?: string;
  readonly help: string;
};

type Spec = {
  readonly positional?: { readonly name: string; readonly required: boolean };
  readonly summary: string;
  readonly about: string;
  readonly options: Readonly<Record<string, Option>>;
  readonly examples: readonly string[];
};

const json: Option = { type: "boolean", help: "Print one JSON document, on failure too" };
const artifact: Option = {
  type: "string",
  value: "<id>",
  help: "Act on this artifact instead of the folder's linked one",
};

export const commands = {
  publish: {
    positional: { name: "dir", required: false },
    summary: "Publish a build, dist/ by default, to this folder's artifact",
    about: `Publish <dir>, dist/ by default, as ./bricole.json describes it. Every file in <dir> is
published and served to the artifact's readers, so name the build folder; for a folder that holds
only the site, such as one page, name it as . from inside it. A <dir> holding .env, .git or
node_modules is refused. The first publish in a folder creates an artifact and links the folder
to it in .bricole/artifact.json, which is never published. Every later publish adds a revision
to that artifact, and stops if someone else published since this folder's last publish: look at
their revision, then publish over it with --replace.

${configHelp}`,
    options: {
      title: {
        type: "string",
        value: "<title>",
        help: "The artifact's title: required to create one, kept otherwise",
      },
      replace: {
        type: "string",
        value: "<revision>",
        help: "Publish over this revision, the newest, which this folder did not publish",
      },
      artifact: { ...artifact, help: "Publish to this artifact; the link is left as it is" },
      new: { type: "boolean", help: "Create a new artifact; the link is neither read nor written" },
      config: { type: "string", value: "<path>", help: "Read another bricole.json" },
      "credential-stdin": {
        type: "boolean",
        help: "Read a mint_publish_credential answer on stdin, not BRICOLE_TOKEN",
      },
      json: { ...json, help: "Print one JSON document: artifact, revision, url and requests" },
    },
    examples: [
      'bricole publish --title "Field station opening"',
      'bricole publish . --title "Field station opening"',
      "bricole publish",
    ],
  },
  rollback: {
    positional: { name: "revision", required: true },
    summary: "Publish an earlier revision again as the newest",
    about: `Publish an earlier revision's files again as the artifact's newest revision. Nothing is
uploaded. The app's data and the migrations already applied stay as they are.`,
    options: { artifact, json },
    examples: ["bricole rollback 1"],
  },
  login: {
    summary: "Sign in to BRICOLE_URL's host through a browser",
    about: `Sign in to the host at BRICOLE_URL as yourself, so every command works without
BRICOLE_TOKEN. It prints the address to open on stderr and opens it in your browser, then keeps
running until you allow it, for up to 10 minutes: an agent starts it in the background and passes
the address on to the person. The host sends the sign-in back to 127.0.0.1 on this computer, so a
browser on another computer, as over SSH or in a container, ends on an address beginning
http://127.0.0.1 that does not load. Hand that address to the waiting login: paste it into the
login's terminal, or pipe it to login --finish, which reads it on stdin, never as an argument.
An exported BRICOLE_TOKEN is still used first. Running login again replaces the sign-in kept on
this computer; the earlier connection stays listed on the host's Connected agents page until you
disconnect it there or it goes unused.`,
    options: {
      finish: {
        type: "boolean",
        help: "Hand the waiting login the address the browser ended on, read on stdin",
      },
      json: {
        ...json,
        help: "Print one JSON document: host, scopes, connections, active; with --finish, taken",
      },
    },
    examples: ["bricole login", "bricole login --finish"],
  },
} as const satisfies Record<string, Spec>;

export type CommandName = keyof typeof commands;

const topLevel = ["publish", "rollback", "call", "login", "help"] as const;

const isCommand = (name: string): name is CommandName => Object.hasOwn(commands, name);

export const usage = `Usage: ${program} <command> [options]

Publish a folder to a Bricole host, and manage what you published.

Commands:
  publish [<dir>]            ${commands.publish.summary}
  rollback <revision>        ${commands.rollback.summary}
  call <operation>           Run one host operation; ${program} call --help lists them all
  login                      ${commands.login.summary}
  help [<command>]           Show a command's help

Start here:
${startExamples.map((example) => `  ${program} ${example}`).join("\n")}

Options:
  --json                     Print one JSON document, the version and failures included
  -h, --help                 Show help
  -v, --version              Show the version

Environment:
  BRICOLE_URL                The host's address, such as https://bricole.example.com
  BRICOLE_TOKEN              An agent token, pat_…, from the host's admin; used instead of a sign-in when set

Run ${program} <command> --help for details.`;

const positionalOf = (spec: Spec) =>
  spec.positional === undefined
    ? ""
    : spec.positional.required
      ? ` <${spec.positional.name}>`
      : ` [<${spec.positional.name}>]`;

/** One command's help: usage, what it does, its flags one per line, and examples. */
export function commandHelp(name: CommandName): string {
  const spec: Spec = commands[name];
  const flags = Object.entries(spec.options).map(([flag, option]) => {
    const head = `--${flag}${option.value === undefined ? "" : ` ${option.value}`}`;
    return `  ${head.padEnd(22)} ${option.help}`;
  });
  return [
    `Usage: ${program} ${name}${positionalOf(spec)} [options]`,
    "",
    spec.about,
    "",
    "Options:",
    ...flags,
    `  ${"-h, --help".padEnd(22)} Show help`,
    `  ${"-v, --version".padEnd(22)} Show the version`,
    "",
    spec.examples.length === 1 ? "Example:" : "Examples:",
    ...spec.examples.map((example) => `  ${example.replace(/^bricole /, `${program} `)}`),
  ].join("\n");
}

export type Values = Readonly<Record<string, string | boolean | undefined>>;

export type Parsed =
  /** `document` is what --json prints in place of `{help: text}`, for call's listings. */
  | { readonly kind: "help"; readonly text: string; readonly document?: unknown }
  | { readonly kind: "version" }
  | {
      readonly kind: "run";
      readonly command: CommandName;
      readonly positional: string | undefined;
      readonly values: Values;
    }
  | { readonly kind: "call"; readonly call: CallCommand };

/**
 * One flag as typed: its place in argv, its name without a value (or the whole word, when what
 * precedes its `=` is no plain option name), and the value it took.
 */
type Flag = {
  readonly at: number;
  readonly typed: string;
  readonly value: string | undefined;
  /** True for `--flag=value`. */
  readonly inline: boolean;
};

type Word = { readonly at: number; readonly value: string };

/** Flags every command takes: help, version and --json. Help and version end the command. */
const globalFlags = new Set(["--json", "-h", "--help", "-v", "--version"]);

/**
 * Every flag name by type, so a name means the same wherever it appears: each command's options,
 * call's own flags and every operation's arguments, which all take a value.
 */
const anyOption = new Map<string, Option["type"]>([
  ...toolNames.flatMap((name) =>
    mcpArgumentNames(resolve(name) as Operation).flatMap((argument) => [
      [argument, "string"] as const,
      [kebab(argument), "string"] as const,
    ]),
  ),
  ["input", "string"],
  ["output", "string"],
  // Last, so a command's own switch keeps its meaning before the command whatever an operation adds.
  ...Object.values(commands).flatMap((spec: Spec) =>
    Object.entries(spec.options).map(([name, option]) => [name, option.type] as const),
  ),
]);

/** True when a long flag takes the next word as its value. */
function takesValue(typed: string, command: string | undefined): boolean {
  if (!typed.startsWith("--") || globalFlags.has(typed)) return false;
  // No operation argument is a bare switch, so call's words split the same way for each of them.
  if (command === "call") return true;
  const name = typed.slice(2);
  // A mistyped flag counts as the one it is nearest, so its value is not read as the command.
  return (
    (anyOption.get(name) ?? anyOption.get(nearest(name, [...anyOption.keys()]) ?? "")) === "string"
  );
}

/**
 * Splits argv into words and flags with parseArgs, which knows no flag, so every one arrives
 * without a value and in its own place. A flag that takes one gets the word right after it; a flag
 * never takes another flag, so `--title --help` is a title missing. Everything after `--` is rest.
 */
function lex(argv: readonly string[]) {
  const { tokens } = parseArgs({
    args: [...argv],
    options: {},
    strict: false,
    allowPositionals: true,
    tokens: true,
  });
  const words: Word[] = [];
  const flags: Flag[] = [];
  let rest: readonly string[] = [];
  let waiting: number | undefined;
  for (const token of tokens) {
    if (token.kind === "option-terminator") {
      rest = argv.slice(token.index + 1);
      break;
    }
    if (token.kind === "option") {
      // `-abc` is one word, however many short options parseArgs reads in it.
      if (flags.at(-1)?.at === token.index) continue;
      const typed = optionName(argv[token.index] ?? "");
      const inline = token.inlineValue === true;
      flags.push({ at: token.index, typed, value: inline ? token.value : undefined, inline });
      waiting = !inline && takesValue(typed, words[0]?.value) ? flags.length - 1 : undefined;
      continue;
    }
    const flag = waiting === undefined ? undefined : flags[waiting];
    waiting = undefined;
    if (flag !== undefined && flag.at === token.index - 1) {
      flags[flags.indexOf(flag)] = { ...flag, value: token.value };
      continue;
    }
    words.push({ at: token.index, value: token.value });
  }
  return { words, flags, rest };
}

const unknownCommand = (typed: string, meant: string | undefined) =>
  `Unknown command "${shown(typed)}".${meant === undefined ? "" : ` Did you mean "${meant}"?`}`;

/**
 * The command a mistyped word most likely meant: the nearest, when the word is a prefix of it or
 * needs fewer edits than it has letters. A word as far from every command as list is from publish
 * is not a typo of one, and is answered with the command list.
 */
function nearCommand(typed: string): string | undefined {
  const meant = nearest(typed, topLevel);
  const word = typed.toLowerCase();
  return meant !== undefined && (meant.startsWith(word) || distance(word, meant) < word.length)
    ? meant
    : undefined;
}

/** The host's Connected agents page, at BRICOLE_URL's host when it names one. */
function connectionsPage(): string {
  try {
    return `the host's Connected agents page, ${hostFromEnvironment().origin}/connections`;
  } catch {
    return "your host's Connected agents page, /connections";
  }
}

/**
 * A word that names no command. logout is answered with where a sign-in ends, never corrected
 * into login, its opposite. Near a command, it is corrected as any typo is; otherwise it most
 * likely names something done on the host, so Try lists the operations call runs.
 */
const notACommand = (word: Word, fix: Fix) => {
  if (word.value.toLowerCase() === "logout")
    return usageError(
      `bricole has no logout: to sign out, disconnect Bricole CLI on ${connectionsPage()}.`,
      null,
    );
  const meant = nearCommand(word.value);
  return meant === undefined
    ? usageError(
        `${unknownCommand(word.value, undefined)} Host operations run through call.`,
        `${program} call --help`,
      )
    : usageError(unknownCommand(word.value, meant), fix(word.at, meant));
};

/**
 * The operation a mistyped name most likely meant: the nearest, when the name is a prefix of it or
 * within two edits. An artifact's own tool sits further from every operation, as read_notes does
 * from read_rows, and is never corrected into one.
 */
function nearOperation(typed: string): string | undefined {
  const spelled = asToolSpelling(typed).toLowerCase();
  const meant = nearest(spelled, toolNames);
  return meant !== undefined && (meant.startsWith(spelled) || distance(spelled, meant) <= 2)
    ? meant
    : undefined;
}

/**
 * A name that is not an operation. Near one, it is corrected as any typo is; otherwise, and also
 * when an artifact is known, the sentence says an artifact's own tools run through call_artifact_tool. Far
 * from every operation with an artifact known, Try is inspect_artifact there, whose tools.list names them.
 */
function unknownOperation(typed: Word, known: string | undefined, fixes: Fixes): CliError {
  const head = `Unknown operation "${shown(typed.value)}" in bricole ${manifest.version}.`;
  const meant = nearOperation(typed.value);
  if (meant !== undefined)
    return usageError(
      `${head} Did you mean "${meant}"?${known === undefined ? "" : " An artifact's own tools run through call_artifact_tool, and inspect_artifact's answer lists them under tools.list."}`,
      fixes(`${program} call ${meant} --help`)(typed.at, meant),
    );
  return usageError(
    `${head} An artifact's own tools are not host operations: inspect_artifact's answer lists them under tools.list, and call_artifact_tool runs one, as call call_artifact_tool --name <tool> --arguments <json>.`,
    known === undefined
      ? `${program} call --help`
      : `${program} call inspect_artifact --artifact ${known}`,
  );
}

/**
 * The help line a correction offers in place of a command that does more than read the host, or
 * undefined for one that only reads it. Publish and rollback write; under call, any operation but a
 * GET writes, and --input or --output reads or writes a local file, which a typo must not reach.
 */
function effectsHelp(parsed: Parsed): string | undefined {
  const effects =
    parsed.kind === "call"
      ? parsed.call.operation.http.method !== "GET" ||
        parsed.call.input !== undefined ||
        parsed.call.output !== undefined
      : parsed.kind === "run";
  return effects ? helpOf(parsed) : undefined;
}

/**
 * The reader's command with the word at `at` replaced by `words`, when that passes every check made
 * before sending and only reads the host. A correction that writes, or reads or writes a local file,
 * becomes that command's help, since a typo is never corrected into an effect, and so does one that
 * leaves out an argument the operation requires; one the router would refuse in turn, such as for a
 * second typo or a write-only flag, becomes `fallback`, the help of the command the router read.
 */
function corrected(
  argv: readonly string[],
  at: number,
  words: readonly string[],
  fallback: string,
  linked: () => string | undefined,
): string {
  const next = [...argv.slice(0, at), ...words, ...argv.slice(at + 1)];
  let parsed: Parsed;
  try {
    parsed = parseCommandLine(next);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return fallback;
  }
  if (parsed.kind === "call" && missingArgument(parsed.call, linked() !== undefined) !== undefined)
    return helpOf(parsed);
  const line = commandLine(next);
  // A correction that would repeat a hidden value offers the command's help instead.
  return (
    effectsHelp(parsed) ??
    (line.includes(hiddenValue) && parsed.kind !== "help" ? helpOf(parsed) : line)
  );
}

/** The help line of a command the router read. */
function helpOf(parsed: Parsed): string {
  if (parsed.kind === "call") return helpOfOperation(parsed.call.operation);
  return parsed.kind === "run" ? `${program} ${parsed.command} --help` : `${program} --help`;
}

/**
 * Reads an argument vector against the grammar. Options may come before or after the command. A
 * typo's Try line repeats the reader's command with the one word corrected, any value that may be
 * a secret replaced, so a token passed by mistake is never printed back.
 */
export function parseCommandLine(
  argv: readonly string[],
  /** The folder's linked artifact, read only for a refusal: an unknown operation, or a correction. */
  linked: () => string | undefined = () => undefined,
): Parsed {
  const { words, flags, rest } = lex(argv);
  const fixes: Fixes =
    (fallback) =>
    (at, ...replacement) =>
      corrected(argv, at, replacement, fallback, linked);
  const fix = fixes(`${program} --help`);
  const [first, second] = words;
  if (first === undefined) {
    const found = globalOnly(flags, [...rest], `${program} --help`, fix);
    if (found.version && !found.help) return { kind: "version" };
    return { kind: "help", text: usage };
  }
  if (first.value === "help") return helpCommand(words, flags, rest, fixes, linked);
  if (first.value === "call")
    return callCommand(second, words.slice(2), flags, rest, fixes, linked);

  if (!isCommand(first.value)) {
    // An operation typed as a command is run through call.
    const operation = resolve(first.value);
    if (operation !== undefined)
      throw usageError(
        unknownCommand(first.value, `call ${toolName(operation)}`),
        fix(first.at, "call", toolName(operation)),
      );
    throw notACommand(first, fix);
  }
  const name = first.value;
  const spec: Spec = commands[name];
  const options = spec.options;
  const values: Record<string, string | boolean> = {};
  const helpLine = `${program} ${name} --help`;
  const fixHere = fixes(helpLine);
  let help = false;
  let version = false;
  for (const flag of flags) {
    const { at, typed } = flag;
    if (typed === "-h" || typed === "--help" || typed === "-v" || typed === "--version") {
      if (flag.inline) throw usageError(`${typed} takes no value.`, fixHere(at, typed));
      if (typed === "-h" || typed === "--help") help = true;
      else version = true;
      continue;
    }
    const key = typed.startsWith("--") ? typed.slice(2) : typed;
    const option = Object.hasOwn(options, key) ? options[key] : undefined;
    if (option === undefined) {
      if (flag.inline && globalFlags.has(typed))
        throw usageError(`${typed} takes no value.`, fixHere(at, typed));
      const meant = typed.startsWith("--") ? nearestOption(key, Object.keys(options)) : undefined;
      // A switch is offered bare: with the value typed it would be refused again.
      const value =
        flag.inline && options[meant ?? ""]?.type === "string" ? `=${flag.value ?? ""}` : "";
      throw usageError(
        `Unknown option "${shown(typed)}" for ${name}.${meant === undefined ? "" : ` Did you mean "--${meant}"?`}`,
        meant === undefined ? helpLine : fixHere(at, `--${meant}${value}`),
      );
    }
    if (option.type === "boolean") {
      if (flag.inline)
        throw usageError(
          `--${key} takes no value.`,
          globalFlags.has(typed) ? fixHere(at, typed) : helpLine,
        );
      values[key] = true;
      continue;
    }
    if (flag.value === undefined)
      throw usageError(
        `--${key} needs a value: --${key} ${option.value ?? "<value>"}, or --${key}=<value> for one that starts with -.`,
        helpLine,
      );
    if (values[key] !== undefined) throw usageError(`--${key} is given twice.`, helpLine);
    values[key] = flag.value;
  }
  if (help) return { kind: "help", text: commandHelp(name) };
  if (version) return { kind: "version" };

  const positionals = [...words.slice(1).map((word) => word.value), ...rest];
  const positional = spec.positional;
  const allowed = positional === undefined ? 0 : 1;
  // The address holds the sign-in's code, which an argument would leave in the shell's history.
  if (name === "login" && values["finish"] === true && positionals.length > 0)
    throw usageError(
      "The address the browser ended on is read from stdin, never taken as an argument, since it holds the sign-in's code.",
      helpLine,
    );
  if (positionals.length > allowed)
    throw usageError(
      `${name} takes ${positional === undefined ? "no argument" : `one ${positional.name === "dir" ? "folder" : positional.name}`}, so "${shown(positionals[allowed] ?? "")}" is not understood.`,
      helpLine,
    );
  if (positional?.required === true && positionals[0] === undefined)
    throw usageError(
      `${name} needs a ${positional.name}.`,
      // The reader chooses the value: an example's would act on something they did not name.
      helpLine,
    );
  return { kind: "run", command: name, positional: positionals[0], values };
}

type Fix = (at: number, ...replacement: string[]) => string;

/** Corrections whose fallback, for one refused in turn, is the help line given. */
type Fixes = (fallback: string) => Fix;

/** `help`, `help <command>` or `help call <operation>`. */
function helpCommand(
  words: readonly Word[],
  flags: readonly Flag[],
  rest: readonly string[],
  fixes: Fixes,
  linked: () => string | undefined,
): Parsed {
  const fix = fixes(`${program} --help`);
  const [, word, verb] = words;
  // A word that names no command is refused before any word after it, which it has no help for.
  if (
    word !== undefined &&
    word.value !== "help" &&
    word.value !== "call" &&
    !isCommand(word.value)
  )
    throw notACommand(word, fix);
  // An operation that does not exist is named before any word after it, so no Try line offers
  // help on it.
  if (word?.value === "call" && verb !== undefined && resolve(verb.value) === undefined)
    throw unknownOperation(verb, linked(), fixes);
  // After help's command, call takes its operation; any further word is refused.
  const extra = words[word?.value === "call" ? 3 : 2];
  // The Try line is the words before the extra one: a flag's value, which may be a secret, is never
  // carried into it.
  if (extra !== undefined)
    throw usageError(
      `help takes one command, so "${shown(extra.value)}" is not understood.`,
      commandLine(words.slice(0, words.indexOf(extra)).map((part) => part.value)),
    );
  globalOnly(flags, [...rest], `${program} help`, fix);
  if (word === undefined || word.value === "help") return { kind: "help", text: usage };
  if (word.value === "call") {
    if (verb === undefined) return { kind: "help", text: listing(), document: listingDocument() };
    const operation = resolve(verb.value);
    if (operation === undefined) throw unknownOperation(verb, linked(), fixes);
    return { kind: "help", text: operationHelp(operation), document: toolOf(operation) };
  }
  if (isCommand(word.value)) return { kind: "help", text: commandHelp(word.value) };
  throw notACommand(word, fix);
}

/** The schema's name for a flag: as typed, or the camelCase of a kebab-case one. */
function argumentOf(typed: string, names: readonly string[]): string | undefined {
  if (!typed.startsWith("--")) return undefined;
  const name = typed.slice(2);
  if (names.includes(name)) return name;
  return names.find((candidate) => kebab(candidate) === name);
}

/**
 * `call <operation>`: the operation by any accepted spelling, then its flags. A write-only argument
 * typed as a flag is refused before anything else is said about the command, so no Try line can
 * repeat it.
 */
function callCommand(
  word: Word | undefined,
  extra: readonly Word[],
  flags: readonly Flag[],
  rest: readonly string[],
  fixes: Fixes,
  linked: () => string | undefined,
): Parsed {
  const fix = fixes(`${program} --help`);
  for (const flag of flags)
    if (flag.inline && globalFlags.has(flag.typed) && flag.typed !== "--json")
      throw usageError(`${flag.typed} takes no value.`, fix(flag.at, flag.typed));
  if (word === undefined) {
    // Without an operation only the global flags are understood, as beside any command's --help.
    const { help, version } = globalOnly(flags, [...rest], `${program} call --help`, fix);
    if (help) return { kind: "help", text: listing(), document: listingDocument() };
    if (version) return { kind: "version" };
    throw usageError(
      "call needs an operation, named as its MCP tool, such as list_artifacts.",
      `${program} call --help`,
    );
  }
  const operation = resolve(word.value);
  if (operation === undefined) {
    // The artifact as typed when it is an artifact ID, else the folder's link. Any other typed
    // value is never repeated: it may be a secret, and inspect_artifact could not use it.
    const typed = flags.find((flag) => flag.typed === "--artifact")?.value;
    const id = ArtifactId.safeParse(typed);
    throw unknownOperation(
      word,
      typed === undefined ? linked() : id.success ? id.data : undefined,
      fixes,
    );
  }
  const helpLine = helpOfOperation(operation);
  const fixHere = fixes(helpLine);
  const names = mcpArgumentNames(operation);
  const secrets = flags.length === 0 ? new Set<string>() : writeOnly(operation);
  for (const flag of flags) {
    const argument = argumentOf(flag.typed, names);
    if (argument !== undefined && secrets.has(argument))
      throw usageError(
        `--${argument} is a secret, so it is never taken as a flag: send it in the --input document.`,
        helpLine,
      );
  }
  const bytesOut = operation.responses.some((success) => success.body.kind === "bytes");
  const own = ["input", ...(bytesOut ? ["output"] : [])];
  const given = new Map<string, string[]>();
  const owned: Record<string, string> = {};
  let help = false;
  let version = false;
  for (const flag of flags) {
    const { at, typed } = flag;
    if (typed === "-h" || typed === "--help") help = true;
    else if (typed === "-v" || typed === "--version") version = true;
    else if (typed === "--json") {
      if (flag.inline) throw usageError("--json takes no value.", fixHere(at, typed));
    } else {
      const key = own.includes(typed.slice(2)) ? typed.slice(2) : argumentOf(typed, names);
      if (key === undefined || !typed.startsWith("--")) {
        // A word that is no plain option name, as optionName leaves a URL, is corrected to nothing.
        const typedName = typed.startsWith("--") && !typed.includes("=") ? typed.slice(2) : "";
        const meant =
          typedName === ""
            ? undefined
            : nearest(
                typedName.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
                [...names, ...own],
              );
        throw usageError(
          `${unknownArgument(operation, typed)}${meant === undefined ? "" : ` Did you mean "--${meant}"?`}`,
          meant === undefined
            ? helpLine
            : fixHere(at, flag.inline ? `--${meant}=${flag.value ?? ""}` : `--${meant}`),
        );
      }
      if (flag.value === undefined)
        throw usageError(
          `--${key} needs a value: --${key} <value>, or --${key}=<value> for one that starts with -.`,
          helpLine,
        );
      if (own.includes(key)) {
        if (owned[key] !== undefined) throw usageError(`--${key} is given twice.`, helpLine);
        owned[key] = flag.value;
      } else given.set(key, [...(given.get(key) ?? []), flag.value]);
    }
  }
  if (help) return { kind: "help", text: operationHelp(operation), document: toolOf(operation) };
  if (version) return { kind: "version" };
  const stray = extra[0]?.value ?? rest[0];
  if (stray !== undefined)
    throw usageError(`call takes one operation, so "${shown(stray)}" is not understood.`, helpLine);
  // Checked here rather than only before the request, so a Try line that corrects a typo is never a
  // command whose address would be refused in turn.
  checkPathArguments(operation, argumentsFromFlags(operation, given));
  return {
    kind: "call",
    call: { operation, flags: given, input: owned["input"], output: owned["output"] },
  };
}

/** Where no command takes options, only the global flags are understood. */
function globalOnly(
  flags: readonly Flag[],
  words: readonly string[],
  fallback: string,
  fix: Fix,
): { help: boolean; version: boolean } {
  const stray = flags.find((flag) => !globalFlags.has(flag.typed) || flag.inline);
  if (stray !== undefined && globalFlags.has(stray.typed))
    throw usageError(`${stray.typed} takes no value.`, fix(stray.at, stray.typed));
  if (stray !== undefined) {
    const meant = stray.typed.startsWith("--")
      ? nearestOption(stray.typed, ["--help", "--version", "--json"])
      : undefined;
    throw usageError(
      `Unknown option "${shown(stray.typed)}".${meant === undefined ? "" : ` Did you mean "${meant}"?`}`,
      meant === undefined ? fallback : fix(stray.at, meant),
    );
  }
  if (words[0] !== undefined)
    throw usageError(`"${shown(words[0])}" is not understood here.`, fallback);
  return {
    help: flags.some((flag) => flag.typed === "-h" || flag.typed === "--help"),
    version: flags.some((flag) => flag.typed === "-v" || flag.typed === "--version"),
  };
}
