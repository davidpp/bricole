// `bricole call <operation>`: the host's operations by each accepted spelling, their arguments from
// flags and --input, the listing and each operation's help, and the request and its answer. Names,
// groups and the listing read only a definition's name, tool, route and description; an operation's
// tool schema is built only when that operation runs or shows its help, so the short help,
// --version, publish and rollback build none.
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname } from "node:path";
import {
  ArtifactId,
  decodeBase64,
  mcpTool,
  operations,
  splitArguments,
  summaryLine,
  type McpTool,
  type Operation,
  type OperationInput,
  type Revision,
} from "@bricole/protocol";
import manifest from "../package.json" with { type: "json" };
import { isDotSegment, mayHaveRun, send, type Caller, type RequestParts } from "./client";
import { credentialFix, credentialFromEnvironment, hostFromEnvironment } from "./environment";
import { CliError, pasted, program, shown, usageError } from "./errors";
import { credentialPrefix, signInToken } from "./typed";
import { target } from "./link";

/** `call`'s own flags. No operation argument may take one of these names. */
export const callFlags = ["input", "output", "json", "help", "version"] as const;

const inputOf = (definition: Operation): OperationInput => definition.input;

/** The name `call` prints for an operation: its MCP tool, or its own name for `describe`. */
export const toolName = (definition: Operation) => definition.tool ?? definition.name;

const snake = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replaceAll("-", "_")
    .toLowerCase();

/** An argument's kebab-case flag, as `request-key` for `requestKey`. */
export const kebab = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

/** The operation a typed name means: its tool name, its operation name, or the tool's kebab form. */
export function resolve(typed: string): Operation | undefined {
  return operations.find(
    (definition) =>
      definition.name === typed ||
      definition.tool === typed ||
      definition.tool?.replaceAll("_", "-") === typed,
  );
}

/** Every operation's name as `call` prints it, for a typo's nearest match. */
export const toolNames = operations.map(toolName);

/** A typed operation name in the tool's spelling, so `listComents` is compared as `list_coments`. */
export const asToolSpelling = snake;

/**
 * The tool's argument names in the order `mcpArgumentNames` gives them, read from the schemas'
 * keys without generating any JSON Schema.
 */
export function argumentNames(definition: Operation): string[] {
  const { path, query, body, bodyArgument, precondition }: OperationInput = definition.input;
  const names = [path, query, body === "bytes" || bodyArgument ? undefined : body].flatMap(
    (object) => (object === undefined ? [] : Object.keys(object.shape)),
  );
  if (body === "bytes") names.push("bytes");
  else if (body !== undefined && bodyArgument !== undefined) names.push(bodyArgument);
  if (precondition === "revision") names.push("expectedRevision");
  return names;
}

/** True when the folder's link may supply `artifact`: the operation acts on one artifact. */
export const actsOnArtifact = (definition: Operation) =>
  definition.http.path.startsWith("/api/artifacts/{artifact}");

type Group = "host" | "artifact" | "admin";

/** The group a listing puts an operation in, read from its route. */
export function groupOf(definition: Operation): Group {
  if (definition.http.path.startsWith("/api/host/")) return "admin";
  return actsOnArtifact(definition) ? "artifact" : "host";
}

const groups: readonly { readonly group: Group; readonly heading: string }[] = [
  { group: "host", heading: "On the host:" },
  { group: "artifact", heading: "On one artifact, --artifact or the folder's link:" },
  { group: "admin", heading: "Host administration:" },
];

/** Where a reader new to a host starts: what they have, then what they may do on one artifact. */
export const startExamples = [
  "call list_artifacts --relation owned",
  "call discover --artifact art_…",
] as const;

