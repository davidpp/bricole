import { expect, test } from "bun:test";
import { commandHelp, commands, parseCommandLine, usage, type CommandName } from "./args";
import { startExamples } from "./call";
import { CliError, programName } from "./errors";
import { nearest } from "./typed";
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

test("the short help fits one screen, and no arguments print it", () => {
  expect(usage.split("\n").length).toBeLessThanOrEqual(25);
  for (const argv of [[], ["--help"], ["-h"], ["help"], ["help", "help"]])
    expect(parseCommandLine(argv)).toEqual({ kind: "help", text: usage });
  expect(parseCommandLine(["-v"])).toEqual({ kind: "version" });
  expect(parseCommandLine(["--version"])).toEqual({ kind: "version" });
});

test("the short help starts a new reader with calls that parse as written", () => {
  expect(usage).toContain("bunx bricole call --help lists them all");
  for (const example of startExamples) {
    expect(usage).toContain(`  bunx bricole ${example}`);
    const words = example.replace("art_…", `art_${"a".repeat(26)}`).split(" ");
    expect(parseCommandLine(words)).toMatchObject({ kind: "call" });
  }
});

test("each command's help is its own, through --help, -h and help", () => {
  for (const name of Object.keys(commands) as CommandName[]) {
    const help = commandHelp(name);
    expect(help.startsWith(`Usage: bunx bricole ${name}`)).toBe(true);
    expect(parseCommandLine([...name.split(" "), "--help"])).toEqual({ kind: "help", text: help });
    expect(parseCommandLine(["help", ...name.split(" ")])).toEqual({ kind: "help", text: help });
  }
});

test("a typo is named, and Try repeats the reader's command with that word corrected", () => {
  // Never corrected into a command that writes: its help is offered instead.
  expect(refusal("pussh")).toEqual({
    message: 'Unknown command "pussh". Did you mean "publish"?',
    try: "bunx bricole publish --help",
  });
  expect(refusal("push", "--title", "Field notes")).toEqual({
    message: 'Unknown command "push". Did you mean "publish"?',
    try: "bunx bricole publish --help",
  });
  expect(refusal("publish", "--titel=Notes")).toEqual({
    message: 'Unknown option "--titel" for publish. Did you mean "--title"?',
    try: "bunx bricole publish --help",
  });
  expect(refusal("cal", "list_artifacts", "--relation", "shared")).toEqual({
    message: 'Unknown command "cal". Did you mean "call"?',
    try: "bunx bricole call list_artifacts --relation shared",
  });
  expect(refusal("publish", "--credential-stdn").message).toBe(
    'Unknown option "--credential-stdn" for publish. Did you mean "--credential-stdin"?',
  );
  expect(refusal("help", "pubish").try).toBe("bunx bricole help publish");
  expect(refusal("zzzzzz")).toEqual({
    message: 'Unknown command "zzzzzz". Host operations run through call.',
    try: "bunx bricole call --help",
  });
  expect(refusal("publish", "--zzzzzz").try).toBe("bunx bricole publish --help");
  // A correction refused in turn, here for a second unknown option, offers the command's own help.
  expect(refusal("publish", "--titel", "Notes", "--bogus").try).toBe("bunx bricole publish --help");
  expect(refusal("rollback", "1", "--jsn", "--bogus").try).toBe("bunx bricole rollback --help");
  expect(nearest("constructor", ["publish"])).toBeUndefined();
  expect(refusal("constructor").message).toBe(
    'Unknown command "constructor". Host operations run through call.',
  );
  expect(refusal("publish", "--constructor").message).toBe(
    'Unknown option "--constructor" for publish.',
  );
});

test("a typo before the command, or with a secret attached, keeps its correction", () => {
  expect(
    refusal(
      "--bse",
      "art_aaaaaaaaaaaaaaaaaaaaaaaaaa",
      "call",
      "list_artifacts",
      "--relation",
      "owned",
    ),
  ).toEqual({
    message: `Unknown argument "--bse" for list_artifacts in bricole ${manifest.version}. Did you mean "--base"?`,
    try: "bunx bricole --base art_aaaaaaaaaaaaaaaaaaaaaaaaaa call list_artifacts --relation owned",
  });
  expect(refusal("--tittle", "Field notes", "publish")).toEqual({
    message: 'Unknown option "--tittle" for publish. Did you mean "--title"?',
    try: "bunx bricole publish --help",
  });
  const marker = `pat_${"F".repeat(43)}`;
  // The correction would repeat the hidden value, so the command's help is offered instead.
  expect(refusal("publish", `--tittle=${marker}`).try).toBe("bunx bricole publish --help");
  expect(refusal("call", "list_artifacts", "--bse", marker).try).toBe(
    "bunx bricole call list_artifacts --help",
  );
  expect(refusal("--hepl")).toEqual({
    message: 'Unknown option "--hepl". Did you mean "--help"?',
    try: "bunx bricole --help",
  });
});

