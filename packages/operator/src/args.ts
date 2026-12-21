// The command line: at most one positional, long kebab-case flags as
// `--flag value` or `--flag=value`, -h and -v everywhere, and a usage error that names the word
// at fault and suggests the nearest one. File paths are made absolute against `cwd`.
import { resolve } from "node:path";
import { commandNames, type CommandName } from "./help";
import { CliError, defaultConfig, displayValue, pasted, pathRefusal, usageError } from "./program";
import { nearest, nearestOption, optionName } from "./typed.generated";

export const signIns = ["email", "oidc", "access"] as const;
export type SignIn = (typeof signIns)[number];

export const adminCommands = [
  "actor",
  "role",
  "token",
  "connections",
  "revoke",
  "disable",
  "enable",
] as const;
export type AdminCommand = (typeof adminCommands)[number];

export const hostRoles = ["member", "creator", "admin"] as const;
export type HostRole = (typeof hostRoles)[number];

// Kept in step with packages/protocol's ActorId and ConnectionId, which this package may not import.
const actorId = /^act_[a-z2-7]{26}$/;
const connectionId = /^con_[a-z2-7]{26}$/;

export type Admin =
  | { readonly command: "actor list" }
  | { readonly command: "actor add"; readonly label: string; readonly canCreate: boolean }
  | { readonly command: "role"; readonly actor: string; readonly role: HostRole }
  | {
      readonly command: "revoke";
      readonly actor: string;
      readonly connection: string | undefined;
    }
  | {
      readonly command: "token" | "connections" | "disable" | "enable";
      readonly actor: string;
    };

export type Command =
  | { readonly kind: "help"; readonly command?: CommandName; readonly missing?: true }
  | { readonly kind: "version"; readonly json?: true }
  | {
      readonly kind: "init";
      readonly file: string;
      readonly signIn: SignIn | undefined;
    }
  | { readonly kind: "check"; readonly config: string; readonly diff: string | undefined }
  | {
      readonly kind: "deploy" | "plan";
      readonly config: string;
      readonly new: boolean;
      readonly acceptChange: boolean;
      readonly promote?: true;
      readonly save: boolean;
      readonly json: boolean;
      readonly verbose: boolean;
    }
  | { readonly kind: "login" }
  | { readonly kind: "wrangler"; readonly config: string; readonly args: readonly string[] }
  | {
      readonly kind: "admin";
      readonly config: string;
      /** Whether `--config` named the file, which the checkout's development wrapper refuses. */
      readonly configNamed: boolean;
      readonly admin: Admin;
    };

const valueOptions = new Set(["--config", "--diff", "--sign-in", "--role", "--connection"]);

function verbIndex(args: readonly string[]): number {
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!;
    if (word === "--") break;
    if (!word.startsWith("-")) return i;
    if (valueOptions.has(word) && !args[i + 1]?.startsWith("-")) i++;
  }
  return -1;
}

/** Whether the command line is `plan --json`, whose refusal is one JSON document on stdout. */
export function planJson(argv: readonly string[]): boolean {
  const guard = argv.indexOf("--");
  return (
    argv[verbIndex(argv)] === "plan" &&
    argv.slice(0, guard === -1 ? undefined : guard).includes("--json")
  );
}

function pastedArgument(arg: string): string {
  const at = arg.indexOf("=");
  const flag = arg.slice(0, at);
  return at > 0 && valueOptions.has(flag) ? `${flag}=${pasted(arg.slice(at + 1))}` : pasted(arg);
}

type Correction = (word: string, corrected: string) => string;

function typo(
  kind: "command" | "option",
  word: string,
  choices: readonly string[],
  help: string,
  correct: Correction,
  command?: string,
  suffix = "",
): never {
  const near =
    displayValue(word) === "(hidden)"
      ? undefined
      : (kind === "option" ? nearestOption : nearest)(word, choices);
  const context = command === undefined ? "" : ` for ${command}`;
  throw usageError(
    `Unknown ${kind} "${displayValue(word)}"${context}.${near ? ` Did you mean "${near}"?` : ""}`,
    near ? correct(word + suffix, near + (valueOptions.has(near) ? suffix : "")) : help,
  );
}

