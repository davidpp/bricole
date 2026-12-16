import { expect, test } from "bun:test";
import { UsageError, hiddenValue, parseCommand, program, repositoryFrom, usage } from "./args";
import { withoutUrlSecrets } from "./typed.generated";

const cwd = "/work/here";

/** The UsageError parseCommand throws for `argv`, as message and `Try:` line. */
function refusal(argv: string[]): { message: string; fix: string | undefined } {
  try {
    parseCommand(argv, cwd);
  } catch (error) {
    if (error instanceof UsageError) return { message: error.message, fix: error.fix };
    throw error;
  }
  throw new Error(`${argv.join(" ")} was accepted.`);
}

test("help and version flags are answered whatever else is typed", () => {
  for (const argv of [["-h"], ["--help"], ["my-app", "--template", "x", "-h"]])
    expect(parseCommand(argv, cwd)).toEqual({ kind: "help" });
  expect(parseCommand(["--version"], cwd)).toEqual({ kind: "version" });
  expect(parseCommand(["-v"], cwd)).toEqual({ kind: "version" });
});

test("the help fits one screen", () => {
  expect(usage.split("\n").length).toBeLessThanOrEqual(25);
});

test("a folder is positional and the template a flag, spaced, with = or as -t", () => {
  expect(parseCommand(["my-app", "--template", "alpha"], cwd)).toEqual({
    kind: "create",
    dirs: ["my-app"],
    at: [0],
    template: "alpha",
  });
  expect(parseCommand(["--template=alpha", "my-app"], cwd)).toMatchObject({
    dirs: ["my-app"],
    at: [1],
  });
  expect(parseCommand(["-t", "alpha", "my-app"], cwd)).toMatchObject({ dirs: ["my-app"], at: [2] });
  expect(parseCommand([], cwd)).toEqual({ kind: "create", dirs: [], at: [] });
  expect(parseCommand(["--", "--odd-name"], cwd)).toEqual({
    kind: "create",
    dirs: ["--odd-name"],
    at: [1],
  });
});

test("list and help are folders, not commands", () => {
  expect(parseCommand(["list"], cwd)).toEqual({ kind: "create", dirs: ["list"], at: [0] });
  expect(parseCommand(["help"], cwd)).toEqual({ kind: "create", dirs: ["help"], at: [0] });
});

test("--list reads the shipped catalog unless --from and --ref name another", () => {
  expect(parseCommand(["--list"], cwd)).toEqual({ kind: "list", json: false });
  expect(parseCommand(["--list", "--json", "--from", "../repo", "--ref", "v1"], cwd)).toEqual({
    kind: "list",
    json: true,
    from: { repository: "/work/repo", ref: "v1" },
  });
  expect(parseCommand(["--list", "--from", "../repo"], cwd)).toMatchObject({
    from: { ref: "main" },
  });
});

test("an unknown option is named, and a near one suggested; only a read is offered corrected", () => {
  // Corrected, the command would create a folder: a typo is never corrected into a write.
  expect(refusal(["my-app", "--tempalte", "alpha"])).toEqual({
    message: 'Unknown option "--tempalte". Did you mean "--template"?',
    fix: `${program} --help`,
  });
  expect(refusal(["--lsit", "--from", "."])).toEqual({
    message: 'Unknown option "--lsit". Did you mean "--list"?',
    fix: `${program} --list --from .`,
  });
  expect(refusal(["--lst"])).toEqual({
    message: 'Unknown option "--lst". Did you mean "--list"?',
    fix: `${program} --list`,
  });
  expect(refusal(["--frobnicate"])).toEqual({
    message: 'Unknown option "--frobnicate".',
    fix: `${program} --help`,
  });
});

test("flags that do not go together are refused with the command that works", () => {
  expect(parseCommand(["my-app", "--json"], cwd)).toMatchObject({ kind: "create" });
  expect(refusal(["--list", "my-app"])).toEqual({
    message: '--list takes no argument, so "my-app" is not understood.',
    fix: `${program} --list`,
  });
  expect(refusal(["--list", "-t", "alpha"]).fix).toBe(`${program} --list`);
  expect(refusal(["alpha", "--list", "-t", "alpha"]).fix).toBe(`${program} alpha --list`);
  expect(refusal(["alpha", "--list"]).fix).toBe(`${program} --list`);
  expect(refusal(["my-app", "--ref", "v1", "-t", "alpha"]).fix).toBe(`${program} my-app -t alpha`);
  expect(refusal(["--template"]).message).toBe("--template needs a value.");
  expect(refusal(["--template", "--list"]).message).toBe("--template needs a value.");
  expect(refusal(["--list", "--from", ".", "--ref=--upload-pack=x"]).message).toContain(
    "is not a ref",
  );
});

