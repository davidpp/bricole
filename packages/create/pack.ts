// `bun run tarball [--out <dir>]`: create-bricole as the tarball `bun create bricole` installs:
// one Bun script, the templates it copies and the license. The templates are the official
// catalog at this checkout's committed HEAD, taken with git archive, so the working tree's installs
// and edits never ship. The package is staged in a temporary folder outside the repository, since
// the templates' own tests and sources would otherwise join this workspace's test run and checks.
// The tarball lands in the repository's dist/ by default, and its absolute path is printed. The
// workspace keeps running src/cli.ts, which reads the checkout's HEAD the same way. The script is
// not called `pack`: Bun would run the package's prepack first, which refuses a plain `bun pm pack`.
import { chmod, cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseIndex } from "./src/catalog";
import { assertNoLinks } from "./src/copy";

const root = import.meta.dir;
const repository = join(root, "../..");
const { values } = parseArgs({ args: Bun.argv.slice(2), options: { out: { type: "string" } } });
const out = resolve(values.out ?? join(repository, "dist"));
const dist = await mkdtemp(join(tmpdir(), "create-bricole-pack-"));

type PackageJson = {
  name: string;
  version: string;
  description: string;
  license: string;
  repository: unknown;
  engines: unknown;
  bin: Record<string, string>;
};
const pkg: PackageJson = await Bun.file(join(root, "package.json")).json();

function git(...args: string[]): Uint8Array {
  const result = Bun.spawnSync(["git", ...args], { cwd: repository });
  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")} failed:\n${result.stderr.toString()}`);
  return result.stdout;
}

try {
  const built = await Bun.build({
    entrypoints: [join(root, "src/cli.ts")],
    root: join(root, "src"),
    outdir: dist,
    target: "bun",
    format: "esm",
  });
  if (!built.success) throw new AggregateError(built.logs, "Could not bundle the CLI.");
  const script = join(dist, "cli.js");
  if (!(await Bun.file(script).text()).startsWith("#!/usr/bin/env bun\n"))
    throw new Error("cli.js lost its #!/usr/bin/env bun line.");
  await chmod(script, 0o755);

  // The catalog as committed: index.json and each listed template's folder, nothing else.
  const entries = parseIndex(
    JSON.parse(new TextDecoder().decode(git("show", "HEAD:templates/index.json"))),
  );
  const paths = ["templates/index.json", ...entries.map((entry) => `templates/${entry.path}`)];
  await new Bun.Archive(git("archive", "--format=tar", "HEAD", "--", ...paths)).extract(dist);
  await assertNoLinks(join(dist, "templates"));
  const committed = new TextDecoder()
    .decode(git("ls-tree", "-r", "--name-only", "HEAD", "--", ...paths))
    .trim()
    .split("\n");
  const staged = (await readdir(join(dist, "templates"), { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dist, join(entry.parentPath, entry.name)));
  if (committed.toSorted().join("\n") !== staged.toSorted().join("\n"))
    throw new Error("The staged templates/ does not hold exactly the committed templates.");

  await cp(join(repository, "LICENSE"), join(dist, "LICENSE"));
  await cp(join(root, "README.md"), join(dist, "README.md"));

  // Bun-only, as the templates' scripts are. The manifest npm publishes; ./package.json stays private.
  const packed = {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    license: pkg.license,
    repository: pkg.repository,
    engines: pkg.engines,
    type: "module",
    bin: { "create-bricole": "./cli.js" },
    files: ["cli.js", "templates", "LICENSE", "README.md"],
  };
  await Bun.write(join(dist, "package.json"), `${JSON.stringify(packed, null, 2)}\n`);

  await mkdir(out, { recursive: true });
  const packing = Bun.spawnSync(["bun", "pm", "pack", "--destination", out, "--quiet"], {
    cwd: dist,
  });
  if (packing.exitCode !== 0) throw new Error(`bun pm pack failed:\n${packing.stderr.toString()}`);
  console.log(resolve(out, packing.stdout.toString().trim()));
} finally {
  await rm(dist, { recursive: true, force: true });
}