test("a missing revision sends the reader to help, never to an example's write", () => {
  expect(refusal("rollback", "--artifact", "art_x").try).toBe("bunx bricole rollback --help");
});

test("options may come before the command", () => {
  expect(parseCommandLine(["--title", "Notes", "publish", "build"])).toMatchObject({
    kind: "run",
    command: "publish",
    positional: "build",
    values: { title: "Notes" },
  });
  expect(parseCommandLine(["--artifact=art_x", "rollback", "2"])).toMatchObject({
    command: "rollback",
    positional: "2",
    values: { artifact: "art_x" },
  });
});

test("a word far from every command is unknown, and Try lists the host operations", () => {
  for (const argv of [
    ["list"],
    ["list", "--json"],
    ["deploy"],
    ["help", "list"],
    ["help", "release", "set"],
    ["release", "set", "stable", "--revision", "3"],
    ["property", "define", "phase", "--file", "phase.json"],
  ])
    expect(refusal(...argv)).toEqual({
      message: `Unknown command "${argv[0] === "help" ? argv[1] : argv[0]}". Host operations run through call.`,
      try: "bunx bricole call --help",
    });
  // An operation's own name typed as a command is answered with call, its help since it writes.
  expect(refusal("comment", "--body", "Looks right")).toEqual({
    message: 'Unknown command "comment". Did you mean "call add_comment"?',
    try: "bunx bricole call add_comment --help",
  });
  // Needing as many edits as it has letters, a word is not a typo; with fewer, or as a prefix, it is.
  for (const typed of ["list", "back", "deploy"])
    expect(refusal(typed).message).not.toContain("Did you mean");
  expect(refusal("push").message).toBe('Unknown command "push". Did you mean "publish"?');
  expect(refusal("rol").message).toBe('Unknown command "rol". Did you mean "rollback"?');
});

test("a typo in capitals is corrected as its lowercase is", () => {
  expect(refusal("PUBLISH")).toEqual({
    message: 'Unknown command "PUBLISH". Did you mean "publish"?',
    try: "bunx bricole publish --help",
  });
  expect(refusal("call", "LIST_ARTIFACTS", "--relation", "owned").try).toBe(
    "bunx bricole call list_artifacts --relation owned",
  );
  expect(refusal("publish", "--TITEL", "x").message).toBe(
    'Unknown option "--TITEL" for publish. Did you mean "--title"?',
  );
  expect(refusal("--JSN").message).toBe('Unknown option "--JSN". Did you mean "--json"?');
  expect(refusal("LIST").message).toBe('Unknown command "LIST". Host operations run through call.');
});

test("a correction that reads or writes a local file is answered with help, never run", () => {
  const help = "bunx bricole call read_preview --help";
  expect(refusal("cal", "read_preview", "--output", "report.png").try).toBe(help);
  expect(refusal("call", "read_previw", "--output", "report.png").try).toBe(help);
  expect(refusal("call", "read_preview", "--outptu", "report.png").try).toBe(help);
  expect(refusal("cal", "list_artifacts", "--input", "arguments.json").try).toBe(
    "bunx bricole call list_artifacts --help",
  );
  expect(refusal("cal", "list_artifacts", "--input", "-").try).toBe(
    "bunx bricole call list_artifacts --help",
  );
  // A read that touches no file is still offered as corrected.
  expect(refusal("cal", "list_artifacts", "--relation", "owned").try).toBe(
    "bunx bricole call list_artifacts --relation owned",
  );
});

test("help on an operation that does not exist names it before any word after it", () => {
  expect(refusal("help", "call", "nope", "extra")).toEqual({
    message: `Unknown operation "nope" in bricole ${manifest.version}. An artifact's own tools are not host operations: inspect_artifact's answer lists them under tools.list, and call_artifact_tool runs one, as call call_artifact_tool --name <tool> --arguments <json>.`,
    try: "bunx bricole call --help",
  });
  expect(refusal("help", "call", "list_artifacts", "extra").try).toBe(
    "bunx bricole help call list_artifacts",
  );
});

