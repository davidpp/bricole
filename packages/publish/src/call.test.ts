import { expect, test } from "bun:test";
import {
  encodeBase64,
  mcpArgumentNames,
  operation,
  operations,
  summaryLine,
  type Operation,
  type OperationInput,
} from "@bricole/protocol";
import { commands, parseCommandLine } from "./args";
import {
  allowsString,
  argumentsFromFlags,
  argumentSchema,
  callFlags,
  exampleLine,
  groupOf,
  kebab,
  keyed,
  listing,
  listingDocument,
  lostAnswer,
  operationHelp,
  refusalFix,
  partsFrom,
  helpLine,
  resolve,
  retries,
  toolName,
  toolOf,
  writeOnly,
} from "./call";
import { pathSegment, wireRequest } from "./client";
import { tokenFix } from "./environment";
import { callFailure, CliError, maskedFailure, redacted, shown } from "./errors";
import manifest from "../package.json" with { type: "json" };

/** The usage error an argument vector raises: its sentence and its Try line. */
function refusal(...argv: string[]) {
  try {
    parseCommandLine(argv);
  } catch (error) {
    if (error instanceof CliError && error.failure.exit === 2)
      return { message: error.message, try: error.failure.try };
    throw error;
  }
  throw new Error(`${argv.join(" ")} parsed.`);
}

const artifact = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa";

/** Fictional values of the shapes an address takes, IDs of each kind, a digest and plain words. */
const pathCandidates = [
  artifact,
  ...["act", "cmt", "tok", "con"].map((prefix) => `${prefix}_${"a".repeat(26)}`),
  `sha256:${"0".repeat(64)}`,
  "fictional",
  "sam@example.com",
  2,
];

/** Values no address should carry: shaped like a token, too long for any segment, or not a whole. */
const refusedCandidates = [`pat_${"F".repeat(43)}`, "x".repeat(300), 0.5];

/** The schema an operation's path gives one of its arguments, or undefined off the path. */
const pathSchema = (definition: Operation, name: string) =>
  (definition.input as OperationInput).path?.shape[name];

/**
 * Fictional names of a given size in the shapes an address segment takes: plain, kebab-case, with
 * pat_ inside a word, and an email address.
 */
const nameForms = [
  (size: number) => "a".repeat(size),
  (size: number) => `a${"-a".repeat(size)}`,
  (size: number) => `compat_${"a".repeat(size)}`,
  (size: number) => `${"a".repeat(size)}@example.com`,
];

/** The longest value of each name form a path schema takes, longest first. */
function longestNames(schema: NonNullable<ReturnType<typeof pathSchema>>): string[] {
  const found: string[] = [];
  for (const form of nameForms)
    for (let size = 300; size >= 0; size--)
      if (schema.safeParse(form(size)).success) {
        found.push(form(size));
        break;
      }
  return found.toSorted((a, b) => b.length - a.length);
}

/**
 * A value each argument's schema takes, so every operation can be built into a request: for a path
 * argument, the longest name its schema allows where one of the name forms fits.
 */
/** True when a call needs the argument from the reader: the tool requires it and call fills nothing. */
const requiredHere = (definition: Operation, argument: string) =>
  (toolOf(definition).inputSchema.required ?? []).includes(argument) &&
  !(argument === "requestKey" && keyed(definition));

/**
 * An example line's words after the program, with each placeholder filled in: an ID or digest with
 * a value of its shape, free text or JSON with the argument's sample. A literal stays as written.
 */
