import { expect, test } from "bun:test";
import { parseCommand } from "./args";
import { nearest } from "./typed.generated";
import { CliError, hiddenValue } from "./program";

const cwd = "/work/my-host";
const p = "bricole-operator";
const parse = (...argv: string[]) => parseCommand(argv, cwd, p);

/** The usage error `argv` raises, as the reader sees it. */
function refusal(...argv: string[]): { message: string; fix?: string; exitCode: number } {
  try {
    parse(...argv);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return {
      message: error.message,
      exitCode: error.exitCode,
      ...(error.try === null ? {} : { fix: error.try }),
    };
  }
  throw new Error(`${argv.join(" ")} parsed`);
}

test.each(["deploy", "plan"])("%s requires a separate opt-in for promotion", (cmd) => {
  expect(parse(cmd, "--promote")).toMatchObject({ promote: true, new: false, acceptChange: false });
  for (const flag of ["--new", "--accept-change"]) {
    expect(refusal(cmd, "--promote", flag).message).toContain("--promote cannot");
  }
});

test("--config defaults to ./bricole.jsonc and resolves against the working directory", () => {
  expect(parse("check")).toEqual({
    kind: "check",
    config: "/work/my-host/bricole.jsonc",
    diff: undefined,
  });
  expect(parse("check", "--config", "../other/b.jsonc", "--diff=apps/w.jsonc")).toEqual({
    kind: "check",
    config: "/work/other/b.jsonc",
    diff: "/work/my-host/apps/w.jsonc",
  });
  expect(parse("plan", "--new", "--accept-change", "--json")).toEqual({
    kind: "plan",
    config: "/work/my-host/bricole.jsonc",
    new: true,
    save: false,
    acceptChange: true,
    json: true,
    verbose: false,
  });
});

test("only a first deployment may save resource IDs", () => {
  expect(parse("deploy", "--new", "--save")).toMatchObject({ new: true, save: true });
  expect(parse("deploy", "--new")).toMatchObject({ save: false });
  expect(refusal("deploy", "--save").message).toContain("--save requires --new");
  expect(refusal("plan", "--new", "--save").exitCode).toBe(2);
});

test("help and version answer everywhere, and no arguments is the short help", () => {
  expect(parse()).toEqual({ kind: "help" });
  expect(parse("-h")).toEqual({ kind: "help" });
  expect(parse("help")).toEqual({ kind: "help" });
  expect(parse("help", "deploy")).toEqual({ kind: "help", command: "deploy" });
  expect(parse("deploy", "--new", "-h")).toEqual({ kind: "help", command: "deploy" });
  expect(parse("admin")).toEqual({ kind: "help", command: "admin", missing: true });
  expect(
    refusal("admin", "actor", "Field Notes", "--can-create", "--config", "my host.jsonc"),
  ).toMatchObject({
    // A word that is neither list nor add is never turned into a write.
    fix: "bricole-operator admin --help",
    exitCode: 2,
  });
  expect(parse("admin", "role", "--help")).toEqual({ kind: "help", command: "admin" });
  expect(parse("wrangler", "--help")).toEqual({ kind: "help", command: "wrangler" });
  expect(parse("-v")).toEqual({ kind: "version" });
  expect(parse("check", "--version")).toEqual({ kind: "version" });
});

