// `bun run base <command>`: the docs template as one published base that every document runs on.
// The base is this folder published as usual (`bunx bricole publish`); a document is an
// instance, an artifact whose manifest names the base and ships no file, so it holds only its own
// database. Pinning a base revision or following a release channel is which form of `base` the
// instance's manifest writes, and changing it is a publish of the instance.
//
//   release <art_base> <revision> [--channel stable]      point a channel at a base revision
//   create <art_base> --title <title> (--follow <channel> | --pin <revision>)
//   move <art_doc> <art_base> (--follow <channel> | --pin <revision>)
//   list <art_base>                                       the documents you own or share on it
//
// Every step is a bricole command: instances are published from an empty folder and a
// bricole.json holding only `base`, written to a temporary folder; a release is `call
// set_release`, and the listing is `call list_artifacts` with `base`, every page of what you own
// and then of what is shared with you, since `call` answers one page. bricole reads BRICOLE_URL,
// the host, and BRICOLE_TOKEN, a pat_ token, from the environment only, and never prints the token.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const usage = `bun run base release <art_base> <revision> [--channel stable]
bun run base create <art_base> --title <title> (--follow <channel> | --pin <revision>)
bun run base move <art_doc> <art_base> (--follow <channel> | --pin <revision>)
bun run base list <art_base>`;

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    channel: { type: "string", default: "stable" },
    follow: { type: "string" },
    pin: { type: "string" },
    title: { type: "string" },
  },
});
const [command, ...rest] = positionals;

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const artifactId = (value: string | undefined, what: string) =>
  value?.startsWith("art_") ? value : fail(`${what} is an art_… ID.\n${usage}`);
const revisionOf = (value: string | undefined) => {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : fail(`A revision is a whole number from 1.\n${usage}`);
};

/** The instance's `base`: follow a channel or pin a revision, exactly one. */
function policy(
  base: string,
): { artifact: string; channel: string } | { artifact: string; revision: number } {
  if ((values.follow === undefined) === (values.pin === undefined))
    fail(`Name one of --follow <channel> and --pin <revision>.\n${usage}`);
  return values.follow !== undefined
    ? { artifact: base, channel: values.follow }
    : { artifact: base, revision: revisionOf(values.pin) };
}

/** Runs one bricole command; with `capture`, returns its --json answer instead of printing. */
async function bricole(args: readonly string[], capture = false): Promise<unknown> {
  const child = Bun.spawn(["bun", "run", "bricole", ...args, "--json"], {
    cwd: join(import.meta.dir, ".."),
    stdout: capture ? "pipe" : "inherit",
    stderr: "inherit",
  });
  const output = capture ? await new Response(child.stdout).text() : "";
  const code = await child.exited;
  if (code !== 0) {
    if (capture) console.error(output);
    process.exit(code);
  }
  return capture ? JSON.parse(output) : undefined;
}

/** Publishes an instance's manifest with bricole, from an empty folder. */
async function publishInstance(base: object, args: readonly string[]): Promise<void> {
  const work = await mkdtemp(join(tmpdir(), "docs-instance-"));
  try {
    const folder = join(work, "files");
    await mkdir(folder);
    await Bun.write(join(work, "bricole.json"), JSON.stringify({ base }));
    await bricole(["publish", folder, "--config", join(work, "bricole.json"), ...args]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (command === "release") {
  const base = artifactId(rest[0], "The base");
  const revision = revisionOf(rest[1]);
  await bricole([
    "call",
    "set_release",
    "--artifact",
    base,
    "--channel",
    values.channel,
    "--revision",
    String(revision),
  ]);
} else if (command === "create") {
  const base = artifactId(rest[0], "The base");
  if (values.title === undefined) fail(`A new document needs --title.\n${usage}`);
  await publishInstance(policy(base), ["--new", "--title", values.title]);
} else if (command === "move") {
  const doc = artifactId(rest[0], "The document");
  const base = artifactId(rest[1], "The base");
  await publishInstance(policy(base), [
    "--artifact",
    doc,
    ...(values.title === undefined ? [] : ["--title", values.title]),
  ]);
} else if (command === "list") {
  const base = artifactId(rest[0], "The base");
  const listed: { id: string; title: string; revision: number; role: string }[] = [];
  for (const relation of ["owned", "shared"]) {
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = (await bricole(
        [
          "call",
          "list_artifacts",
          "--relation",
          relation,
          "--base",
          base,
          ...(cursor === null ? [] : ["--cursor", cursor]),
        ],
        true,
      )) as {
        artifacts: { id: string; title: string; revision: number; role: string }[];
        nextCursor: string | null;
      };
      listed.push(
        ...page.artifacts.map(({ id, title, revision, role }) => ({ id, title, revision, role })),
      );
      cursor = page.nextCursor;
      // A cursor handed back twice would list forever.
      if (cursor !== null && seen.has(cursor)) {
        console.error(`The host answered the same nextCursor twice listing ${relation} documents.`);
        process.exit(1);
      }
      if (cursor !== null) seen.add(cursor);
    } while (cursor !== null);
  }
  console.log(JSON.stringify({ base, documents: listed }, null, 2));
} else fail(usage);