const fictional = (definition: Operation, line: string) => {
  // What a reader would type where a placeholder stands for a value with rules a sample breaks.
  const typed: Record<string, unknown> = {
    key: "phase",
    definition: { key: "phase", name: "Phase", cardinality: "one" },
    manifest: { files: [] },
    entry: "sam@example.com",
  };
  const [, tool = ""] = /call (\S+)/.exec(line) ?? [];
  const flags = [...line.matchAll(/--(\w+) (\S+)/g)].flatMap(
    ([, argument = "", placeholder = ""]) => {
      const literal = placeholder.replace(/^(['"])(.*)\1$/, "$2");
      if (!placeholder.includes("…")) return [`--${argument}`, literal];
      const id = /^([a-z0-9]+)([_:])…$/.exec(placeholder);
      if (id !== null)
        return [`--${argument}`, `${id[1]}${id[2]}${"a".repeat(id[2] === ":" ? 64 : 26)}`];
      const value = typed[argument] ?? sample(definition, argument);
      const text = typeof value === "string" && allowsString(argumentSchema(definition, argument));
      return [`--${argument}`, text ? value : JSON.stringify(value)];
    },
  );
  return ["call", tool, ...flags];
};

function sample(definition: Operation, name: string): unknown {
  const path = pathSchema(definition, name);
  if (path !== undefined)
    return (
      longestNames(path)[0] ?? pathCandidates.find((candidate) => path.safeParse(candidate).success)
    );
  if (name === "artifact") return artifact;
  if (name === "bytes") return encodeBase64(new Uint8Array([1, 2, 3]));
  if (name === "expectedRevision") return 3;
  const schema = argumentSchema(definition, name);
  const type = Array.isArray(schema["anyOf"])
    ? (schema["anyOf"][0] as { type?: unknown }).type
    : schema["type"];
  if (type === "integer" || type === "number") return 2;
  if (type === "boolean") return true;
  if (type === "array") return [`${name}-a`, `${name}-b`];
  if (type === "object") return { fictional: name };
  return `${name} #1`;
}

for (const definition of operations) {
  const name = toolName(definition);
  test(`${name} resolves by each spelling, and its help names every argument`, () => {
    const spellings: string[] = [definition.name];
    if (definition.tool !== null) spellings.push(definition.tool);
    if (definition.tool !== null) spellings.push(definition.tool.replaceAll("_", "-"));
    if ("legacyTool" in definition)
      spellings.push(definition.legacyTool, definition.legacyTool.replaceAll("_", "-"));
    for (const spelling of spellings) expect(resolve(spelling)).toBe(definition);
    const names = mcpArgumentNames(definition);
    const help = operationHelp(definition);
    expect(help).toContain(toolOf(definition).description);
    for (const argument of names) {
      expect(help).toContain(`--${argument} <`);
      const description = argumentSchema(definition, argument)["description"];
      if (typeof description === "string") expect(help).toContain(description);
    }
    expect(help.startsWith(`Usage: bunx bricole call ${name}`)).toBe(true);
    for (const flag of callFlags) expect(names).not.toContain(flag);
  });

  test(`${name}'s help gives an example its request schema accepts once filled in`, () => {
    const example = exampleLine(definition);
    expect(operationHelp(definition)).toContain(`Example:\n  ${example}`);
    const secrets = writeOnly(definition);
    for (const argument of mcpArgumentNames(definition))
      if (requiredHere(definition, argument))
        expect(example.includes(secrets.has(argument) ? "--input " : `--${argument} `)).toBe(true);
    // A secret is never a word of the command line, a pipe's included, nor a file a publish of the
    // folder would carry: it sits in a file in the reader's home.
    for (const secret of secrets) expect(example).not.toContain(`--${secret} `);
    expect(example).not.toContain("|");
    const inputFile = /--input (\S+)/.exec(example)?.[1];
    if (inputFile !== undefined) expect(inputFile.startsWith("~/")).toBe(true);
    const parsed = parseCommandLine(fictional(definition, example));
    if (parsed.kind !== "call") throw new Error(`${example} did not parse as a call.`);
    expect(parsed.call.operation).toBe(definition);
    // The document --input names holds the operation's required secrets, as the reader writes it.
    const document =
      inputFile === undefined
        ? {}
        : Object.fromEntries(
            [...secrets]
              .filter((secret) => requiredHere(definition, secret))
              .map((secret) => [secret, sample(definition, secret)]),
          );
    const args: Record<string, unknown> = {
      ...document,
      ...argumentsFromFlags(definition, parsed.call.flags),
    };
    if (keyed(definition)) args["requestKey"] = "fictional-request-key-0001";
    const input = definition.input as OperationInput;
    const bytes = input.body === "bytes" ? new Uint8Array([1, 2, 3]) : undefined;
    const parts = partsFrom(definition, args, bytes);
    for (const [schema, value] of [
      [input.path, parts.path],
      [input.query, parts.query],
      [input.body === "bytes" ? undefined : input.body, parts.body],
    ] as const)
      if (schema !== undefined && typeof schema !== "string")
        expect(schema.safeParse(value ?? {}).error?.issues ?? []).toEqual([]);
  });

  test(`${name}'s summary, which the listing prints beside its name, is at most 120 characters`, () => {
    expect(summaryLine(definition).length).toBeLessThanOrEqual(120);
  });

  test(`${name}: a sample arguments object becomes its method, path, query, body and If-Match`, () => {
    const args = Object.fromEntries(
      mcpArgumentNames(definition).map((argument) => [argument, sample(definition, argument)]),
    );
    const bytes =
      (definition.input as OperationInput).body === "bytes" ? new Uint8Array([1, 2, 3]) : undefined;
    const built = wireRequest(definition, partsFrom(definition, args, bytes), "pat_fictional");
    expect(built.method).toBe(definition.http.method);
    const [path = "", query = ""] = built.path.split("?");
    expect(path).toBe(
      definition.http.path.replace(/\{(\w+)\}/g, (_, part: string) =>
        pathSegment(String(args[part])),
      ),
    );
    const input: OperationInput = definition.input;
    expect([...new Set(new URLSearchParams(query).keys())]).toEqual(
      Object.keys(input.query?.shape ?? {}),
    );
    if (input.body === "bytes") expect(built.body).toEqual(bytes);
    else if (input.body === undefined) expect(built.body).toBeUndefined();
    else if (input.bodyArgument !== undefined)
      expect(JSON.parse(String(built.body))).toEqual(args[input.bodyArgument]);
    else expect(Object.keys(JSON.parse(String(built.body)))).toEqual(Object.keys(input.body.shape));
    expect(built.headers.get("If-Match")).toBe(input.precondition === "revision" ? '"r3"' : null);
    expect(built.headers.has("Authorization")).toBe(definition.gate.kind !== "public");
  });

  test(`${name}: a path value its schema refuses, or a credential's, is refused, and every name it takes is sent`, () => {
    const args = Object.fromEntries(
      mcpArgumentNames(definition).map((argument) => [argument, sample(definition, argument)]),
    );
    const path = Object.keys((definition.input as OperationInput).path?.shape ?? {});
    for (const argument of path) {
      const schema = pathSchema(definition, argument);
      // Every name its schema takes is sent, however long and wherever it holds pat_.
      for (const value of schema === undefined ? [] : longestNames(schema))
        expect(() =>
          partsFrom(definition, { ...args, [argument]: value }, undefined),
        ).not.toThrow();
      // A value shaped like a token is refused whatever the schema takes, and every path argument's
      // schema refuses at least one of the others, so each is checked here.
      const refused = refusedCandidates.filter(
        (value) => value === refusedCandidates[0] || schema?.safeParse(value).success === false,
      );
      expect(refused.length).toBeGreaterThan(1);
      for (const value of refused) {
        let thrown: unknown;
        try {
          partsFrom(definition, { ...args, [argument]: value }, undefined);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(CliError);
        const { message, failure } = thrown as CliError;
        expect(failure).toMatchObject({ code: "usage", exit: 2, try: helpLine(definition) });
        expect(message).toStartWith(`"${shown(String(value))}" cannot be --${argument}: `);
        expect(message).not.toContain("FFFFFFFF");
        // A typed flag is refused at parse, so no correction offers a command the address refuses.
        if (typeof value === "string")
          expect(refusal("call", name, `--${argument}`, value)).toMatchObject({
            try: helpLine(definition),
          });
      }
    }
  });
}

test("no hand-shaped command is named as a tool", () => {
  const tools = new Set<string>(operations.map(toolName));
  expect(Object.keys(commands).filter((word) => tools.has(word))).toEqual([]);
  // Every argument takes a value, so one named as a command's switch would split words two ways.
  const switches = Object.values(commands).flatMap((spec) =>
    Object.entries(spec.options as Record<string, { type: string }>)
      .filter(([, option]) => option.type === "boolean")
      .map(([name]) => name),
  );
  for (const definition of operations)
    for (const argument of mcpArgumentNames(definition)) expect(switches).not.toContain(argument);
});

test("the listing has every operation in one of three groups read from its route", () => {
  const counts = { host: 0, artifact: 0, admin: 0 };
  for (const definition of operations) counts[groupOf(definition)]++;
  expect(counts).toEqual({ host: 5, artifact: 32, admin: 21 });
  const text = listing();
  for (const definition of operations)
    expect(text).toContain(`  ${toolName(definition)} `.padEnd(4));
  expect(listingDocument().operations.map((entry) => entry.operation)).toEqual(
    operations.map(toolName),
  );
  expect(listingDocument().operations[0]).toEqual({
    operation: "describe",
    tool: null,
    summary: summaryLine(operation("describe")),
  });
});

const flags = (definition: Operation, entries: Record<string, string[]>) =>
  argumentsFromFlags(definition, new Map(Object.entries(entries)));

test("a flag is text where the schema allows a string, one item of a string list, else JSON", () => {
  expect(
    flags(operation("listArtifacts"), { property: ["status=draft", "!tags"], limit: ["5"] }),
  ).toEqual({ property: ["status=draft", "!tags"], limit: 5 });
  expect(flags(operation("comment"), { body: ["42"], revision: ["3"], target: ["{}"] })).toEqual({
    body: "42",
    revision: 3,
    target: {},
  });
  // A flag is never JSON null where the schema takes text: null is said in --input, as help says.
  expect(flags(operation("setShareLink"), { enabled: ["false"], expiresAt: ["null"] })).toEqual({
    enabled: false,
    expiresAt: "null",
  });
  expect(operationHelp(operation("setShareLink"))).toMatch(
    /--expiresAt <date-time or null>\s+null only in --input/,
  );
  expect(() => flags(operation("comment"), { revision: ["three"] })).toThrow(
    '--revision takes JSON, and "three" is not JSON.',
  );
  expect(() => flags(operation("comment"), { body: ["a", "b"] })).toThrow("--body is given twice.");
});

test("a dropped connection is retried only for a read or a body that carries a request key", () => {
  expect(retries(operation("listComments"), undefined)).toBe(true);
  // create_artifact takes a body with no key; call fills one, and without it nothing is resent.
  expect(retries(operation("createArtifact"), { title: "Fictional" })).toBe(false);
  expect(retries(operation("createArtifact"), { title: "Fictional", requestKey: "k" })).toBe(true);
  expect(retries(operation("publish"), { manifest: { files: [] } })).toBe(false);
  expect(retries(operation("setRelease"), { revision: 2 })).toBe(false);
  expect(retries(operation("uploadBlob"), undefined)).toBe(false);
  // call_artifact_tool's body is the app's own arguments: a requestKey there is the app's field, which the
  // host dedupes nothing by, so the call is sent once.
  expect(keyed(operation("callTool"))).toBe(false);
  expect(keyed(operation("createArtifact"))).toBe(true);
  expect(retries(operation("callTool"), { requestKey: "fictional-key" })).toBe(false);
  expect(operationHelp(operation("callTool"))).not.toContain("a fresh key");
});

test("a path value that would change the address is refused before a request is built", () => {
  for (const table of [".", "..", ""])
    expect(() => partsFrom(operation("readRows"), { artifact, table }, undefined)).toThrow(
      "it would change the address",
    );
  expect(() => partsFrom(operation("readRows"), { artifact }, undefined)).toThrow(
    "read_rows needs --table.",
  );
  expect(() =>
    partsFrom(operation("publish"), { artifact, manifest: {}, expectedRevision: 0 }, undefined),
  ).toThrow("--expectedRevision is a revision: a whole number from 1.");
});

test("the link password is write-only, refused as a flag before any other word is judged", () => {
  for (const name of ["setShareLink", "setLinkPassword"] as const)
    expect([...writeOnly(operation(name))]).toEqual(["password"]);
  for (const argv of [
    ["call", "set_share_link", "--password", "harbor-lantern-9"],
    ["call", "set_share_link", "--bogus", "x", "--password=harbor-lantern-9"],
    ["call", "set_link_password", "--enabled", "true", "--password", "harbor-lantern-9"],
  ]) {
    const { message, try: fix } = refusal(...argv);
    expect(message).toBe(
      "--password is a secret, so it is never taken as a flag: send it in the --input document.",
    );
    expect(`${message} ${fix}`).not.toContain("harbor");
  }
});

test("no Try line or sentence rebuilt from the reader's words repeats a write-only value", () => {
  const secret = "harbor-lantern-9";
  for (const argv of [
    ["help", "call", "set_share_link", "extra", "--password", secret, "--json"],
    ["help", "call", "set_share_link", "extra", `--password=${secret}`],
    ["help", "cal", "set_link_password", "--password", secret],
    ["help", "call", "set_share_link", "--pasword", secret],
    ["call", "set_link_password", `--password=${secret}\n`, "--help", "--json"],
    ["call", "set_link_password", `--password=${secret}\nsecond line`],
    ["call", "set_link_password", "--pasword", secret],
    ["call", "set_link_password", `--pasword=${secret}`],
    ["call", "set_link_pasword", "--password", secret],
    ["call", "set-share-link", "--artifcat", artifact, "--password", secret],
    ["cal", "set_link_password", "--password", secret],
    ["call", "--password", secret],
    ["call", "--help", "--password", secret],
  ]) {
    const { message, try: fix } = refusal(...argv);
    expect(`${message} ${fix}`).not.toContain(secret);
  }
});

test("an attached value is everything after the first =, newlines included", () => {
  expect(refusal("call", "set_link_password", "--password=harbor\n").message).toBe(
    "--password is a secret, so it is never taken as a flag: send it in the --input document.",
  );
  expect(parseCommandLine(["call", "comment", "--body=one=two\nthree"])).toMatchObject({
    call: { flags: new Map([["body", ["one=two\nthree"]]]) },
  });
});

test("an unknown argument beside call's --help is refused, as beside any command's", () => {
  expect(refusal("call", "--help", "--bogus")).toEqual({
    message: 'Unknown option "--bogus".',
    try: "bunx bricole call --help",
  });
  expect(refusal("call", "--bogus", "--help").message).toBe('Unknown option "--bogus".');
  expect(parseCommandLine(["call", "--help", "--json"])).toMatchObject({ kind: "help" });
});

test("call reads its operation by any spelling, and flags in camelCase or kebab-case", () => {
  for (const name of ["list_comments", "listComments", "list-comments"])
    expect(parseCommandLine(["call", name, "--limit", "5", "--artifact", artifact])).toMatchObject({
      kind: "call",
      call: { operation: operation("listComments") },
    });
  const parsed = parseCommandLine([
    "--request-key=fictional-key-000001",
    "call",
    "comment",
    "--revision",
    "2",
    "--input",
    "-",
  ]);
  if (parsed.kind !== "call") throw new Error("call did not parse.");
  expect([...parsed.call.flags]).toEqual([
    ["requestKey", ["fictional-key-000001"]],
    ["revision", ["2"]],
  ]);
  expect(parsed.call.input).toBe("-");
  expect(kebab("expectedRevision")).toBe("expected-revision");
});

test("a typo names the nearest operation or argument, corrected only for a read", () => {
  expect(refusal("call", "list_coments", "--artifact", artifact)).toEqual({
    message: `Unknown operation "list_coments" in bricole ${manifest.version}. Did you mean "list_comments"? An artifact's own tools run through call_artifact_tool, and inspect_artifact's answer lists them under tools.list.`,
    try: `bunx bricole call list_comments --artifact ${artifact}`,
  });
  // A correction that leaves out an argument the operation requires is its help, unless the
  // folder's link supplies the artifact.
  expect(refusal("call", "listComents")).toMatchObject({
    try: "bunx bricole call list_comments --help",
  });
  const linked = (() => {
    try {
      parseCommandLine(["call", "listComents"], () => artifact);
    } catch (error) {
      return error as CliError;
    }
  })();
  expect(linked?.failure.try).toBe("bunx bricole call list_comments");
  expect(refusal("call", "read_revion", `--artifact=${artifact}`).try).toBe(
    "bunx bricole call read_revision --help",
  );
  expect(refusal("call", "read_revion", `--artifact=${artifact}`, "--revision", "2").try).toBe(
    `bunx bricole call read_revision --artifact=${artifact} --revision 2`,
  );
  expect(refusal("call", "list_artifacts", "--relaton", "owned").try).toBe(
    "bunx bricole call list_artifacts --relation owned",
  );
  expect(refusal("call", "add_coment", "--body", "Fictional")).toEqual({
    message: `Unknown operation "add_coment" in bricole ${manifest.version}. Did you mean "add_comment"?`,
    try: "bunx bricole call add_comment --help",
  });
  expect(refusal("call", "list_comments", "--artifcat", artifact)).toEqual({
    message: `Unknown argument "--artifcat" for list_comments in bricole ${manifest.version}. Did you mean "--artifact"?`,
    try: `bunx bricole call list_comments --artifact ${artifact}`,
  });
  expect(refusal("call", "comment", "--bdy", "Fictional").try).toBe(
    "bunx bricole call add_comment --help",
  );
  // A digest is hidden from a Try line, so its correction becomes the operation's help.
  expect(
    refusal("call", "read_file", "--digets", `sha256:${"0".repeat(64)}`, "--output", "x").try,
  ).toBe("bunx bricole call read_file --help");
  expect(refusal("list_comments", "--artifact", artifact)).toEqual({
    message: 'Unknown command "list_comments". Did you mean "call list_comments"?',
    try: `bunx bricole call list_comments --artifact ${artifact}`,
  });
  expect(refusal("comment").try).toBe("bunx bricole call add_comment --help");
  expect(refusal("call")).toEqual({
    message: "call needs an operation, named as its MCP tool, such as list_artifacts.",
    try: "bunx bricole call --help",
  });
  expect(refusal("call", "read_artifact", "extra").message).toBe(
    'call takes one operation, so "extra" is not understood.',
  );
  expect(refusal("call", "list_artifacts", "--output", "x").message).toStartWith(
    'Unknown argument "--output" for list_artifacts',
  );
  // A correction its operation would refuse in turn becomes that operation's help.
  expect(
    refusal("call", "set_share_link", "--enabled", "true", "--pasword", "harbor-lantern-9"),
  ).toEqual({
    message: `Unknown argument "--pasword" for set_share_link in bricole ${manifest.version}. Did you mean "--password"?`,
    try: "bunx bricole call set_share_link --help",
  });
  expect(refusal("call", "set_share_link", "--pass.word=fictional-lantern").message).toStartWith(
    'Unknown argument "--pass.word" for set_share_link',
  );
  expect(refusal("call", "list_coment", "--artifact", "keeper").try).toBe(
    "bunx bricole call list_comments --help",
  );
  expect(refusal("call", "read_artifact", "--artifcat", "keeper").try).toBe(
    "bunx bricole call read_artifact --help",
  );
});

/** The path a command line sends, once it has passed every check made before sending. */
const sent = (...argv: string[]) => {
  const parsed = parseCommandLine(argv);
  if (parsed.kind !== "call") throw new Error(`${argv.join(" ")} did not parse as a call.`);
  return partsFrom(
    parsed.call.operation,
    argumentsFromFlags(parsed.call.operation, parsed.call.flags),
    undefined,
  ).path;
};

test("a path value is held back only when it starts with a credential's prefix or reads as a URL", () => {
  for (const table of ["harbor_point_field_station_weekly_readings_2026", "compat_notes"])
    expect(sent("call", "read_rows", "--artifact", artifact, "--table", table)).toEqual({
      artifact,
      table,
    });
  const key = `k${"e".repeat(39)}`;
  expect(
    sent("call", "set_artifact_property", "--artifact", artifact, "--key", key, "--add", "x"),
  ).toEqual({
    artifact,
    key,
  });
  const tool = `${"tide-".repeat(8)}x`;
  expect(tool).toHaveLength(41);
  expect(
    sent("call", "call_artifact_tool", "--artifact", artifact, "--name", tool, "--arguments", "{}"),
  ).toEqual({ artifact, name: tool });
  expect(
    refusal("call", "read_rows", "--artifact", artifact, "--table", `pat_${"F".repeat(43)}`),
  ).toEqual({
    message:
      '"(hidden)" cannot be --table: it starts with the prefix of a Bricole token, and an address may be kept in request logs.',
    try: "bunx bricole call read_rows --help",
  });
  expect(
    refusal(
      "call",
      "call_artifact_tool",
      "--artifact",
      artifact,
      "--name",
      "PPC_fictional",
      "--arguments",
      "{}",
    ),
  ).toEqual({
    message:
      '"(hidden)" cannot be --name: it starts with the prefix of a Bricole token, and an address may be kept in request logs.',
    try: "bunx bricole call call_artifact_tool --help",
  });
  // A sign-in token is never put in an address; an actor ID alone is, as a value it names.
  const actor = "act_abcdefghijklmnopqrstuvwxyz";
  expect(
    refusal("call", "read_rows", "--artifact", artifact, "--table", `${actor}:Grant0:Secret0`),
  ).toEqual({
    message:
      '"(hidden)" cannot be --table: it is a Bricole sign-in token, and an address may be kept in request logs.',
    try: "bunx bricole call read_rows --help",
  });
  expect(sent("call", "read_rows", "--artifact", artifact, "--table", actor)).toMatchObject({
    table: actor,
  });
  expect(
    refusal("call", "read_rows", "--artifact", artifact, "--table", "https://u:p@host/x"),
  ).toEqual({
    message:
      '"https://host/x" cannot be --table: it reads as a URL, and an address may be kept in request logs.',
    try: "bunx bricole call read_rows --help",
  });
});

test("a typed path value its schema refuses is never sent, and named only as masking allows", () => {
  expect(
    refusal("call", "read_artifact", "--artifact", "pat_abcdefghijklmnopqrstuvwxyz0123"),
  ).toEqual({
    message:
      '"(hidden)" cannot be --artifact: Invalid string: must match pattern /^art_[a-z2-7]{26}$/.',
    try: "bunx bricole call read_artifact --help",
  });
  expect(refusal("call", "read_revision", "--artifact", artifact, "--revision", "0")).toEqual({
    message: '"0" cannot be --revision: Too small: expected number to be >0.',
    try: "bunx bricole call read_revision --help",
  });
  // Help still answers beside a value the address would refuse.
  expect(
    parseCommandLine(["call", "read_artifact", "--artifact", "keeper", "--help"]),
  ).toMatchObject({ kind: "help" });
});

test("call's help is the listing, and one operation's is its description and arguments", () => {
  expect(parseCommandLine(["call", "--help"])).toEqual({
    kind: "help",
    text: listing(),
    document: listingDocument(),
  });
  expect(parseCommandLine(["help", "call"])).toMatchObject({ text: listing() });
  const help = parseCommandLine(["help", "call", "set-share-link"]);
  expect(help).toMatchObject({ text: operationHelp(operation("setShareLink")) });
  expect(help).toMatchObject({ document: { name: "set_share_link" } });
  expect(operationHelp(operation("setShareLink"))).toContain(
    "write-only: send it in --input, never as a flag",
  );
  expect(parseCommandLine(["call", "describe", "-h"])).toMatchObject({ kind: "help" });
});

test("a host's refusal under call hides a value shaped like a token, at any depth, and keeps a digest", () => {
  const canary = `pat_${"F".repeat(43)}`;
  const digest = `sha256:${"0".repeat(64)}`;
  const { message, failure } = maskedFailure(
    `The artifact's database has no table ${canary}. ${digest} is held.`,
    {
      code: "invalid-request",
      try: `bunx bricole call read_rows --table ${canary}`,
      exit: 1,
      fields: { status: 400, issues: [{ path: "table", message: `No table ${canary}.` }] },
    },
  );
  expect(JSON.stringify({ message, failure })).not.toContain("FFFFFFFF");
  expect(message).toContain(digest);
  expect(failure.fields).toEqual({
    status: 400,
    issues: [{ path: "table", message: "No table (hidden)" }],
  });
  expect(failure.try).not.toContain("read_rows --table");
});

test("a host's refusal under call hides a URL's credentials and a key shaped like a token", () => {
  const typed = "https://user:canary-word@host.example/rows?sig=canary-query#canary-fragment";
  const canary = `pat_${"F".repeat(43)}`;
  const { message, failure } = maskedFailure(`The artifact's database has no table ${typed}.`, {
    code: "invalid-request",
    try: `bunx bricole call read_rows --table '${typed}'`,
    exit: 1,
    fields: { status: 400, missing: { [canary]: typed } },
  });
  const printed = JSON.stringify({ message, failure });
  expect(printed).not.toContain("canary");
  expect(printed).not.toContain("FFFFFFFF");
  expect(message).toBe("The artifact's database has no table https://host.example/rows");
  expect(failure.try).not.toContain("read_rows --table");
});

/** A host's refusal that quotes the table typed back, masked with that typed value. */
const refusalOf = (table: string) =>
  maskedFailure(
    `The artifact's database has no table ${table}. inspect_storage lists its tables.`,
    { code: "not-found", try: null, exit: 1, fields: { status: 404, table } },
    [artifact, table],
  );

/** A host's sentence that quotes one typed value, masked with it. */
const quoting = (typed: string) =>
  maskedFailure(`No table ${typed}. Other: pat_xyz.`, { code: "not-found", try: null, exit: 1 }, [
    typed,
  ]).message;

test("a typed value is hidden only where it stands whole, and never weakens the run-by-run rule", () => {
  // Values masking leaves as typed, and the empty value, change nothing the host wrote.
  for (const typed of ["a", "the", ""])
    expect(quoting(typed)).toBe(`No table ${typed}. Other: (hidden)`);
  // A value masking hides is hidden where it stands whole, its full stop kept; inside a longer
  // run, as pat_x is in pat_xyz, the run is hidden by the run-by-run rule, never in part.
  for (const typed of ["pat_x.*[y]", "pat_x", "pat_x y"])
    expect(quoting(typed)).toBe("No table (hidden). Other: (hidden)");
  expect(
    maskedFailure("Seen: xpat_x, (pat_x) and pat_x-y.", { code: "x", try: null, exit: 1 }, [
      "pat_x",
    ]).message,
  ).toBe("Seen: (hidden) ((hidden)) and (hidden)");
});

test("a typed value a host quotes back is hidden whole, and what follows it is kept", () => {
  for (const table of ["pat_x y", "pat_abcdefghijklmnopqrstuvwxyz0123"]) {
    const { message, failure } = refusalOf(table);
    expect(message).toBe(
      "The artifact's database has no table (hidden). inspect_storage lists its tables.",
    );
    expect(failure.fields).toEqual({ status: 404, table: "(hidden)" });
  }
  // A digest the reader typed is public, and stays as the host's text gives it.
  const digest = `sha256:${"0".repeat(64)}`;
  expect(
    maskedFailure(`No blob ${digest} is held.`, { code: "not-found", try: null, exit: 1 }, [digest])
      .message,
  ).toBe(`No blob ${digest} is held.`);
  // A URL keeps its host and path, whole, and loses what may carry a secret.
  expect(
    maskedFailure(
      "No table https://user:canary word@host.example/rows?sig=x y.",
      { code: "not-found", try: null, exit: 1 },
      ["https://user:canary word@host.example/rows?sig=x y"],
    ).message,
  ).toBe("No table https://host.example/rows.");
});

test("a lost answer names its request key, and repeats the command unless stdin carried it", () => {
  const dropped = new CliError("Could not reach the host at https://bricole.example: it failed.", {
    code: "unreachable",
    try: "curl -sS https://bricole.example/healthz",
    exit: 1,
    fields: { reason: "failed" },
  });
  const again = "bunx bricole call add_comment --revision 1 --body 'Fictional'";
  const filled = lostAnswer(dropped, "fictional-key-0000000003", {
    again,
    filled: true,
    stdin: false,
  });
  expect(filled.message).toEndWith(
    "send it again with --requestKey fictional-key-0000000003, and it takes effect at most once.",
  );
  expect(filled.failure.try).toBe(`${again} --requestKey fictional-key-0000000003`);
  expect(filled.failure.fields).toEqual({
    reason: "failed",
    requestKey: "fictional-key-0000000003",
  });
  expect(lostAnswer(dropped, "k", { again, filled: false, stdin: false }).failure.try).toBe(again);
  expect(lostAnswer(dropped, "k", { again, filled: true, stdin: true }).failure.try).toBeNull();
});

test("a name far from every operation is pointed at the artifact's own tools, never corrected into one", () => {
  const tools =
    "An artifact's own tools are not host operations: inspect_artifact's answer lists them under tools.list, and call_artifact_tool runs one, as call call_artifact_tool --name <tool> --arguments <json>.";
  expect(refusal("call", "read_notes")).toEqual({
    message: `Unknown operation "read_notes" in bricole ${manifest.version}. ${tools}`,
    try: "bunx bricole call --help",
  });
  for (const name of ["read_notes", "list_cards", "add_entry", "readNotes"]) {
    expect(refusal("call", name, "--artifact", artifact).try).toBe(
      `bunx bricole call inspect_artifact --artifact ${artifact}`,
    );
    const linked = (() => {
      try {
        parseCommandLine(["call", name], () => artifact);
      } catch (error) {
        return error as CliError;
      }
    })();
    expect(linked?.failure.try).toBe(`bunx bricole call inspect_artifact --artifact ${artifact}`);
  }
  // A typed artifact that may be a secret is not repeated, and the folder's link does not stand in.
  const canary = `pat_${"F".repeat(43)}`;
  expect(refusal("call", "read_notes", "--artifact", canary)).toEqual({
    message: `Unknown operation "read_notes" in bricole ${manifest.version}. ${tools}`,
    try: "bunx bricole call --help",
  });
  expect(refusal("help", "call", "read_notes").try).toBe("bunx bricole call --help");
  // A typed --artifact that is not an artifact ID is never repeated, and the link does not stand in.
  for (const argv of [
    ["call", "read_notes", "--artifact=keeper", "--help"],
    ["call", "read_notes", "--artifact", "keeper"],
  ]) {
    const typed = (() => {
      try {
        parseCommandLine(argv, () => artifact);
      } catch (error) {
        return error as CliError;
      }
    })();
    expect(typed?.failure.try).toBe("bunx bricole call --help");
  }
});

test("a name near an operation is corrected as a typo, within two edits or a prefix away", () => {
  for (const [typed, meant] of [
    ["list_comment", "list_comments"],
    ["listComents", "list_comments"],
    ["lsit_comments", "list_comments"],
    ["read_artfact", "read_artifact"],
    ["inspect_artfact", "inspect_artifact"],
  ] as const)
    expect(refusal("call", typed, "--artifact", artifact)).toEqual({
      message: `Unknown operation "${typed}" in bricole ${manifest.version}. Did you mean "${meant}"? An artifact's own tools run through call_artifact_tool, and inspect_artifact's answer lists them under tools.list.`,
      try: `bunx bricole call ${meant} --artifact ${artifact}`,
    });
  // Near a write, the correction is its help, as for any typo.
  expect(refusal("call", "set_artifact_propety").try).toBe(
    "bunx bricole call set_artifact_property --help",
  );
});

test("after a host's refusal of an operation, Try is a command that helps whatever refused it", () => {
  const revision = operation("readRevision");
  expect(refusalFix(revision, "invalid-request", artifact)).toBe(
    "bunx bricole call read_revision --help",
  );
  expect(refusalFix(operation("publish"), "precondition-required", artifact)).toBe(
    "bunx bricole call publish_revision --help",
  );
  // A refused token is exported again; a refused sign-in is made again.
  const exported = process.env["BRICOLE_TOKEN"];
  try {
    process.env["BRICOLE_TOKEN"] = "pat_fictional0000";
    expect(refusalFix(revision, "unauthenticated", artifact)).toBe(tokenFix);
    delete process.env["BRICOLE_TOKEN"];
    expect(refusalFix(revision, "unauthenticated", artifact)).toBe("bunx bricole login");
  } finally {
    if (exported === undefined) delete process.env["BRICOLE_TOKEN"];
    else process.env["BRICOLE_TOKEN"] = exported;
  }
  expect(refusalFix(revision, "forbidden", artifact)).toBe(
    `bunx bricole call inspect_artifact --artifact ${artifact}`,
  );
  expect(refusalFix(operation("discover"), "forbidden", artifact)).toBeNull();
  expect(refusalFix(operation("defineProperty"), "forbidden", undefined)).toBeNull();
  for (const code of ["not-found", "insufficient_scope", "tool-error"])
    expect(refusalFix(revision, code, artifact)).toBeNull();
  // A stale revision is answered with the head, on the artifact the request reached.
  expect(refusalFix(operation("publish"), "stale-revision", artifact)).toBe(
    `bunx bricole call read_artifact --artifact ${artifact}`,
  );
  // Only an artifact ID is repeated: any other value gets no Try line.
  for (const code of ["forbidden", "stale-revision"])
    expect(refusalFix(operation("publish"), code, "keeper")).toBeNull();
  // Discover is offered only where the refused operation acts on that one artifact.
  for (const definition of operations)
    for (const code of definition.errors) {
      const fix = refusalFix(definition, code, artifact);
      if (fix?.includes("inspect_artifact") === true) expect(groupOf(definition)).toBe("artifact");
    }
});

test("a whole-body argument's help says what its object carries, and is required when the body is", () => {
  const help = operationHelp(operation("defineProperty"));
  expect(help).toContain(
    "--definition <json>           required; an object with key, name, cardinality; optional: description, disabled, options, setBy",
  );
  expect(parseCommandLine(["call", "define_property", "--help", "--json"])).toMatchObject({
    document: { inputSchema: { required: ["key", "definition"] } },
  });
  expect(operationHelp(operation("callTool"))).toMatch(/\n {2}--arguments <json> +(?!required)\S/);
  for (const definition of operations) {
    const { body, bodyArgument } = definition.input as OperationInput;
    if (bodyArgument === undefined || body === undefined || body === "bytes") continue;
    const row = operationHelp(definition)
      .split("\n")
      .find((line) => line.startsWith(`  --${bodyArgument} `));
    expect(row?.includes("required")).toBe(!body.safeParse({}).success);
  }
});

test("the CLI's own sentence keeps its pat_… placeholder; a host's sentence and every field are masked", () => {
  const canary = `pat_${"F".repeat(43)}`;
  for (const sentence of [
    "bricole is not signed in to https://bricole.example.invalid and BRICOLE_TOKEN is not set: sign in once with bunx bricole login, which keeps running until the person allows it in a browser, so an agent starts it in the background and passes the address it prints on; or export an agent token from the host's admin.",
    "The host did not accept BRICOLE_TOKEN. Check that it is an agent token, pat_…, that the host's admin issued and has not revoked.",
  ]) {
    const own = callFailure(
      new CliError(sentence, { code: "x", try: null, exit: 1, fields: { echo: canary } }),
    );
    expect(own.message).toBe(sentence);
    expect(JSON.stringify(own)).not.toContain("FFFFFFFF");
  }
  const quoted = callFailure(
    new CliError(`No table ${canary}.`, { code: "not-found", try: null, exit: 1 }, true),
  );
  expect(quoted.message).not.toContain("FFFFFFFF");
});

test("a lost answer never repeats a typed request key shaped like a token", () => {
  const canary = `pat_${"F".repeat(43)}`;
  const dropped = new CliError("Could not reach the host at https://bricole.example: it failed.", {
    code: "unreachable",
    try: "curl -sS https://bricole.example/healthz",
    exit: 1,
  });
  const lost = callFailure(
    lostAnswer(dropped, canary, {
      again: "bunx bricole call add_comment",
      filled: true,
      stdin: false,
    }),
  );
  expect(JSON.stringify(lost)).not.toContain("FFFFFFFF");
});

test("a value quoted through shown is one the host-text masking would leave as it is", () => {
  const canary = `pat_${"F".repeat(43)}`;
  expect(shown("https://user:first@second@example.test")).toBe("https://example.test");
  for (const typed of [
    canary,
    `ppc_${"F".repeat(20)}`,
    "https://user:canary-word@host.example/rows?sig=canary-query#canary-fragment",
    "https://user:first@second@example.test",
    "https://a@b@c@example.test/x",
    "https://u:p@h https://v:q@i",
    "https://example.test?token=abc",
    `{"token":"${canary}"}`,
    '{"name":"pat_short"}',
    "table=pat_short",
    `--definition=${canary}`,
    "mypat_short",
    "PAT_short",
    `sha256:${"0".repeat(64)}`,
    "a".repeat(41),
    "Fictional plan",
  ]) {
    const sentence = `--definition takes JSON, and "${shown(typed)}" is not JSON.`;
    expect({ typed, sentence: redacted(sentence) }).toEqual({ typed, sentence });
    expect(sentence).not.toMatch(/canary|first|FFFFFFFF|pat_|ppc_|@/i);
  }
});

test("a host's sentence that quotes a sign-in token hides it, and keeps an actor ID", () => {
  const actor = "act_abcdefghijklmnopqrstuvwxyz";
  const token = `${actor}:Grant0123456789ab:Secret0123456789abcdefghijklmnop`;
  expect(redacted(`No grant for ${token}.`)).toBe("No grant for (hidden).");
  expect(redacted(`See https://host.test/x/${token}`)).toBe("See https://host.test/x/(hidden)");
  expect(redacted(`In a word:x${token}y.`)).toBe("In a word:x(hidden).");
  expect(redacted(`Actor ${actor} and ${actor}:x stay.`)).toBe(
    `Actor ${actor} and ${actor}:x stay.`,
  );
});
