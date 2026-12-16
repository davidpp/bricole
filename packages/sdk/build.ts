// `bun run build`: the SDK as a package that installs outside this repository. It
// writes dist/ with both entries as ES modules, protocol's constants bundled in, the declarations
// tsconfig.build.json emitted, and a package.json pointing at them, which `bun pm pack` packs from
// dist/. The workspace keeps importing src/ through ./package.json.
import { Glob } from "bun";
import { copyFile, rm } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

const root = import.meta.dir;
const dist = join(root, "dist");
const types = join(dist, "types");

type PackageJson = {
  name: string;
  version: string;
  description: string;
  license: string;
  repository: unknown;
  publishConfig: unknown;
  exports: Record<string, string>;
  dependencies: Record<string, string>;
};
const pkg: PackageJson = await Bun.file(join(root, "package.json")).json();
const protocol: PackageJson = await Bun.file(join(root, "../protocol/package.json")).json();

await rm(dist, { recursive: true, force: true });

// Each export names an entry under src/, as "./src/<name>.ts".
const entries = Object.entries(pkg.exports).map(([key, source]) => {
  const name = /^\.\/src\/([\w-]+)\.ts$/.exec(source)?.[1];
  if (name === undefined) throw new Error(`The export ${key} does not name an entry under src/.`);
  return { key, name };
});

// The browser and the server entry share a chunk, so a class like BricoleError exists once.
const built = await Bun.build({
  entrypoints: entries.map(({ name }) => join(root, "src", `${name}.ts`)),
  root: join(root, "src"),
  outdir: dist,
  target: "browser",
  format: "esm",
  splitting: true,
});
if (!built.success) throw new AggregateError(built.logs, "Could not bundle the SDK.");

const emitted = Bun.spawnSync(["tsc", "-p", "tsconfig.build.json"], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
});
if (emitted.exitCode !== 0) throw new Error("Could not emit the SDK's declarations.");

// The emitted declarations still import "@bricole/protocol"; point them at the copies beside them.
for await (const path of new Glob("sdk/src/**/*.d.ts").scan(types)) {
  const file = join(types, path);
  const source = await Bun.file(file).text();
  const rewritten = source.replaceAll(
    /from "@bricole\/protocol(\/[\w/-]+)?"/g,
    (_, subpath: string | undefined) => {
      const target = join(types, "protocol/src", subpath ?? "/index");
      // A module specifier separates with "/", whatever the platform's paths use.
      const specifier = relative(dirname(file), target).replaceAll(sep, "/");
      return `from "${specifier.startsWith(".") ? specifier : `./${specifier}`}"`;
    },
  );
  if (/["']@bricole\//.test(rewritten))
    throw new Error(`${path} still imports a workspace package.`);
  await Bun.write(file, rewritten);
}

// Only Zod's types reach the declarations; no Zod reaches the JavaScript.
const zod = protocol.dependencies["zod"];
if (zod === undefined) throw new Error("Protocol no longer names its Zod version.");

// The manifest npm publishes. ./package.json, which points at src/, stays private.
const packed = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  license: pkg.license,
  repository: pkg.repository,
  publishConfig: pkg.publishConfig,
  type: "module",
  exports: Object.fromEntries(
    entries.map(({ key, name }) => [
      key,
      { types: `./types/sdk/src/${name}.d.ts`, default: `./${name}.js` },
    ]),
  ),
  dependencies: { zod },
  files: ["*.js", "types", "LICENSE", "README.md"],
};
await copyFile(join(root, "../../LICENSE"), join(dist, "LICENSE"));
await copyFile(join(root, "README.md"), join(dist, "README.md"));
await Bun.write(join(dist, "package.json"), `${JSON.stringify(packed, null, 2)}\n`);
console.log(`Built ${relative(process.cwd(), dist)} for ${pkg.name}@${pkg.version}.`);