type Spec = Readonly<Record<string, "string" | "boolean">>;
const specs: Record<CommandName, Spec> = {
  admin: { config: "string" },
  wrangler: { config: "string" },
  init: { "sign-in": "string" },
  check: { config: "string", diff: "string" },
  deploy: {
    config: "string",
    promote: "boolean",
    new: "boolean",
    save: "boolean",
    "accept-change": "boolean",
  },
  plan: {
    promote: "boolean",
    config: "string",
    new: "boolean",
    "accept-change": "boolean",
    json: "boolean",
    verbose: "boolean",
  },
  login: {},
  help: {},
};
function adminSpec(command: string | undefined): Spec {
  const spec: Record<string, "string" | "boolean"> = { config: "string" };
  if (command === "actor") spec["can-create"] = "boolean";
  if (command === "role") spec["role"] = "string";
  if (command === "revoke") spec["connection"] = "string";
  return spec;
}

type Parsed = {
  readonly flags: Readonly<Record<string, string | true>>;
  readonly positionals: readonly string[];
  readonly help: boolean;
  readonly version: boolean;
  /** `--json` given to a command that takes it, or beside `--version` to any command. */
  readonly json: boolean;
};

/**
 * Reads `args` against `spec`. `name` is the command as the reader typed it after the program, and
 * `help` the command that shows its help, which an error points to. Everything after a bare `--`
 * is a positional.
 */
function parse(
  help: string,
  name: string,
  args: readonly string[],
  spec: Spec,
  correct: Correction,
): Parsed {
  const flags: Record<string, string | true> = {};
  const positionals: string[] = [];
  let wantsHelp = false;
  let version = false;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (arg === "-h" || arg === "--help") wantsHelp = true;
    else if (arg === "-v" || arg === "--version") version = true;
    else if (arg.startsWith("--help=") || arg.startsWith("--version=")) {
      const bare = arg.slice(0, arg.indexOf("="));
      throw usageError(`${bare} takes no value.`, correct(arg, bare));
    } else if (arg.startsWith("--")) {
      const option = optionName(arg);
      const at = option === arg ? -1 : option.length;
      const flag = option.slice(2);
      // An own property only: "--constructor" must not find Object.prototype's.
      const type = Object.hasOwn(spec, flag) ? spec[flag] : undefined;
      if (flag === "json" && at === -1 && type === undefined) {
        // Any command prints its version as JSON; only one with its own --json takes it otherwise.
        json = true;
        continue;
      }
      if (type === undefined)
        typo(
          "option",
          `--${flag}`,
          [...Object.keys(spec).map((f) => `--${f}`), "--help", "--version"],
          help,
          correct,
          name || undefined,
          at < 0 ? "" : arg.slice(at),
        );
      if (type === "boolean") {
        if (at !== -1) throw usageError(`--${flag} takes no value.`, help);
        flags[flag] = true;
      } else {
        const value = at === -1 ? args[++i] : arg.slice(at + 1);
        if (value === undefined || value === "" || (at === -1 && value.startsWith("-")))
          throw usageError(`--${flag} needs a value.`, help);
        flags[flag] = value;
      }
    } else if (arg.startsWith("-") && arg !== "-")
      typo("option", arg, ["-h", "-v"], help, correct, name || undefined);
    else positionals.push(arg);
  }
  // --json is no typo here, so no other option is offered for it.
  if (json && !version)
    throw usageError(`Unknown option "--json"${name ? ` for ${name}` : ""}.`, help);
  return { flags, positionals, help: wantsHelp, version, json: json || flags["json"] === true };
}

const versionOf = (parsed: Parsed): Command =>
  parsed.json ? { kind: "version", json: true } : { kind: "version" };

const text = (value: string | true | undefined) => (typeof value === "string" ? value : undefined);

/**
 * A typed file path made absolute against `cwd`, or refused before anything reads it when printing
 * it would mask it: every message about the file can then show the path, resolved or not.
 */
function typedPath(typed: string, cwd: string, what: string, help: string): string {
  const refused = pathRefusal(typed, what);
  if (refused !== undefined) throw usageError(refused, help);
  return resolve(cwd, typed);
}