test("a typo names the word and suggests the nearest, with the command that fixes it", () => {
  expect(refusal("deploi", "--new")).toEqual({
    message: 'Unknown command "deploi". Did you mean "deploy"?',
    // deploy writes, so the typo is answered with its help rather than the corrected command.
    fix: "bricole-operator deploy --help",
    exitCode: 2,
  });
  expect(refusal("--json", "chek").fix).toBe("bricole-operator check --help");
  expect(refusal("deploy", "--dryrun=pat_fictional").fix).toBe("bricole-operator deploy --help");
  // The corrected command would be refused in turn, its file looking like a credential.
  expect(refusal("check", "--confg=pat_fictional").fix).toBe("bricole-operator check --help");
  expect(refusal("frobnicate")).toEqual({
    message: 'Unknown command "frobnicate".',
    fix: "bricole-operator --help",
    exitCode: 2,
  });
  expect(refusal("deploy", "--dryrun")).toMatchObject({
    message: 'Unknown option "--dryrun" for deploy.',
    fix: "bricole-operator deploy --help",
    exitCode: 2,
  });
  expect(refusal("admin", "actro")).toMatchObject({
    message: 'Unknown command "actro". Did you mean "actor"?',
  });
  expect(refusal("init", "--sign-in", "oicd")).toEqual({
    message: 'Unknown sign-in "oicd"; choose email, oidc or access.',
    fix: "bricole-operator init --help",
    exitCode: 2,
  });
  expect(parse("--config", "x", "check")).toEqual(parse("check", "--config", "x"));
  expect(refusal("help", "deplyo")).toMatchObject({ fix: "bricole-operator help deploy" });
  expect(refusal("check", "--config")).toMatchObject({ message: "--config needs a value." });
  expect(refusal("deploy", "--new=yes")).toMatchObject({ exitCode: 2 });
  expect(refusal("check", "extra")).toMatchObject({
    message: 'check takes no argument, so "extra" is not understood.',
  });
  expect(nearest("upgrade", ["init", "check", "deploy"])).toBeUndefined();
  // Only a command's own flags exist; Object.prototype's names are unknown flags.
  expect(refusal("help", "deploy", "--constructor=x")).toMatchObject({ exitCode: 2 });
  expect(refusal("deploy", "--toString")).toMatchObject({ exitCode: 2 });
  expect(refusal("wrangler", "--config", "a b.jsonc", "whoami")).toMatchObject({
    fix: "bricole-operator wrangler --config 'a b.jsonc' -- whoami",
  });
  expect(refusal("init", "hosts/a.jsonc", "--sign-in", "acess")).toMatchObject({
    fix: "bricole-operator init --help",
  });
});

test("init takes one file and a sign-in provider", () => {
  expect(parse("init")).toEqual({
    kind: "init",
    file: "/work/my-host/bricole.jsonc",
    signIn: undefined,
  });
  expect(parse("init", "hosts/staging.jsonc", "--sign-in=access")).toEqual({
    kind: "init",
    file: "/work/my-host/hosts/staging.jsonc",
    signIn: "access",
  });
  expect(refusal("init", "a.jsonc", "b.jsonc")).toMatchObject({ exitCode: 2 });
});

test("the pass-through takes everything after -- untouched, --config and -c included", () => {
  expect(parse("wrangler", "--", "secret", "list", "--config", "w.jsonc", "-c", "x")).toEqual({
    kind: "wrangler",
    config: "/work/my-host/bricole.jsonc",
    args: ["secret", "list", "--config", "w.jsonc", "-c", "x"],
  });
  expect(parse("wrangler", "--config", "../b.jsonc", "--", "--version")).toEqual({
    kind: "wrangler",
    config: "/work/b.jsonc",
    args: ["--version"],
  });
  expect(refusal("wrangler", "whoami")).toEqual({
    message: 'wrangler passes on only what follows "--", and "whoami" comes before it.',
    fix: "bricole-operator wrangler -- whoami",
    exitCode: 2,
  });
  expect(refusal("wrangler", "--")).toMatchObject({ fix: "bricole-operator wrangler -- whoami" });
});