/** `bricole call --help`: every operation in one line each, in its group. */
export function listing(): string {
  const width = Math.max(...toolNames.map((name) => name.length)) + 2;
  return [
    `Usage: ${program} call <operation> [--<argument> <value>]... [--input <file>]`,
    "",
    "Run one host operation, named and argued as its MCP tool. Each argument is a flag, text where",
    "its schema allows a string and JSON otherwise; --input <file>, or - for stdin, takes the whole",
    "arguments object. The answer is its JSON on one line.",
    ...groups.flatMap(({ group, heading }) => [
      "",
      heading,
      ...operations
        .filter((definition) => groupOf(definition) === group)
        .map((definition) => `  ${toolName(definition).padEnd(width)}${summaryLine(definition)}`),
    ]),
    "",
    "Examples:",
    ...startExamples.map((example) => `  ${program} ${example}`),
    "",
    `Run ${program} call <operation> --help for its arguments and an example.`,
  ].join("\n");
}

/** The listing under --json. */
export const listingDocument = () => ({
  operations: operations.map((definition) => ({
    operation: definition.name,
    tool: definition.tool,
    summary: summaryLine(definition),
  })),
});

const built = new Map<string, McpTool>();

/** The operation's tool definition, the one `tools/list` serves, built once when first asked. */
export function toolOf(definition: Operation): McpTool {
  const known = built.get(definition.name);
  if (known !== undefined) return known;
  const tool = mcpTool({ ...definition, tool: toolName(definition) });
  built.set(definition.name, tool);
  return tool;
}

type Schema = { readonly [key: string]: unknown };

const isSchema = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The alternatives a schema allows: itself, or each branch of an anyOf or oneOf. */
const branches = (schema: Schema): Schema[] => {
  const any = schema["anyOf"] ?? schema["oneOf"];
  return Array.isArray(any) ? any.filter(isSchema).flatMap(branches) : [schema];
};

const typesOf = (schema: Schema): string[] =>
  branches(schema).flatMap((branch) => {
    const type = branch["type"];
    if (Array.isArray(type)) return type.filter((item) => typeof item === "string");
    if (typeof type === "string") return [type];
    if (typeof branch["const"] === "string") return ["string"];
    return [];
  });

/** The argument's schema in the operation's tool. */
export const argumentSchema = (definition: Operation, name: string): Schema => {
  const property = toolOf(definition).inputSchema.properties[name];
  return isSchema(property) ? property : {};
};

/** True when the argument's value is typed as text: its schema allows a string. */
export const allowsString = (schema: Schema) => typesOf(schema).includes("string");
export const allowsNull = (schema: Schema) => typesOf(schema).includes("null");

/** True for an array of strings, whose flag is repeated once per item. */
export function isStringList(schema: Schema): boolean {
  if (!typesOf(schema).includes("array")) return false;
  const items = schema["items"];
  return isSchema(items) && allowsString(items);
}

/** The arguments the schema marks write-only: secrets, taken only from --input. */
export const writeOnly = (definition: Operation): Set<string> =>
  new Set(
    argumentNames(definition).filter((name) => {
      const schema = argumentSchema(definition, name);
      return schema["writeOnly"] === true || branches(schema).some((b) => b["writeOnly"] === true);
    }),
  );

/** How help names an argument's type. */
function typeText(schema: Schema): string {
  const alternatives = branches(schema).map((branch) => {
    if (Array.isArray(branch["enum"])) return branch["enum"].map(String).join("|");
    if (branch["const"] !== undefined) return String(branch["const"]);
    const type = typeof branch["type"] === "string" ? branch["type"] : "json";
    if (type === "array") {
      const items = isSchema(branch["items"]) ? branch["items"] : {};
      return allowsString(items) ? "string, repeatable" : "json array";
    }
    if (type === "string" && typeof branch["format"] === "string") return branch["format"];
    return type === "object" ? "json" : type;
  });
  return [...new Set(alternatives)].join(" or ");
}

/** True for an argument `call` fills when it is left out. */
const filledByCall = (definition: Operation, name: string) =>
  (name === "requestKey" && keyed(definition)) ||
  (name === "artifact" && actsOnArtifact(definition));