const configOf = (parsed: Parsed, cwd: string, help: string) =>
  typedPath(text(parsed.flags["config"]) ?? defaultConfig, cwd, "--config", help);

function noPositionals(help: string, name: string, parsed: Parsed): void {
  const extra = parsed.positionals[0];
  if (extra !== undefined)
    throw usageError(
      `${name} takes no argument, so "${displayValue(extra)}" is not understood.`,
      help,
    );
}

function atMostOne(help: string, name: string, parsed: Parsed, what: string): string | undefined {
  const [first, second] = parsed.positionals;
  if (second !== undefined)
    throw usageError(
      `${name} takes one ${what}, so "${displayValue(second)}" is not understood.`,
      help,
    );
  return first;
}

/** `a` is what the reader types before an admin command: `bricole-operator admin`, or `bun run admin`. */
function parseAdmin(a: string, args: readonly string[], cwd: string, correct: Correction): Command {
  const at = verbIndex(args);
  const sub = args[at];
  const rest = args.filter((_, i) => i !== at);
  const help: Command = { kind: "help", command: "admin" };
  if (sub === undefined || sub === "help") {
    const parsed = parse(`${a} --help`, "admin", rest, specs.admin, correct);
    if (sub === "help") noPositionals(`${a} --help`, "admin help", parsed);
    if (sub === "help" || parsed.help) return help;
    if (parsed.version) return versionOf(parsed);
    return { ...help, missing: true };
  }
  if (sub !== "actors" && !(adminCommands as readonly string[]).includes(sub))
    typo("command", sub, adminCommands, `${a} --help`, correct);
  const command = sub as AdminCommand | "actors";
  const name = `admin ${command}`;
  const parsed = parse(`${a} --help`, name, rest, adminSpec(command), correct);
  if (parsed.help) return help;
  if (parsed.version) return versionOf(parsed);
  const config = configOf(parsed, cwd, `${a} --help`);
  const named = text(parsed.flags["config"]);
  const configNamed = named !== undefined;
  // Every recovery command keeps the file the reader chose, so it targets the same host.
  const cfg = named === undefined ? "" : ` --config ${pasted(named)}`;
  if (command === "actors") {
    throw usageError('Unknown command "actors".', `${a} actor list${cfg}`);
  }
  if (command === "actor") {
    const [verb, ...positionals] = parsed.positionals;
    if (verb === undefined) return { ...help, missing: true };
    const operands = { ...parsed, positionals };
    if (verb === "list") {
      noPositionals(`${a} --help`, "admin actor list", operands);
      if (parsed.flags["can-create"])
        throw usageError("--can-create applies only to actor add.", `${a} actor list${cfg}`);
      return { kind: "admin", config, configNamed, admin: { command: "actor list" } };
    }
    const canCreate = parsed.flags["can-create"] === true;
    if (verb !== "add") {
      // A typo is never carried into a write: list is offered as itself, add only through help.
      const near = displayValue(verb) === "(hidden)" ? undefined : nearest(verb, ["list", "add"]);
      throw usageError(
        `Unknown command "${displayValue(verb)}" for admin actor.${near ? ` Did you mean "${near}"?` : ""}`,
        near === "list" ? `${a} actor list${cfg}` : `${a} --help`,
      );
    }
    const label = atMostOne(`${a} --help`, "admin actor add", operands, "label")?.trim();
    if (label === undefined || label === "")
      throw usageError(
        "admin actor add needs a label for the new actor.",
        `${a} actor add "Ada Lovelace"${cfg}`,
      );
    return {
      kind: "admin",
      config,
      configNamed,
      admin: { command: "actor add", label, canCreate },
    };
  }
  const [actor, second] = parsed.positionals;
  if (actor === undefined) throw usageError(`${name} needs an actor ID.`, `${a} actor list${cfg}`);
  if (!actorId.test(actor))
    throw usageError(
      `"${displayValue(actor)}" is not an actor ID, which is act_ followed by 26 letters a to z or digits 2 to 7.`,
      `${a} actor list${cfg}`,
    );
  // The old `role <act_…> <role>` and `revoke <act_…> <con_…>` take their second value as a flag now.
  if (second !== undefined)
    throw command === "role"
      ? usageError(
          `admin role takes the role as --role, not "${displayValue(second)}".`,
          `${a} role ${actor} --role ${pasted(second)}${cfg}`,
        )
      : command === "revoke"
        ? usageError(
            `admin revoke takes the connection as --connection, not "${displayValue(second)}".`,
            `${a} revoke ${actor} --connection ${pasted(second)}${cfg}`,
          )
        : usageError(
            `${name} takes one actor ID, so "${displayValue(second)}" is not understood.`,
            `${a} --help`,
          );
  if (command === "role") {
    const role = text(parsed.flags["role"]);
    if (role === undefined)
      throw usageError(
        "admin role needs --role member, creator or admin.",
        `${a} role ${actor} --role member${cfg}`,
      );
    if (!(hostRoles as readonly string[]).includes(role))
      throw usageError(
        `Unknown role "${displayValue(role)}"; a host role is member, creator or admin.`,
        // A role is a grant, so a typo is answered with the help, never a guessed grant.
        `${a} --help`,
      );
    return {
      kind: "admin",
      config,
      configNamed,
      admin: { command, actor, role: role as HostRole },
    };
  }
  if (command === "revoke") {
    const connection = text(parsed.flags["connection"]);
    if (connection !== undefined && !connectionId.test(connection))
      throw usageError(
        `"${displayValue(connection)}" is not a connection ID, which is con_ followed by 26 letters a to z or digits 2 to 7.`,
        `${a} connections ${actor}${cfg}`,
      );
    return { kind: "admin", config, configNamed, admin: { command, actor, connection } };
  }
  return { kind: "admin", config, configNamed, admin: { command, actor } };
}

