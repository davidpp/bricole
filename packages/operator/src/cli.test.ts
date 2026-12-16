// The command line as a reader runs it: `bun run operator …` from a checkout, a real child
// process, its streams and its exit code.
import { expect, test } from "bun:test";
import { join } from "node:path";
import manifest from "../package.json" with { type: "json" };

async function run(...args: string[]) {
  const child = Bun.spawn(["bun", join(import.meta.dir, "cli.ts"), ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, npm_lifecycle_event: "operator" },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expectPastableTry(stdout, stderr);
  return { stdout, stderr, code };
}

test("an unexpected positional is refused in one sentence and exits 2", async () => {
  expect(await run("check", "harmless-extra-word")).toEqual({
    stdout: "",
    stderr:
      'check takes no argument, so "harmless-extra-word" is not understood.\nTry: bun run operator check --help\n',
    code: 2,
  });
});

test("a token-shaped positional is never printed back", async () => {
  const shapes = ["pat_fictional0000", "a".repeat(40), `fictional-${"x ".repeat(60)}`];
  for (const value of shapes) {
    const { stdout, stderr, code } = await run("check", value);
    expect(code).toBe(2);
    expect(stderr).toStartWith('check takes no argument, so "(hidden)" is not understood.\n');
    expect(stdout + stderr).not.toContain(value);
  }
});

test("--json beside --version prints one JSON document, on any command", async () => {
  for (const args of [
    ["--json", "--version"],
    ["--version", "--json"],
    ["-v", "--json"],
    ["check", "--json", "--version"],
    ["plan", "--version", "--json"],
  ]) {
    const { stdout, stderr, code } = await run(...args);
    expect({ args, stderr, code }).toEqual({ args, stderr: "", code: 0 });
    expect(stdout).toBe(
      `${JSON.stringify({ name: "bricole-operator", version: manifest.version }, null, 2)}\n`,
    );
  }
  expect(await run("--version")).toMatchObject({
    stdout: `bricole-operator ${manifest.version}\n`,
    code: 0,
  });
});

test("--json without --version stays plan's alone", async () => {
  expect(await run("check", "--json")).toEqual({
    stdout: "",
    stderr: 'Unknown option "--json" for check.\nTry: bun run operator check --help\n',
    code: 2,
  });
});

test("a second positional is refused in the same wording as an unexpected one", async () => {
  expect(await run("init", "a.jsonc", "b.jsonc")).toEqual({
    stdout: "",
    stderr:
      'init takes one file, so "b.jsonc" is not understood.\nTry: bun run operator init --help\n',
    code: 2,
  });
  expect(await run("help", "check", "deploy")).toEqual({
    stdout: "",
    stderr:
      'help takes one command, so "deploy" is not understood.\nTry: bun run operator help --help\n',
    code: 2,
  });
  const second = `act_${"b".repeat(26)}`;
  const { stderr, code } = await run("admin", "token", `act_${"a".repeat(26)}`, second);
  expect(code).toBe(2);
  expect(stderr).toStartWith(`admin token takes one actor ID, so "${second}" is not understood.\n`);
});

test("a value given to a switch is refused without being printed back", async () => {
  expect(await run("deploy", "--new=pat_fictional0000")).toEqual({
    stdout: "",
    stderr: "--new takes no value.\nTry: bun run operator deploy --help\n",
    code: 2,
  });
});

test("the short help names --json with the version, within 25 lines", async () => {
  const { stdout, code } = await run();
  expect(code).toBe(0);
  expect(stdout).toContain("--json               With --version, print it as one JSON document");
  expect(stdout.trimEnd().split("\n").length).toBeLessThanOrEqual(25);
});

test("a URL's password and a token-shaped value are never printed back, nor offered in a Try", async () => {
  expect(await run("check", "https://user:password@host.example")).toEqual({
    stdout: "",
    stderr:
      'check takes no argument, so "https://host.example" is not understood.\nTry: bun run operator check --help\n',
    code: 2,
  });
  expect(await run("check", "--confg=pat_fictional0000")).toEqual({
    stdout: "",
    stderr:
      'Unknown option "--confg" for check. Did you mean "--config"?\nTry: bun run operator check --help\n',
    code: 2,
  });
});

// The values bricole's own masking test holds, each a canary that must never be printed back.
const canary = `pat_${"F".repeat(43)}`;
const typedSecrets = [
  canary,
  `ppc_${"F".repeat(20)}`,
  "https://user:canary-word@host.example/rows?sig=canary-query#canary-fragment",
  "https://user:first@second@example.test",
  "https://a@b@c@example.test/x",
  "https://u:p@h https://v:q@i",
  "https://user:two words@host.test/file",
  "https://host.test/a?token=pat_first secondHalf",
  "https://example.test?token=abc",
  `{"token":"${canary}"}`,
  '{"name":"pat_short"}',
  "table=pat_short",
  `--definition=${canary}`,
  "mypat_short",
  "PAT_short",
  "--https://u:Canary=two@host.test/file",
];

for (const [index, typed] of typedSecrets.entries()) {
  test(`the operator hides positional and config values, case ${index + 1}`, async () => {
    for (const args of [
      ["check", typed],
      ["check", "--config", typed],
      ["plan", "--json", typed],
      ["plan", "--json", "--config", typed],
    ]) {
      const { stdout, stderr, code } = await run(...args);
      expect({ args, code }).toEqual({ args, code: 2 });
      expect({ args, printed: stdout + stderr }).not.toMatchObject({
        printed: expect.stringMatching(
          /canary|first|second|two words|FFFFFFFF|pat_|ppc_|abc|:p@|:q@|b@c/i,
        ),
      });
    }
  });
}

test("an operator file named by a URL with credentials is refused unread, its value never printed", async () => {
  expect(await run("check", "--config", "https://user:first@second@example.test/b.jsonc")).toEqual({
    stdout: "",
    stderr:
      "--config reads as a URL with a user, password, query or fragment, so it is neither read nor printed; name the file by its path on disk.\nTry: bun run operator check --help\n",
    code: 2,
  });
  // plan --json reports the same refusal as one document, with no hidden-value marker in it.
  const { stdout } = await run("plan", "--json", "--config=xPAT_short");
  expect(stdout).not.toMatch(/\\u0000|xPAT/i);
  expect(JSON.parse(stdout)).toMatchObject({ error: { try: "bun run operator plan --help" } });
  expect(await run("check", "--config", "https://example.test/b.jsonc")).toMatchObject({
    stderr: expect.stringContaining("No operator file at https:/example.test/b.jsonc."),
  });
});

test("a mistyped admin command is never corrected into a write", async () => {
  expect(await run("admin", "actor", "lst")).toEqual({
    stdout: "",
    stderr:
      'Unknown command "lst" for admin actor. Did you mean "list"?\nTry: bun run operator admin actor list\n',
    code: 2,
  });
  expect(await run("admin", "actor", "Field Notes")).toEqual({
    stdout: "",
    stderr: 'Unknown command "Field Notes" for admin actor.\nTry: bun run operator admin --help\n',
    code: 2,
  });
  expect(await run("admin", "help", "extra")).toEqual({
    stdout: "",
    stderr:
      'admin help takes no argument, so "extra" is not understood.\nTry: bun run operator admin --help\n',
    code: 2,
  });
});

test("--help takes no value, and wins over --version", async () => {
  expect(await run("check", "--help=yes")).toEqual({
    stdout: "",
    stderr: "--help takes no value.\nTry: bun run operator check --help\n",
    code: 2,
  });
  const both = await run("--help", "--version");
  expect(both.code).toBe(0);
  expect(both.stdout).toStartWith("Usage: bun run operator <command>");
});

test("plan --json refuses its arguments as one JSON document", async () => {
  const { stdout, stderr, code } = await run("plan", "--json", "--bad");
  expect({ stderr, code }).toEqual({ stderr: "", code: 2 });
  expect(JSON.parse(stdout)).toEqual({
    error: {
      code: "usage",
      message: 'Unknown option "--bad" for plan.',
      try: "bun run operator plan --help",
    },
  });
});

/** Every Try line pastes as printed: no `<` or `>`, which a shell reads as a redirection. */
function expectPastableTry(stdout: string, stderr: string) {
  const lines = stderr.split("\n").filter((line) => line.startsWith("Try: "));
  try {
    const fix: unknown = JSON.parse(stdout)?.error?.try;
    if (typeof fix === "string") lines.push(fix);
  } catch {
    // Text output: its Try line, if any, is on stderr.
  }
  for (const line of lines) {
    expect(line).not.toMatch(/[<>]/);
    expect(line).not.toContain("\u0000");
  }
}

test("the development admin's address is refused before it is sent anything or printed, when masking would change it", async () => {
  for (const url of ["https://user:two words@localhost:8797", "http://pat_fictional.example"]) {
    const child = Bun.spawn(["bun", join(import.meta.dir, "cli.ts"), "admin", "actor", "list"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        npm_lifecycle_event: "admin",
        BRICOLE_OPERATOR_ADMIN_URL: url,
        OPERATOR_TOKEN: "fictional-operator-token",
      },
    });
    const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect({ url, code }).toEqual({ url, code: 2 });
    expect(stderr).toEndWith(
      ", and admin sends the operator token only to a plain address; set it to the host's origin alone, as https://localhost:8787.\n",
    );
    expect(stderr).not.toMatch(/two words|pat_/);
  }
});