test("admin commands take one positional and their second value as a flag", () => {
  const actor = "act_aaaaaaaaaaaaaaaaaaaaaaaaaa";
  const connection = "con_bbbbbbbbbbbbbbbbbbbbbbbbbb";
  const config = "/work/my-host/bricole.jsonc";
  expect(parse("admin", "actor", "list")).toEqual({
    kind: "admin",
    config,
    configNamed: false,
    admin: { command: "actor list" },
  });
  expect(parse("admin", "actor", "add", "Ada Lovelace", "--can-create")).toEqual({
    kind: "admin",
    config,
    configNamed: false,
    admin: { command: "actor add", label: "Ada Lovelace", canCreate: true },
  });
  expect(
    refusal("admin", "actor", "Field Notes", "--can-create", "--config", "my host.jsonc"),
  ).toMatchObject({
    // A word that is neither list nor add is never turned into a write.
    fix: "bricole-operator admin --help",
    exitCode: 2,
  });
  expect(parse("admin", "role", actor, "--role", "admin", "--config", "h.jsonc")).toEqual({
    kind: "admin",
    config: "/work/my-host/h.jsonc",
    configNamed: true,
    admin: { command: "role", actor, role: "admin" },
  });
  expect(parse("admin", "revoke", actor, "--connection", connection)).toMatchObject({
    admin: { command: "revoke", actor, connection },
  });
  expect(parse("admin", "revoke", actor)).toMatchObject({
    admin: { command: "revoke", actor, connection: undefined },
  });
  expect(parse("admin", "disable", actor)).toMatchObject({ admin: { command: "disable", actor } });

  expect(refusal("admin", "role", actor, "admin")).toEqual({
    message: 'admin role takes the role as --role, not "admin".',
    fix: `bricole-operator admin role ${actor} --role admin`,
    exitCode: 2,
  });
  expect(refusal("admin", "revoke", actor, connection)).toMatchObject({
    fix: `bricole-operator admin revoke ${actor} --connection ${connection}`,
  });
  // A recovery command keeps the file the reader chose, quoted.
  expect(refusal("admin", "role", actor, "admin", "--config", "oidc.jsonc")).toMatchObject({
    fix: `bricole-operator admin role ${actor} --role admin --config oidc.jsonc`,
  });
  expect(refusal("admin", "token", "ada", "--config", "my host.jsonc")).toMatchObject({
    fix: "bricole-operator admin actor list --config 'my host.jsonc'",
  });
  expect(() => parseCommand(["admin", "actors"], cwd, "bun run operator", "bun run admin")).toThrow(
    expect.objectContaining({ try: "bun run admin actor list" }),
  );
  const mistaken = ["pat", "fictional"].join("_");
  expect(refusal("admin", "token", mistaken).message).toStartWith('"(hidden)"');
  // A command that would repeat a hidden value is no command.
  expect(refusal("--dry-run", "deploy", "--config", mistaken).fix).toBeUndefined();
  expect(refusal("admin", "role", actor)).toEqual({
    message: "admin role needs --role member, creator or admin.",
    fix: `bricole-operator admin role ${actor} --role member`,
    exitCode: 2,
  });
  expect(refusal("admin", "role", actor, "--role", "admn")).toMatchObject({
    fix: "bricole-operator admin --help",
  });
  expect(refusal("admin", "token", "ada")).toMatchObject({
    fix: "bricole-operator admin actor list",
    exitCode: 2,
  });
  expect(refusal("admin", "actor", "add", "Ada", "Lovelace")).toMatchObject({ exitCode: 2 });
  expect(refusal("admin", "revoke", actor, "--connection", "con_x")).toMatchObject({
    exitCode: 2,
  });
  expect(refusal("admin", "actor", "list", "--can-create")).toMatchObject({ exitCode: 2 });
});

test("a name is corrected by bricole's rule: a prefix is enough, an option loses its dashes, case is ignored", () => {
  expect(refusal("ch")).toMatchObject({
    message: 'Unknown command "ch". Did you mean "check"?',
    fix: "bricole-operator check",
  });
  expect(refusal("check", "--co=x.jsonc")).toMatchObject({
    message: 'Unknown option "--co" for check. Did you mean "--config"?',
    fix: "bricole-operator check --config=x.jsonc",
  });
  expect(refusal("plan", "--bad")).toMatchObject({
    message: 'Unknown option "--bad" for plan.',
    fix: "bricole-operator plan --help",
  });
  expect(refusal("CHECK")).toMatchObject({
    message: 'Unknown command "CHECK". Did you mean "check"?',
    fix: "bricole-operator check",
  });
});