/** Whether a command only reads: the ones a typo may be corrected into. */
const reads = (command: Command) =>
  command.kind === "help" ||
  command.kind === "version" ||
  command.kind === "check" ||
  command.kind === "plan" ||
  (command.kind === "admin" &&
    (command.admin.command === "actor list" || command.admin.command === "connections"));

/**
 * Reads the command and its options; file paths are made absolute against `cwd`. `p` is the
 * program as the reader types it, and `a` what they type before an admin command.
 */
export function parseCommand(
  argv: readonly string[],
  cwd: string,
  p: string,
  a = `${p} admin`,
): Command {
  const at = verbIndex(argv);
  const verb = argv[at];
  const args = argv.filter((_, i) => i !== at);
  const correct: Correction = (word, corrected) => {
    // A config path can have the same spelling as the mistyped verb.
    const index =
      word === verb
        ? at
        : argv.findIndex(
            (arg, i) =>
              i !== at &&
              arg === word &&
              (i === 0 || !valueOptions.has(argv[i - 1]!) || arg.startsWith("-")),
          );
    const amended = argv.map((arg, i) => (i === index ? corrected : arg));
    const command = amended[at] as CommandName | undefined;
    const rest = amended.filter((_, i) => i !== at);
    const spec = command === "admin" ? adminSpec(rest[verbIndex(rest)]) : command && specs[command];
    const help =
      command === "admin" ? `${a} --help` : [p, command, "--help"].filter(Boolean).join(" ");
    // A second bad option would make the suggested command fail too, and a typo is never corrected
    // into a command that writes: either way the command's help is offered instead.
    try {
      parse(help, command ?? "", rest, spec ?? {}, () => help);
      if (!reads(parseCommand(amended, cwd, p, a))) return help;
    } catch (error) {
      if (error instanceof CliError) return help;
      throw error;
    }
    const words = amended.map(pastedArgument);
    if (verb === "admin" && a !== `${p} admin`) {
      words.splice(at, 1);
      return [a, ...words].join(" ");
    }
    return [p, ...words].join(" ");
  };
  if (verb === undefined) {
    const parsed = parse(`${p} --help`, "", args, {}, correct);
    return parsed.version && !parsed.help ? versionOf(parsed) : { kind: "help" };
  }
  if (!(commandNames as readonly string[]).includes(verb))
    typo("command", verb, commandNames, `${p} --help`, correct);
  const command = verb as CommandName;
  if (command === "admin") return parseAdmin(a, args, cwd, correct);
  if (command === "wrangler") {
    const split = args.indexOf("--");
    const own = split === -1 ? args : args.slice(0, split);
    const passed = split === -1 ? [] : args.slice(split + 1);
    const parsed = parse(`${p} wrangler --help`, command, own, specs.wrangler, correct);
    if (parsed.help) return { kind: "help", command };
    if (parsed.version) return versionOf(parsed);
    const named = text(parsed.flags["config"]);
    const cfg = named === undefined ? "" : ` --config ${pasted(named)}`;
    if (parsed.positionals.length > 0)
      throw usageError(
        `wrangler passes on only what follows "--", and "${displayValue(parsed.positionals[0]!)}" comes before it.`,
        `${p} wrangler${cfg} -- ${[...parsed.positionals, ...passed].map((word) => pasted(word)).join(" ")}`,
      );
    if (passed.length === 0)
      throw usageError(
        `wrangler needs Wrangler's arguments after "--".`,
        `${p} wrangler${cfg} -- whoami`,
      );
    return {
      kind: "wrangler",
      config: configOf(parsed, cwd, `${p} wrangler --help`),
      args: passed,
    };
  }

  if (command === "deploy" && args.includes("--dry-run"))
    throw usageError(
      'Unknown option "--dry-run" for deploy.',
      [p, "plan", ...args.filter((arg) => arg !== "--dry-run").map(pastedArgument)].join(" "),
    );
  const parsed = parse(`${p} ${command} --help`, command, args, specs[command], correct);
  if (parsed.help) return { kind: "help", command };
  if (parsed.version) return versionOf(parsed);
  switch (command) {
    case "help": {
      const topic = atMostOne(`${p} ${command} --help`, command, parsed, "command");
      if (topic === undefined) return { kind: "help" };
      if (!(commandNames as readonly string[]).includes(topic))
        typo("command", topic, commandNames, `${p} --help`, correct);
      return { kind: "help", command: topic as CommandName };
    }
    case "init": {
      const file = atMostOne(`${p} ${command} --help`, command, parsed, "file");
      const signIn = text(parsed.flags["sign-in"]);
      if (signIn !== undefined && !(signIns as readonly string[]).includes(signIn))
        throw usageError(
          `Unknown sign-in "${displayValue(signIn)}"; choose email, oidc or access.`,
          // init writes a file, so a typo is answered with its help, never a guessed command.
          `${p} init --help`,
        );
      return {
        kind: "init",
        file: typedPath(file ?? defaultConfig, cwd, "init's file", `${p} init --help`),
        signIn: signIn as SignIn | undefined,
      };
    }
    case "check": {
      noPositionals(`${p} ${command} --help`, command, parsed);
      const diff = text(parsed.flags["diff"]);
      return {
        kind: "check",
        config: configOf(parsed, cwd, `${p} check --help`),
        diff: diff === undefined ? undefined : typedPath(diff, cwd, "--diff", `${p} check --help`),
      };
    }
    case "plan":
    case "deploy":
      noPositionals(`${p} ${command} --help`, command, parsed);
      if (parsed.flags["promote"] && (parsed.flags["new"] || parsed.flags["accept-change"]))
        throw usageError(
          "--promote cannot be combined with --new or --accept-change.",
          `${p} ${command} --help`,
        );
      if (parsed.flags["save"] && !parsed.flags["new"])
        throw usageError(
          "--save requires --new. On an upgrade, add any new D1 ID by hand.",
          `${p} deploy --help`,
        );
      return {
        kind: command,
        save: parsed.flags["save"] === true,
        config: configOf(parsed, cwd, `${p} ${command} --help`),
        new: parsed.flags["new"] === true,
        ...(parsed.flags["promote"] ? { promote: true as const } : {}),
        acceptChange: parsed.flags["accept-change"] === true,
        json: parsed.flags["json"] === true,
        verbose: parsed.flags["verbose"] === true,
      };
    case "login":
      noPositionals(`${p} ${command} --help`, command, parsed);
      return { kind: "login" };
  }
}