/** What help adds after an argument's type, from what `call` does with it. */
function noteFor(definition: Operation, name: string, secret: boolean): string {
  if (secret) return "write-only: send it in --input, never as a flag";
  if (name === "artifact" && actsOnArtifact(definition)) return "the folder's link when left out";
  if (name === "requestKey" && keyed(definition)) return "a fresh key when left out";
  if (name === "expectedRevision") return "sent as If-Match";
  if (name === "bytes") return "as a flag, a file whose bytes are sent; base64 in --input";
  const schema = argumentSchema(definition, name);
  if (allowsNull(schema) && allowsString(schema)) return "null only in --input";
  return "";
}

/**
 * The fields an argument that is the whole body carries, as define_property's definition does,
 * read from its schema: those it needs, and the others.
 */
function documentFields(definition: Operation, name: string) {
  if (name !== inputOf(definition).bodyArgument) return { needed: [], optional: [] };
  const schema = argumentSchema(definition, name);
  const all = isSchema(schema["properties"]) ? Object.keys(schema["properties"]) : [];
  const required = Array.isArray(schema["required"]) ? schema["required"] : [];
  return {
    needed: all.filter((field) => required.includes(field)),
    optional: all.filter((field) => !required.includes(field)),
  };
}

/** How help names what a whole-body argument's object carries, or "" for an open one. */
function documentText({ needed, optional }: ReturnType<typeof documentFields>): string {
  if (needed.length === 0 && optional.length === 0) return "";
  const parts = [
    ...(needed.length === 0 ? [] : [`with ${needed.join(", ")}`]),
    ...(optional.length === 0 ? [] : [`optional: ${optional.join(", ")}`]),
  ];
  return `an object ${parts.join("; ")}`;
}

/**
 * A value to show for an argument in an example: an ID's prefix and an ellipsis, an enum's first
 * value, a number's least, and a quoted ellipsis for free text or JSON. The reader fills it in.
 */
function exampleValue(schema: Schema): string {
  const branch = branches(schema)[0] ?? {};
  if (Array.isArray(branch["enum"])) return String(branch["enum"][0]);
  const pattern = typeof branch["pattern"] === "string" ? branch["pattern"] : "";
  const id = /^\^([a-z0-9]+[_:])/.exec(pattern)?.[1];
  if (id !== undefined) return `${id}…`;
  if (branch["type"] === "integer" || branch["type"] === "number") {
    const { minimum, exclusiveMinimum } = branch;
    if (typeof minimum === "number") return String(minimum);
    return typeof exclusiveMinimum === "number" ? String(exclusiveMinimum + 1) : "1";
  }
  if (branch["type"] === "boolean") return "true";
  if (branch["type"] === "array") {
    const items = isSchema(branch["items"]) ? branch["items"] : {};
    return allowsString(items) ? exampleValue(items) : "'[…]'";
  }
  if (branch["type"] === "string") return '"…"';
  return "'{…}'";
}

/**
 * Arguments an example needs that no schema marks required: a comment needs a target or a reply,
 * and a property change that adds nothing changes nothing.
 */
const exampleExtras: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  comment: { target: "'{}'" },
  set_property: { add: '"…"' },
};

/**
 * The operation run with every argument it needs, and --artifact when it acts on one, so the line
 * works outside a linked folder. A secret is never a flag or a word in the shell's history, so it
 * arrives in a file the reader writes, through --input.
 */
export function exampleLine(definition: Operation): string {
  const required = new Set(toolOf(definition).inputSchema.required);
  const secrets = writeOnly(definition);
  const extras = exampleExtras[toolName(definition)] ?? {};
  const needed = argumentNames(definition).filter(
    (argument) =>
      (required.has(argument) && !(argument === "requestKey" && keyed(definition))) ||
      (argument === "artifact" && actsOnArtifact(definition)) ||
      Object.hasOwn(extras, argument),
  );
  const hidden = needed.filter((argument) => secrets.has(argument));
  const flags = needed
    .filter((argument) => !secrets.has(argument))
    .map((argument) => {
      const value =
        extras[argument] ??
        (argument === "bytes" ? "./file" : exampleValue(argumentSchema(definition, argument)));
      return ` --${argument} ${value}`;
    });
  const bytesOut = definition.responses.some((success) => success.body.kind === "bytes");
  // Outside the project, so a publish of the folder never carries it.
  const input = hidden.length === 0 ? "" : ` --input ~/${hidden.join("-")}.json`;
  return `${program} call ${toolName(definition)}${flags.join("")}${input}${bytesOut ? " --output ./file" : ""}`;
}

