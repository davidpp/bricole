// `bun run build`: the CLI as a package that installs outside this repository. It
// writes dist/ with one Bun script, protocol and Zod bundled in, bricole.json's JSON Schema, and a
// package.json whose bin points at the script, which `bun pm pack` packs from dist/. The workspace
// keeps running src/cli.ts through ./package.json.
import { chmod, copyFile, cp, rm } from "node:fs/promises";
import { join, relative } from "node:path";

const root = import.meta.dir;
const dist = join(root, "dist");

type PackageJson = {
  name: string;
  version: string;
  description: string;
  license: string;
  repository: unknown;
  publishConfig: unknown;
  engines: unknown;
  bin: Record<string, string>;
};
const pkg: PackageJson = await Bun.file(join(root, "package.json")).json();

await rm(dist, { recursive: true, force: true });

const bin = Object.entries(pkg.bin).map(([command, source]) => {
  const name = /^\.\/src\/([\w-]+)\.ts$/.exec(source)?.[1];
  if (name === undefined) throw new Error(`The bin ${command} does not name a script under src/.`);
  return { command, name };
});

const built = await Bun.build({
  entrypoints: bin.map(({ name }) => join(root, "src", `${name}.ts`)),
  root: join(root, "src"),
  outdir: dist,
  target: "bun",
  format: "esm",
});
if (!built.success) throw new AggregateError(built.logs, "Could not bundle the CLI.");
for (const output of built.outputs) {
  if (!(await Bun.file(output.path).text()).startsWith("#!/usr/bin/env bun\n"))
    throw new Error(`${relative(root, output.path)} lost its #!/usr/bin/env bun line.`);
  await chmod(output.path, 0o755);
}

// Bun-only, as template builds already are: the CLI keeps Bun.file, Bun.Glob and Bun.CryptoHasher.
// The manifest npm publishes. ./package.json, which points at src/, stays private.
const packed = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  license: pkg.license,
  repository: pkg.repository,
  publishConfig: pkg.publishConfig,
  engines: pkg.engines,
  type: "module",
  bin: Object.fromEntries(bin.map(({ command, name }) => [command, `./${name}.js`])),
  files: [...bin.map(({ name }) => `${name}.js`), "schema", "LICENSE", "README.md"],
};
// Where a project's bricole.json points its $schema, in node_modules/@bricole/cli/schema/.
await cp(join(root, "schema"), join(dist, "schema"), { recursive: true });
await copyFile(join(root, "../../LICENSE"), join(dist, "LICENSE"));
await copyFile(join(root, "README.md"), join(dist, "README.md"));
await Bun.write(join(dist, "package.json"), `${JSON.stringify(packed, null, 2)}\n`);
console.log(`Built ${relative(process.cwd(), dist)} for ${pkg.name}@${pkg.version}.`);