test("a typo is corrected only into a command that reads; one that writes offers its help", () => {
  const actor = "act_abcdefghijklmnopqrstuvwxyz";
  // Reads: check, plan, help, admin actor list and admin connections.
  expect(refusal("pln").fix).toBe("bricole-operator plan");
  expect(refusal("help", "deplyo").fix).toBe("bricole-operator help deploy");
  expect(refusal("admin", "connectons", actor).fix).toBe(
    `bricole-operator admin connections ${actor}`,
  );
  // Writes: deploy, init, login, wrangler and every other admin command.
  expect(refusal("de")).toEqual({
    message: 'Unknown command "de". Did you mean "deploy"?',
    fix: "bricole-operator deploy --help",
    exitCode: 2,
  });
  expect(refusal("deploy", "--confg", "x.jsonc").fix).toBe("bricole-operator deploy --help");
  expect(refusal("admin", "rev", actor).fix).toBe("bricole-operator admin --help");
  expect(refusal("admin", "rev", actor).message).toBe(
    'Unknown command "rev". Did you mean "revoke"?',
  );
  // A role is a grant and a sign-in writes a file, so neither is guessed.
  for (const typed of ["ad", "editor", "owner"])
    expect(refusal("admin", "role", actor, "--role", typed).fix).toBe(
      "bricole-operator admin --help",
    );
  expect(refusal("init", "--sign-in", "em").fix).toBe("bricole-operator init --help");
});

test("a typed file path that masking would change is refused before it is read or resolved", () => {
  for (const [args, help] of [
    [["check", "--config", "https://host.test/../../file?token=Canary"], "check"],
    [["plan", "--config", "https://user:two words@host.test/b.jsonc"], "plan"],
    [["init", "https://u:pw@host.test/b.jsonc"], "init"],
  ] as const) {
    const { message, fix } = refusal(...args);
    expect(message).toEndWith(
      "reads as a URL with a user, password, query or fragment, so it is neither read nor printed; name the file by its path on disk.",
    );
    expect(`${message} ${fix}`).not.toMatch(/Canary|two words|pw@/);
    expect(fix).toBe(`bricole-operator ${help} --help`);
  }
  expect(parse("check", "--config", "https://host.test/b.jsonc")).toMatchObject({
    config: "/work/my-host/https:/host.test/b.jsonc",
  });
});

test("a refused path names the part at fault as (hidden) and says how to get past it", () => {
  const folder =
    "so no message may print its name; rename that folder, or run from inside it and name the file from there.";
  const commit = "0123456789abcdef0123456789abcdef01234567";
  for (const [args, message] of [
    [
      ["check", "--config", "compat_layer/bricole.jsonc"],
      `--config (hidden)/bricole.jsonc is not used: the folder shown as (hidden) holds the prefix of a Bricole token, ${folder}`,
    ],
    [
      ["plan", "--config", `builds/${commit}/bricole.jsonc`],
      `--config builds/(hidden)/bricole.jsonc is not used: the folder shown as (hidden) holds a run of 40 or more letters, digits, _ or -, as a token does, ${folder}`,
    ],
    [
      ["check", "--diff", "dir/xpat_short/wrangler.jsonc"],
      `--diff dir/(hidden)/wrangler.jsonc is not used: the folder shown as (hidden) holds the prefix of a Bricole token, ${folder}`,
    ],
    [
      ["init", "keys/PAT_short.jsonc"],
      "init's file keys/(hidden) is not used: the file name shown as (hidden) holds the prefix of a Bricole token, so no message may print it; rename the file.",
    ],
  ] as const) {
    expect(refusal(...args).message).toBe(message);
  }
  // Named from inside that folder, the same file is used.
  expect(parse("check", "--config", "bricole.jsonc")).toMatchObject({
    config: "/work/my-host/bricole.jsonc",
  });
});

test("an option's name ends at its = only when it is a plain name, so a URL is masked whole", () => {
  const { message, fix } = refusal("plan", "--https://u:Canary=two@host.test/file");
  expect(message).toBe('Unknown option "--https://host.test/file" for plan.');
  expect(fix).toBe("bricole-operator plan --help");
  expect(refusal("check", "--confg=pat_short").message).toBe(
    'Unknown option "--confg" for check. Did you mean "--config"?',
  );
});

test("an error never carries the hidden-value marker: its sentence says (hidden) and its command is dropped", () => {
  const error = new CliError(
    `No file at a${hiddenValue}.`,
    `bricole-operator init ${hiddenValue}`,
    2,
  );
  expect(error.message).toBe("No file at a(hidden).");
  expect(error.try).toBeNull();
});