/**
 * `bricole call <operation> --help`: an example, each argument, then the description and the
 * error codes, so what to type comes before the prose.
 */
export function operationHelp(definition: Operation): string {
  const name = toolName(definition);
  const tool = toolOf(definition);
  const required = new Set(tool.inputSchema.required);
  const secrets = writeOnly(definition);
  const rows = argumentNames(definition).map((argument) => {
    const head = `--${argument} <${typeText(argumentSchema(definition, argument))}>`;
    const document = documentFields(definition, argument);
    const note = [
      required.has(argument) && !filledByCall(definition, argument) ? "required" : "",
      documentText(document),
      noteFor(definition, argument, secrets.has(argument)),
    ]
      .filter((part) => part !== "")
      .join("; ");
    return `  ${head}${note === "" ? "" : `${head.length < 30 ? " ".repeat(30 - head.length) : "  "}${note}`}`;
  });
  const bytesOut = definition.responses.some((success) => success.body.kind === "bytes");
  return [
    `Usage: ${program} call ${name}${rows.length === 0 ? "" : " [--<argument> <value>]..."}${bytesOut ? " --output <file>" : ""}`,
    "",
    "Example:",
    `  ${exampleLine(definition)}`,
    ...(rows.length === 0 ? [] : ["", "Arguments:", ...rows]),
    "",
    definition.description,
    "",
    `Errors: ${definition.errors.join(", ")}`,
    "",
    "Options:",
    ...(rows.length === 0
      ? []
      : ["  --input <file>                The arguments as one JSON object; - reads stdin"]),
    ...(bytesOut
      ? ["  --output <file>               Write the bytes here; print {output, type, size}"]
      : []),
    "  --json                        Print a failure as one JSON document too",
    "  -h, --help                    Show help",
  ].join("\n");
}

/** What the router read for one `call`: the operation, each argument's flag values and call's own. */
export type CallCommand = {
  readonly operation: Operation;
  /** Each argument's values in the order typed, by its name in the schema. */
  readonly flags: ReadonlyMap<string, readonly string[]>;
  readonly input: string | undefined;
  readonly output: string | undefined;
};

/**
 * The first argument the operation requires that the command leaves out and `call` would not fill:
 * a request key is always filled, and the artifact is when the folder is linked to one.
 */
export function missingArgument(command: CallCommand, linked: boolean): string | undefined {
  const { operation: definition, flags } = command;
  return toolOf(definition).inputSchema.required.find(
    (name) =>
      !flags.has(name) &&
      !(name === "requestKey" && keyed(definition)) &&
      !(name === "artifact" && actsOnArtifact(definition) && linked),
  );
}

/** The operation's help, the Try line for any argument it was given wrong. */
export const helpLine = (definition: Operation) => `${program} call ${toolName(definition)} --help`;

/**
 * The command that moves the reader on after the host refused an operation, by the refusal's code,
 * or null when no command helps every operation that answers it: the host's sentence already says
 * what is wrong. A missing or malformed argument is the operation's help; a refused token is the
 * token's export; a role too low on one artifact is discover there, which lists what the token may
 * do, except after discover itself; a stale revision is read_artifact there, which shows the head.
 * The artifact is repeated only when it is an artifact ID. Any other code, such as not-found, has no
 * Try line.
 */
export function refusalFix(
  definition: Operation,
  code: string,
  artifact: string | undefined,
): string | null {
  const parsed = ArtifactId.safeParse(artifact);
  const id = parsed.success ? parsed.data : undefined;
  switch (code) {
    case "invalid-request":
    case "precondition-required":
      return helpLine(definition);
    case "unauthenticated":
      return credentialFix();
    case "forbidden":
      return actsOnArtifact(definition) && definition.name !== "discover" && id !== undefined
        ? `${program} call discover --artifact ${id}`
        : null;
    case "stale-revision":
      return actsOnArtifact(definition) && id !== undefined
        ? `${program} call read_artifact --artifact ${id}`
        : null;
    default:
      return null;
  }
}

