// The grammar through `bun create bricole`, the launcher the manual names. Bun reads some flags
// itself before it starts the creator, so what reaches the creator is checked here, not assumed.
// This package is linked into a scratch project's node_modules, and Bun is pointed at a registry
// that cannot answer, so only the local creator can run.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../package.json" with { type: "json" };

const packaged = `bun create bricole@${manifest.version}`;
let project = "";

beforeAll(async () => {
  project = await mkdtemp(join(tmpdir(), "create-bricole-launcher-"));
  await mkdir(join(project, "node_modules/.bin"), { recursive: true });
  await symlink(join(import.meta.dir, ".."), join(project, "node_modules/create-bricole"));
  await symlink("../create-bricole/src/cli.ts", join(project, "node_modules/.bin/create-bricole"));
});

afterAll(() => rm(project, { recursive: true, force: true }));

// A git hook runs this test with GIT_DIR and GIT_INDEX_FILE set; a reader's shell has neither.
const outsideGit = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

async function launch(...args: string[]) {
  const child = Bun.spawn(["bun", "create", "bricole", ...args], {
    cwd: project,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...outsideGit, BUN_CONFIG_REGISTRY: "http://127.0.0.1:1", NO_COLOR: "1" },
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expectPastableTry(stdout, stderr);
  return { stdout, stderr, code };
}

test("the long flags the help shows reach the creator", async () => {
  expect(await launch("--version")).toMatchObject({
    stdout: `create-bricole ${manifest.version}\n`,
    code: 0,
  });
  expect((await launch("--help")).stdout).toStartWith(`Usage: ${packaged} `);
  expect((await launch("-h")).stdout).toStartWith(`Usage: ${packaged} `);
  expect(await launch("field-station", "--list")).toMatchObject({
    stderr: `--list takes no argument, so "field-station" is not understood.\nTry: ${packaged} --list\n`,
    code: 2,
  });
}, 20_000);

test("a missing template lists the same creator version without creating the folder", async () => {
  const { code, stdout, stderr } = await launch(
    "field-station",
    "--template",
    "missing!",
    "--json",
  );
  expect(code).toBe(2);
  expect(stderr).toBe("");
  expect(JSON.parse(stdout).error.try).toBe(`${packaged} --list`);
  expect(await readdir(project)).toEqual(["node_modules"]);
}, 20_000);

test("Bun keeps -t and -v for itself, which is why the help shows neither", async () => {
  for (const flag of ["-t", "-v"]) {
    const { stderr, code } = await launch(flag);
    expect(stderr).toContain(`Invalid Argument '${flag}'`);
    expect(code).toBe(1);
  }
}, 20_000);

test("--json reports a usage error and its correction on stdout", async () => {
  const { code, stdout, stderr } = await launch("pat_fictional", "--tempalte", "alpha", "--json");
  expect(code).toBe(2);
  expect(stderr).toBe("");
  expect(JSON.parse(stdout)).toEqual({
    error: {
      code: "usage",
      message: 'Unknown option "--tempalte". Did you mean "--template"?',
      // The correction would create a folder, so the help is offered instead.
      try: `${packaged} --help`,
    },
  });
});

test("an unknown option is one sentence, with the nearest option when one is close", async () => {
  expect(await launch("--frobnicate")).toEqual({
    stdout: "",
    stderr: `Unknown option "--frobnicate".\nTry: ${packaged} --help\n`,
    code: 2,
  });
  expect(await launch("field-station", "--temlate", "alpha")).toEqual({
    stdout: "",
    stderr: `Unknown option "--temlate". Did you mean "--template"?\nTry: ${packaged} --help\n`,
    code: 2,
  });
}, 20_000);

test("--json --version prints one JSON document with the name and version", async () => {
  for (const args of [
    ["--json", "--version"],
    ["--version", "--json"],
  ]) {
    const { stdout, stderr, code } = await launch(...args);
    expect({ args, stderr, code }).toEqual({ args, stderr: "", code: 0 });
    expect(stdout).toBe(
      `${JSON.stringify({ name: "create-bricole", version: manifest.version }, null, 2)}\n`,
    );
  }
}, 20_000);

test("a second folder is refused in the shared wording, offering only a template that exists", async () => {
  // The creator reads the committed catalog, which can differ from the working tree before a commit.
  const { code, stdout } = await launch("--list", "--json");
  expect(code).toBe(0);
  const entries: { name: string }[] = JSON.parse(stdout);
  const template = entries[0]!.name;
  expect(await launch(template, "field-station")).toEqual({
    stdout: "",
    stderr: `create-bricole takes one folder, so "field-station" is not understood.\nTry: ${packaged} field-station --template ${template}\n`,
    code: 2,
  });
  expect(await launch("alpha", "review-folder")).toEqual({
    stdout: "",
    stderr: `create-bricole takes one folder, so "review-folder" is not understood.\nTry: ${packaged} alpha\n`,
    code: 2,
  });
}, 20_000);

test("the help names --json with the version, within 25 lines", async () => {
  const { stdout, code } = await launch("--help");
  expect(code).toBe(0);
  expect(stdout).toContain(
    "--json             Print errors, the version and the --list catalog as JSON.",
  );
  expect(stdout.trimEnd().split("\n").length).toBeLessThanOrEqual(25);
}, 20_000);

test("a URL's password is never printed back, and a switch is offered without its value", async () => {
  expect(await launch("https://user:password@host.example", "--list")).toEqual({
    stdout: "",
    stderr: `--list takes no argument, so "https://host.example" is not understood.\nTry: ${packaged} --list\n`,
    code: 2,
  });
  expect(await launch("--versoin=yes")).toEqual({
    stdout: "",
    stderr: `Unknown option "--versoin". Did you mean "--version"?\nTry: ${packaged} --version\n`,
    code: 2,
  });
}, 20_000);

test("a value bricole hides is hidden here too, as a folder and in a Try line", async () => {
  const canary = `pat_${"F".repeat(43)}`;
  for (const typed of [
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
  ]) {
    for (const args of [
      [typed, "--list"],
      ["--tempalte", "fictional", "--", typed],
    ]) {
      const { stdout, stderr, code } = await launch(...args);
      expect({ args, code }).toEqual({ args, code: 2 });
      expect({ args, printed: stdout + stderr }).not.toMatchObject({
        printed: expect.stringMatching(
          /canary|first|second|two words|FFFFFFFF|pat_|ppc_|abc|:p@|:q@|b@c/i,
        ),
      });
    }
  }
}, 60_000);

test("a folder name masking would hide is refused before anything is created", async () => {
  const [first] = JSON.parse((await launch("--list", "--json")).stdout) as { name: string }[];
  for (const folder of ["xPAT_canary", "https://user:two words@host.test"]) {
    const { stdout, stderr, code } = await launch(folder, "--template", first!.name);
    expect({ folder, code, stdout }).toEqual({ folder, code: 2, stdout: "" });
    expect(stderr).toMatch(
      /^The folder's name (holds the prefix of a Bricole token|reads as a URL)/,
    );
    expect(stderr).toContain("so it is neither created nor printed; choose another name.");
    expect(stderr).not.toMatch(/canary|two words|xPAT/i);
    expect(await readdir(project)).toEqual(["node_modules"]);
  }
}, 60_000);

test("a typed folder name masking would hide is refused before the catalog or the packages are read", async () => {
  const [first] = JSON.parse((await launch("--list", "--json")).stdout) as { name: string }[];
  for (const extra of [
    ["--packages", "missing-fictional-packages"],
    ["--from", "missing-fictional-repository"],
  ]) {
    const { stdout, stderr, code } = await launch(
      "xPAT_canary",
      "--template",
      first!.name,
      ...extra,
    );
    expect({ extra, code, stdout }).toEqual({ extra, code: 2, stdout: "" });
    expect(stderr).toStartWith(
      "The folder's name holds the prefix of a Bricole token, so it is neither created nor printed; choose another name.",
    );
    expect(stderr).not.toMatch(/missing|packages|repository|canary/i);
  }
}, 60_000);

test("a --packages folder is repeated in a Try line only as typed, never as resolved", async () => {
  const [first] = JSON.parse((await launch("--list", "--json")).stdout) as { name: string }[];
  const { stderr, code } = await launch(
    "field-station",
    "--template",
    first!.name,
    "--packages",
    "https://u:pw@host.test/pkg",
  );
  expect(code).toBe(2);
  expect(stderr).toBe(
    "--packages https://host.test/pkg is not a folder; at the root of a Bricole checkout, pack the tarballs into it.\n",
  );
}, 20_000);

test("--help takes no value, wins over --version, and the help leaves out -v", async () => {
  // Bun answers `bun create bricole --help=yes` itself, so the script is run directly here.
  const direct = Bun.spawn(["bun", "node_modules/.bin/create-bricole", "--help=yes"], {
    cwd: project,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(await new Response(direct.stderr).text()).toStartWith("--help takes no value.\nTry: ");
  expect(await direct.exited).toBe(2);
  const both = await launch("--help", "--version");
  expect(both.code).toBe(0);
  expect(both.stdout).toStartWith(`Usage: ${packaged} `);
  expect(both.stdout).not.toContain("-v,");
  expect(both.stdout).toContain("  --version          Show the version");
}, 20_000);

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