test("the program is named as the reader typed it", () => {
  expect(programName("/Users/a/.bun/install/global/node_modules/@bricole/cli/cli.js")).toBe(
    "bricole",
  );
  expect(programName("/Users/a/.bun/bin/bricole")).toBe("bricole");
  expect(programName("/usr/local/lib/node_modules/@bricole/cli/cli.js")).toBe("bricole");
  expect(programName("/opt/bun/install/global/node_modules/@bricole/cli/cli.js", "/opt/bun")).toBe(
    "bricole",
  );
  expect(
    programName(
      "/Users/a/.local/share/mise/installs/npm-bricole-cli/0.4.2/node_modules/.mise/@bricole+cli@0.4.2/node_modules/@bricole/cli/cli.js",
    ),
  ).toBe("bricole");
  expect(programName("/work/app/node_modules/@bricole/cli/cli.js")).toBe("bunx bricole");
  expect(
    programName("/private/tmp/bunx-501-@bricole/cli@0.1.0/node_modules/@bricole/cli/cli.js"),
  ).toBe("bunx bricole");
  expect(programName("/work/bricole/packages/publish/src/cli.ts")).toBe("bunx bricole");
});

test("flags take --flag value or --flag=value, once", () => {
  expect(parseCommandLine(["publish", "build", "--title=A", "--config", "x.json"])).toMatchObject({
    kind: "run",
    command: "publish",
    positional: "build",
    values: { title: "A", config: "x.json" },
  });
  // The value is everything after the first =, a newline or a second = included.
  expect(parseCommandLine(["publish", "--title=Plan\nfor = June"])).toMatchObject({
    values: { title: "Plan\nfor = June" },
  });
  expect(refusal("publish", "--title").message).toBe(
    "--title needs a value: --title <title>, or --title=<value> for one that starts with -.",
  );
  // A flag is never another flag's value, so help after a valueless flag is still an error.
  expect(refusal("publish", "--title", "--help", "--json").try).toBe("bunx bricole publish --help");
  expect(refusal("publish", "--title", "a", "--title", "b").message).toBe(
    "--title is given twice.",
  );
  expect(refusal("publish", "--new=yes").message).toBe("--new takes no value.");
  expect(refusal("publish", "a", "b").message).toBe(
    'publish takes one folder, so "b" is not understood.',
  );
  expect(refusal("rollback").message).toBe("rollback needs a revision.");
  expect(parseCommandLine(["--json", "rollback", "1"])).toMatchObject({
    kind: "run",
    command: "rollback",
  });
});

test("a value typed by mistake is never printed back, in the sentence or the Try line", () => {
  const marker = `pat_${"F".repeat(43)}`;
  for (const argv of [
    ["pussh", "--token", marker],
    ["publish", "--token", marker],
    ["publish", `--token=${marker}`],
    ["publish", "dist", marker],
    [marker],
    ["help", marker],
    ["call", marker],
    ["--json", `--credential=${marker}`],
  ]) {
    const { message, try: fix } = refusal(...argv);
    expect(`${message} ${fix}`).not.toContain("FFFFFFFF");
  }
  // A URL's userinfo may run across the = of a word that only looks like an option.
  for (const word of [
    "--https://u:Canary=two@host.test/file",
    "-https://u:Canary=two@host.test/file",
  ])
    for (const argv of [[word], ["publish", word], ["call", "list_artifacts", word]]) {
      const { message, try: fix } = refusal(...argv);
      expect(message).toContain(`"${word.replace("u:Canary=two@", "")}"`);
      expect(`${message} ${fix}`).not.toMatch(/Canary|two|Did you mean/);
    }
});

test("login --finish takes the address on stdin, and never prints one typed as an argument", () => {
  expect(parseCommandLine(["login", "--finish", "--json"])).toEqual({
    kind: "run",
    command: "login",
    positional: undefined,
    values: { finish: true, json: true },
  });
  const address = "http://127.0.0.1:49152/callback?code=fictionalCode&state=fictionalState";
  for (const argv of [
    ["login", "--finish", address],
    ["login", "--finish", "--", address],
    ["login", `--finish=${address}`],
  ]) {
    const { message, try: fix } = refusal(...argv);
    expect(fix).toBe("bunx bricole login --help");
    expect(`${message} ${fix}`).not.toContain("fictional");
  }
  expect(refusal("login", "--finish", address).message).toBe(
    "The address the browser ended on is read from stdin, never taken as an argument, since it holds the sign-in's code.",
  );
});