/** An argument this CLI's definitions do not have, as a host newer than the CLI may take. */
export const unknownArgument = (definition: Operation, typed: string) =>
  `Unknown argument "${shown(typed)}" for ${toolName(definition)} in bricole ${manifest.version}.`;

/**
 * One argument's flag values as the tool takes them: each item of an array of strings, text where
 * the schema allows a string, and JSON otherwise. A flag never says null where text is allowed:
 * `--title null` is the word, and JSON null goes in --input.
 */
function fromFlag(definition: Operation, name: string, values: readonly string[]) {
  const schema = argumentSchema(definition, name);
  if (isStringList(schema)) return [...values];
  if (values.length > 1) throw usageError(`--${name} is given twice.`, helpLine(definition));
  const raw = values[0] ?? "";
  if (allowsString(schema)) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw usageError(
      `--${name} takes JSON, and "${shown(raw)}" is not JSON.`,
      helpLine(definition),
    );
  }
}

/** The flags as one arguments object, `bytes` left out: as a flag it names a file, read later. */
export function argumentsFromFlags(
  definition: Operation,
  flags: ReadonlyMap<string, readonly string[]>,
): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [name, values] of flags)
    if (!(name === "bytes" && inputOf(definition).body === "bytes"))
      args[name] = fromFlag(definition, name, values);
  return args;
}

const isFolder = (path: string) =>
  stat(path).then(
    (found) => found.isDirectory(),
    () => false,
  );

/** A file the reader named that is not there: not understood, so nothing was sent. */
const missingFile = (path: string) =>
  new CliError(`There is no file ${shown(path)}.`, {
    code: "missing-file",
    try: `ls ${pasted(dirname(path))}`,
    exit: 2,
  });