test("a second folder beside --template, or a third, is refused before any source is read", () => {
  expect(refusal(["a", "b", "c", "--from", "/absent"])).toEqual({
    message: 'create-bricole takes one folder, so "b" is not understood.',
    fix: `${program} a --from /absent`,
  });
  expect(refusal(["alpha", "extra", "--template", "alpha"])).toEqual({
    message: 'create-bricole takes one folder, so "extra" is not understood.',
    fix: `${program} alpha --template alpha`,
  });
});

test("a Try line never prints a credential typed into --from", () => {
  const { fix } = refusal(["--lst", "--from", "https://fictional-token@example.com/r.git?t=x"]);
  expect(fix).toBe(`${program} --list --from https://example.com/r.git`);
});

test("retry commands preserve folder names and commit refs and replace credentials", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const dir = "field-station-opening-notes-for-the-whole-team";
  expect(refusal([dir, "extra", "--template", "alpha", "--from", ".", "--ref", sha]).fix).toBe(
    `${program} ${dir} --template alpha --from . --ref ${sha}`,
  );
  // A token's prefix is hidden anywhere in a word, a folder's name included, as bricole hides it.
  for (const typed of ["ppc_fictional", "compat_mode"])
    expect(
      refusal([typed, "extra", "--template", "alpha", "--from", ".", "--ref=pat_fictional"]).fix,
    ).toBe(`${program} ${hiddenValue} --template alpha --from . --ref=${hiddenValue}`);
  // A correction that would be refused in turn is replaced by the help.
  expect(refusal(["my-app", "--lst"]).fix).toBe(`${program} --help`);
});

test("git URLs pass through; local paths become absolute", () => {
  expect(repositoryFrom("https://example.com/owner/repo.git", cwd)).toBe(
    "https://example.com/owner/repo.git",
  );
  expect(repositoryFrom("git@example.com:owner/repo.git", cwd)).toBe(
    "git@example.com:owner/repo.git",
  );
  expect(repositoryFrom("ssh://git@example.com/owner/repo.git", cwd)).toBe(
    "ssh://git@example.com/owner/repo.git",
  );
  expect(repositoryFrom("file:///srv/repo", cwd)).toBe("file:///srv/repo");
  expect(repositoryFrom("/srv/repo", cwd)).toBe("/srv/repo");
  expect(repositoryFrom("repo", cwd)).toBe("/work/here/repo");
});

test("a URL carrying a token or password is refused before it reaches provenance or output", () => {
  for (const url of [
    "https://fictional-token@example.com/owner/repo.git",
    "https://someone:fictional-secret@example.com/owner/repo.git",
    "ssh://git:fictional-secret@example.com/owner/repo.git",
    "https://example.com/owner/repo.git?access_token=fictional",
    "https://example.com/owner/repo.git#fictional",
  ]) {
    const { message, fix } = refusal(["--list", "--from", url]);
    expect(message).toContain("carries credentials");
    expect(`${message} ${fix}`).not.toContain("fictional");
  }
});

test("printed text loses any URL's userinfo, query and fragment", () => {
  expect(
    withoutUrlSecrets(
      "fatal: repository 'https://someone:fictional-secret@example.com/r.git?t=x' not found",
    ),
  ).toBe("fatal: repository 'https://example.com/r.git not found");
  expect(withoutUrlSecrets("--from https://fictional-token@exa mple.com is not a URL")).toBe(
    "--from https://exa mple.com is not a URL",
  );
});

test("an option is corrected by bricole's rule: a prefix is enough, the dashes left out, case ignored", () => {
  expect(refusal(["--tem", "alpha"])).toEqual({
    message: 'Unknown option "--tem". Did you mean "--template"?',
    fix: `${program} --help`,
  });
  expect(refusal(["--LIST"])).toEqual({
    message: 'Unknown option "--LIST". Did you mean "--list"?',
    fix: `${program} --list`,
  });
  expect(refusal(["--li"]).fix).toBe(`${program} --list`);
});