/** The --input document: the whole arguments object, from a file or a pipe. */
async function readInput(definition: Operation, path: string): Promise<Record<string, unknown>> {
  let text: string;
  if (path === "-") {
    if (process.stdin.isTTY)
      throw usageError(
        "--input - reads the arguments from a pipe or a redirected file, not a terminal.",
        helpLine(definition),
      );
    text = await Bun.stdin.text();
  } else {
    // ~/ names the home folder when no shell expanded it, as for an agent that runs bricole directly.
    // Only the ~ is replaced: the rest resolves as the shell would, through any symbolic link.
    const resolved = path.startsWith("~/") ? `${homedir()}${path.slice(1)}` : path;
    const file = Bun.file(resolved);
    if (!(await file.exists())) throw missingFile(resolved);
    text = await file.text();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  // Never quoted back: the document may hold a secret, which is why it is not a flag.
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw usageError(
      "--input reads one JSON object, the tool's arguments as an MCP client sends them.",
      helpLine(definition),
    );
  const known = new Set(argumentNames(definition));
  const stray = Object.keys(parsed).find((key) => !known.has(key));
  if (stray !== undefined)
    throw usageError(
      `--input names "${shown(stray)}", which is not an argument of ${toolName(definition)} in bricole ${manifest.version}.`,
      helpLine(definition),
    );
  return parsed as Record<string, unknown>;
}

/** The bytes upload_blob sends: --bytes names a file, and --input carries base64 as over MCP. */
async function bytesFor(
  definition: Operation,
  flags: readonly string[],
  given: unknown,
): Promise<Uint8Array | undefined> {
  const flag = flags[0];
  if (flag !== undefined) {
    if (flags.length > 1) throw usageError("--bytes is given twice.", helpLine(definition));
    const file = Bun.file(flag);
    if (!(await file.exists())) throw missingFile(flag);
    return new Uint8Array(await file.arrayBuffer());
  }
  if (given === undefined) return undefined;
  const decoded = typeof given === "string" ? decodeBase64(given) : undefined;
  if (decoded === undefined)
    throw usageError("bytes in --input is base64, as over MCP.", helpLine(definition));
  return decoded;
}

/**
 * True for an operation whose own body takes the platform's request key, which the host keeps so a
 * repeat takes effect at most once. A requestKey inside an app's open arguments, as call_tool
 * forwards them, is the app's field, and the host dedupes nothing by it.
 */
export function keyed(definition: Operation): boolean {
  const { body, bodyArgument } = inputOf(definition);
  return (
    bodyArgument === undefined &&
    typeof body === "object" &&
    Object.hasOwn(body.shape, "requestKey")
  );
}

/** The request key a body carries, when its operation takes one. */
const keyOf = (definition: Operation, body: unknown) => {
  const key = keyed(definition)
    ? (body as { requestKey?: unknown } | undefined)?.requestKey
    : undefined;
  return typeof key === "string" ? key : undefined;
};

/** True for a request a replay cannot make wrong: a read, or a body that carries a request key. */
export const retries = (definition: Operation, body: unknown) =>
  definition.http.method === "GET" || keyOf(definition, body) !== undefined;

/** The names the operation's address takes, in the order its route puts them. */
const pathNames = (definition: Operation) =>
  [...definition.http.path.matchAll(/\{(\w+)\}/g)].map(([, name = ""]) => name);

/** A credential's prefix at the start of a value, in any case. */
const startsWithCredential = new RegExp(`^${credentialPrefix.source}`, "i");

/** A sign-in token at the start of a value. */
const startsWithSignIn = new RegExp(`^${signInToken.source}`, "i");

/**
 * Why a path value its schema takes is still never sent, or undefined to send it: only a value that
 * is unmistakably a credential or a URL, which request logs would keep in the address. A long name
 * or one holding pat_ inside a word is sent, since no other way reaches that table or tool.
 */
function secretShaped(text: string): string | undefined {
  if (startsWithCredential.test(text)) return "starts with the prefix of a Bricole token";
  if (startsWithSignIn.test(text)) return "is a Bricole sign-in token";
  if (text.includes("://")) return "reads as a URL";
  return undefined;
}

/**
 * Refuses a value for a path argument that is not one segment of the address, that its schema
 * refuses, or that is shaped like a credential or a URL: no value the host would refuse, and none
 * that is plainly a secret, travels in a URL, where request logs may keep it. The sentence quotes
 * the value only through `shown`, and the schema's own words say what it takes.
 */
export function checkPathArguments(
  definition: Operation,
  args: Readonly<Record<string, unknown>>,
): void {
  const { path }: OperationInput = definition.input;
  const help = helpLine(definition);
  for (const name of pathNames(definition)) {
    const value = args[name];
    if (value === undefined) continue;
    if (!(typeof value === "string" || (typeof value === "number" && Number.isFinite(value))))
      throw usageError(`--${name} goes in the address, so it is text or a number.`, help);
    const text = String(value);
    if (text === "" || isDotSegment(text))
      throw usageError(
        `"${shown(text)}" cannot be --${name}: it would change the address, not name a ${name}.`,
        help,
      );
    const parsed = path?.shape[name]?.safeParse(value);
    if (parsed?.success === false)
      throw usageError(
        `"${shown(text)}" cannot be --${name}: ${(parsed.error.issues[0]?.message ?? "its schema refuses it").replace(/\.$/, "")}.`,
        help,
      );
    const secret = secretShaped(text);
    if (secret !== undefined)
      throw usageError(
        `"${shown(text)}" cannot be --${name}: it ${secret}, and an address may be kept in request logs.`,
        help,
      );
  }
}

/**
 * The request's parts from the arguments: each path value present and checked by
 * `checkPathArguments`, and the expected revision as a whole number.
 */
export function partsFrom(
  definition: Operation,
  args: Readonly<Record<string, unknown>>,
  bytes: Uint8Array | undefined,
): RequestParts {
  const split = splitArguments(definition, args);
  const help = helpLine(definition);
  for (const name of pathNames(definition))
    if (split.path[name] === undefined)
      throw usageError(`${toolName(definition)} needs --${name}.`, help);
  checkPathArguments(definition, split.path);
  const expected = split.expected;
  if (expected !== undefined && !(Number.isInteger(expected) && (expected as number) >= 1))
    throw usageError("--expectedRevision is a revision: a whole number from 1.", help);
  return {
    path: split.path,
    query: split.query,
    body: split.body,
    bytes,
    expected: expected as Revision | undefined,
  };
}

/**
 * A request with a key that may have reached the host and got no answer. The key is named in the
 * sentence and in `requestKey`, so it survives when no Try line can be printed: the Try line
 * repeats the command with it, unless the arguments came on stdin, which a second run would wait
 * on.
 */
export function lostAnswer(
  error: CliError,
  key: string,
  how: { readonly again: string; readonly filled: boolean; readonly stdin: boolean },
): CliError {
  return new CliError(
    `${error.message} The request may have arrived: send it again with --requestKey ${shown(key)}, and it takes effect at most once.`,
    {
      ...error.failure,
      fields: { ...error.failure.fields, requestKey: key },
      try: how.stdin ? null : `${how.again}${how.filled ? ` --requestKey ${pasted(key)}` : ""}`,
    },
    error.quotes,
  );
}

/**
 * Runs one operation and returns what stdout gets: the answer's JSON on one line, `{}` for an
 * empty answer, and for bytes the file written. Every input is checked before the credential is
 * read, and `describe`, which needs none, never reads it.
 */
export async function runCall(
  command: CallCommand,
  invocation: Pick<Caller, "log" | "again"> & { readonly asCliError: (error: unknown) => CliError },
): Promise<string> {
  const { operation: definition } = command;
  const fromFlags = argumentsFromFlags(definition, command.flags);
  const bytesOut = definition.responses.some((success) => success.body.kind === "bytes");
  if (bytesOut) {
    if (command.output === undefined)
      throw usageError(
        `${toolName(definition)} answers a file's bytes: name the file to write with --output.`,
        null,
      );
    const { output } = command;
    // Checked before the request, so the bytes are never fetched for nowhere to go.
    if (output.endsWith("/") || (await isFolder(output)))
      throw usageError(
        `--output names the folder ${shown(output)}: name the file to write in it.`,
        helpLine(definition),
      );
    const folder = dirname(output);
    if (!(await isFolder(folder)))
      throw new CliError(`There is no folder ${shown(folder)} to write --output in.`, {
        code: "missing-file",
        try: `ls ${pasted(dirname(folder))}`,
        exit: 2,
      });
  }
  const document = command.input === undefined ? {} : await readInput(definition, command.input);
  const args: Record<string, unknown> = { ...document, ...fromFlags };
  // A path value from --input is judged as a flag's is, before the environment is read.
  checkPathArguments(definition, args);
  const bytes =
    inputOf(definition).body === "bytes"
      ? await bytesFor(definition, command.flags.get("bytes") ?? [], document["bytes"])
      : undefined;

  const base = hostFromEnvironment();
  const credential =
    definition.gate.kind === "public"
      ? undefined
      : await credentialFromEnvironment(base, invocation.again);
  if (actsOnArtifact(definition) && args["artifact"] === undefined)
    args["artifact"] = await target(undefined, base);
  let filled: string | undefined;
  if (keyed(definition) && args["requestKey"] === undefined)
    args["requestKey"] = filled = crypto.randomUUID();
  const parts = partsFrom(definition, args, bytes);

  let answer;
  try {
    answer = await send(
      { base, credential, log: invocation.log, again: invocation.again },
      definition,
      parts,
      { retry: retries(definition, parts.body) },
    );
  } catch (error) {
    const key = keyOf(definition, parts.body);
    if (key !== undefined && mayHaveRun(error))
      throw lostAnswer(invocation.asCliError(error), key, {
        again: invocation.again,
        filled: filled !== undefined,
        stdin: command.input === "-",
      });
    throw error;
  }
  if (answer.kind === "empty") return "{}";
  if (answer.kind === "json") return JSON.stringify(answer.body);
  const output = command.output ?? "";
  await Bun.write(output, answer.bytes);
  return JSON.stringify({ output, type: answer.type, size: answer.bytes.length });
}
