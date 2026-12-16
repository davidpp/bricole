// `bun run pack [--out <dir>]`: builds @bricole/sdk and @bricole/cli and packs each one's dist/
// into a tarball an app outside this repository installs with `file:<tarball>`.
// Protocol is bundled into both and stays private. The tarballs land in dist/ by default, and their
// absolute paths are printed. Each file name ends in a hash of its contents, because the version
// stays the same between releases: a changed package gets a new path, so `bun add file:<new path>`
// cannot keep the old files the way a reinstall of the same path and version can.
//
// `bun run pack-check [<folder>...]`: proves each template folder, every official one by default,
// builds outside the repository on those tarballs alone. It packs both into a fresh temporary
// directory. An official template is scaffolded there as an author gets it, by create-bricole
// --packages from the checkout's committed templates, so the creator's copy and its package ranges
// are under test too. A folder named on the command line is copied without its installs and
// build, and its @bricole/sdk and @bricole/cli ranges pointed at the tarballs. Then it runs `bun install`, `bun run typecheck`, `bun test`,
// `bun run build`, and `bunx bricole` with no host or token set, which must resolve the installed
// CLI rather than the registry, and checks that bricole.json's $schema resolves into the installed
// @bricole/cli. It also checks what tsc and an install cannot see: that the packed
// manifests name no workspace and no source, that the installed files are the packed ones, that
// no Zod reaches the SDK's JavaScript, and that the SDK's types keep their brands rather than
// degrading to any. The temporary directory is removed whatever the outcome.
//
// Run with no folder, it also proves @bricole/operator installs a host with no checkout: it packs
// the operator (whose prepack builds the release bundle), installs the tarball in an empty folder
// that is its own Git repository, and runs `init`, `check` and `plan --new` there signed out of
// Cloudflare. check must dry-run the bundle, plan must stop at the sign-in, both must name the
// bundle's release, and no path may resolve into this repository.
import { cp, mkdir, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
  bundleProblems,
  readBundle,
  withoutGitVariables,
} from "../packages/operator/src/release-identity";

const root = join(import.meta.dir, "..");

/** The packages an app outside the repository installs. */
const packages = [
  // Loaded inside every app bundle, so its JavaScript must carry no Zod.
  { dir: "packages/sdk", inAppBundle: true },
  { dir: "packages/publish", inAppBundle: false },
] as const;

type Packed = { name: string; dir: string; tarball: string; inAppBundle: boolean };

/** Runs a command to completion; its output is shown only when it fails. */
async function run(
  command: string[],
  cwd: string,
  failure: string,
  env?: Record<string, string | undefined>,
): Promise<string> {
  const child = Bun.spawn(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    ...(env ? { env } : {}),
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`${failure}\n${stdout}${stderr}`.trimEnd());
  return stdout;
}

/** Builds each package and packs its dist/ into `out`. */
export async function pack(out: string): Promise<Packed[]> {
  await mkdir(out, { recursive: true });
  const packed: Packed[] = [];
  for (const { dir, inAppBundle } of packages) {
    const at = join(root, dir);
    await run(["bun", "run", "build"], at, `Building ${dir} failed.`);
    const { name }: { name: string } = await Bun.file(join(at, "dist/package.json")).json();
    // --quiet prints only the tarball's file name.
    const written = await run(
      ["bun", "pm", "pack", "--destination", out, "--quiet"],
      join(at, "dist"),
      `Packing ${dir} failed.`,
    );
    const packedAt = resolve(out, written.trim());
    if (!(await Bun.file(packedAt).exists()))
      throw new Error(`Packing ${dir} wrote no ${packedAt}.`);
    const hash = new Bun.CryptoHasher("sha256")
      .update(await Bun.file(packedAt).bytes())
      .digest("hex")
      .slice(0, 12);
    const tarball = packedAt.replace(/\.tgz$/, `-${hash}.tgz`);
    await rename(packedAt, tarball);
    packed.push({ name, dir: join(at, "dist"), tarball, inAppBundle });
  }
  return packed;
}

/** Every file under `dir`, relative to it. */
async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)));
}

/** What the packed and installed packages show that a build and a typecheck do not. */
async function installedProblems(app: string, packed: readonly Packed[]): Promise<string[]> {
  const problems: string[] = [];
  for (const { name, dir, inAppBundle } of packed) {
    const installed = join(app, "node_modules", name);
    const manifest = await Bun.file(join(installed, "package.json")).text();
    if (manifest.includes("workspace:"))
      problems.push(`${name}'s packed package.json names a workspace.`);
    if (/"\.\/src\//.test(manifest)) problems.push(`${name}'s packed package.json points at src/.`);
    const declared = Object.keys(
      (JSON.parse(manifest) as { dependencies?: Record<string, string> }).dependencies ?? {},
    );
    for (const file of await files(dir)) {
      const built = await Bun.file(join(dir, file)).bytes();
      const text = new TextDecoder().decode(built);
      const copy = Bun.file(join(installed, file));
      if (!(await copy.exists()) || !Buffer.from(built).equals(await copy.bytes()))
        problems.push(`${name}/${file} as installed is not the file just packed.`);
      if (inAppBundle && file.endsWith(".js") && /zod/i.test(text))
        problems.push(`${name}/${file} carries Zod into app bundles.`);
      // The app's own installs may happen to hold a package the declarations import (a template
      // may have Zod through shadcn), so each one must be declared, not merely resolvable there.
      if (file.endsWith(".d.ts"))
        for (const [, specifier] of text.matchAll(/from "([^."][^"]*)"/g))
          if (
            specifier !== undefined &&
            !declared.includes(specifier.replace(/^((@[^/]+\/)?[^/]+).*$/, "$1"))
          )
            problems.push(
              `${name}/${file} imports ${specifier}, which its package.json does not declare.`,
            );
    }
  }
  return problems;
}

/**
 * A program that compiles only if the SDK's types resolved: with Zod missing and skipLibCheck on,
 * Role and ArtifactId would be any and neither line below would be an error.
 */
const typeProbe = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      target: "ES2024",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      lib: ["ES2024", "DOM"],
      types: [],
    },
    include: ["probe.ts"],
  }),
  "probe.ts": [
    'import type { ArtifactId, Role } from "@bricole/sdk/server";',
    "// @ts-expect-error Role is the platform's roles, not any string.",
    'export const role: Role = "nobody";',
    "// @ts-expect-error ArtifactId is branded, so a bare string is not one.",
    'export const artifact: ArtifactId = "art_fictional";',
    "",
  ].join("\n"),
};

/** A folder to prove: an official template by its catalog name, or any folder by its path. */
type Target = { readonly folder: string; readonly template?: string };

/** Scaffolds or copies each target outside the repository and builds it on tarballs packed once. */
export async function check(targets: readonly Target[]): Promise<void> {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "bricole-pack-")));
  if (!relative(root, scratch).startsWith(`..${sep}`))
    throw new Error(`The temporary directory ${scratch} is inside the repository.`);
  try {
    const packed = await pack(join(scratch, "tarballs"));
    for (const target of targets) {
      const started = performance.now();
      await checkOne(target, join(scratch, "apps"), join(scratch, "tarballs"), packed);
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      console.log(
        `${relative(root, resolve(target.folder))} ${target.template === undefined ? "copied" : "created by create-bricole"}, installs, typechecks, tests and builds on the packed tarballs (${seconds}s).`,
      );
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** The official templates, from the catalog. */
async function officialTemplates(): Promise<Target[]> {
  const catalog: { templates: { name: string; path: string }[] } = await Bun.file(
    join(root, "templates/index.json"),
  ).json();
  return catalog.templates.map(({ name, path }) => ({
    folder: join(root, "templates", path),
    template: name,
  }));
}

async function checkOne(
  target: Target,
  apps: string,
  tarballs: string,
  packed: readonly Packed[],
): Promise<void> {
  const source = resolve(target.folder);
  const app = join(apps, basename(source));
  if (target.template !== undefined) {
    // Run from a checkout, the creator copies the committed templates, never the working tree.
    await run(
      [
        "bun",
        join(root, "packages/create/src/cli.ts"),
        app,
        "--template",
        target.template,
        "--packages",
        tarballs,
      ],
      root,
      `create-bricole could not scaffold the ${target.template} template.`,
    );
    const manifest: Record<string, Record<string, string> | undefined> = await Bun.file(
      join(app, "package.json"),
    ).json();
    for (const { name, tarball } of packed) {
      const range = manifest["dependencies"]?.[name] ?? manifest["devDependencies"]?.[name];
      if (range !== undefined && range !== `file:${tarball}`)
        throw new Error(`create-bricole wrote ${name}@${range}, not the packed tarball.`);
    }
  } else {
    await cp(source, app, {
      recursive: true,
      filter: (path) => !["node_modules", "dist", ".bricole"].includes(basename(path)),
    });
    const manifestFile = Bun.file(join(app, "package.json"));
    const manifest: Record<string, unknown> = await manifestFile.json();
    for (const field of ["dependencies", "devDependencies"]) {
      const dependencies = (manifest[field] ?? {}) as Record<string, string>;
      for (const [name, range] of Object.entries(dependencies)) {
        const tarball = packed.find((p) => p.name === name)?.tarball;
        if (tarball !== undefined) dependencies[name] = `file:${tarball}`;
        else if (range.startsWith("workspace:"))
          throw new Error(`${name} is a workspace package this does not pack.`);
      }
    }
    await Bun.write(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  }

  const step = (command: string[], env?: Record<string, string | undefined>) =>
    run(command, app, `\`${command.join(" ")}\` failed outside the repository.`, env);
  await step(["bun", "install"]);
  // An editor reads bricole.json's $schema from the project's own install of @bricole/cli.
  const config = Bun.file(join(app, "bricole.json"));
  const schema = (await config.exists())
    ? ((await config.json()) as { $schema?: unknown }).$schema
    : undefined;
  if (target.template !== undefined || schema !== undefined) {
    const at = typeof schema === "string" ? resolve(app, schema) : undefined;
    if (
      at === undefined ||
      !at.startsWith(join(app, "node_modules", "@bricole/cli", "schema") + sep) ||
      !(await Bun.file(at).exists())
    )
      throw new Error(
        `${basename(source)}/bricole.json's $schema does not resolve to the schema in @bricole/cli.`,
      );
  }
  await step(["bun", "run", "typecheck"]);
  await step(["bun", "test", "--pass-with-no-tests"]);
  await step(["bun", "run", "build"]);
  // As an author runs it: neither the host nor a token is set, and bunx must find the install.
  const bare = { ...process.env, BRICOLE_URL: undefined, BRICOLE_TOKEN: undefined };
  const version = await step(["bunx", "bricole", "--version"], bare);
  const { version: expected }: { version: string } = await Bun.file(
    join(root, "packages/publish/package.json"),
  ).json();
  if (version.trim() !== `bricole ${expected}`)
    throw new Error(`bunx bricole --version printed ${version.trim()}, not bricole ${expected}.`);
  const help = await step(["bunx", "bricole", "--help"], bare);
  // Run through bunx from the project's node_modules, it names itself as the reader typed it.
  if (!help.startsWith("Usage: bunx bricole <command>"))
    throw new Error("The installed bricole printed no usage.");
  // A token in the project's .env, which Bun loads on its own, is refused before any request, and a
  // value typed by mistake is never printed back.
  const marker = `pat_${"Fictional0".repeat(4)}abc`;
  await Bun.write(join(app, ".env"), `BRICOLE_URL=http://127.0.0.1:9\nBRICOLE_TOKEN=${marker}\n`);
  for (const [argv, code] of [
    [["call", "list_artifacts", "--relation", "owned", "--json"], "token-in-env-file"],
    [["pussh", "--token", marker, "--json"], "usage"],
  ] as const) {
    const child = Bun.spawn(["bunx", "bricole", ...argv], { cwd: app, env: bare, stdout: "pipe" });
    const [out, exit] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    const answer: { error?: { code?: string }; requests?: unknown[] } = JSON.parse(out);
    if (exit !== 2 || answer.error?.code !== code || out.includes(marker))
      throw new Error(
        `bunx bricole ${argv[0] === "call" ? argv.slice(0, 2).join(" ") : argv[0]} answered ${exit} ${answer.error?.code}, not 2 ${code}.`,
      );
  }
  await rm(join(app, ".env"));

  // Beside the app's own sources, so it resolves the SDK from the same node_modules.
  const probe = join(app, "pack-probe");
  for (const [file, text] of Object.entries(typeProbe)) await Bun.write(join(probe, file), text);
  await run(
    [join(app, "node_modules/.bin/tsc"), "-p", probe],
    probe,
    "The SDK's types did not resolve outside the repository.",
  );

  const problems = await installedProblems(app, packed);
  if (problems.length > 0) throw new Error(`${basename(source)}:\n  ${problems.join("\n  ")}`);
}

/** SHA-256 of each file under `dir`, by path relative to it. */
async function digests(dir: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const file of (await files(dir)).toSorted())
    found.set(
      file,
      new Bun.CryptoHasher("sha256").update(await Bun.file(join(dir, file)).bytes()).digest("hex"),
    );
  return found;
}

/** Packs @bricole/operator and runs it, installed from its tarball, outside the repository. */
async function checkOperator(): Promise<void> {
  const started = performance.now();
  const scratch = await realpath(await mkdtemp(join(tmpdir(), "bricole-pack-operator-")));
  if (!relative(root, scratch).startsWith(`..${sep}`))
    throw new Error(`The temporary directory ${scratch} is inside the repository.`);
  const at = join(root, "packages/operator");
  try {
    const out = join(scratch, "tarball");
    // The pack's own process is the one its prepack's lock names (src/bundle.ts).
    const packing = Bun.spawn(["bun", "pm", "pack", "--destination", out, "--quiet"], {
      cwd: at,
      stdout: "pipe",
      stderr: "pipe",
    });
    const [packOut, packErr, packCode] = await Promise.all([
      new Response(packing.stdout).text(),
      new Response(packing.stderr).text(),
      packing.exited,
    ]);
    if (packCode !== 0) throw new Error(`Packing packages/operator failed.\n${packOut}${packErr}`);
    const [packed] = (await readdir(out)).filter((file) => file.endsWith(".tgz"));
    if (packed === undefined) throw new Error("Packing packages/operator wrote no tarball.");
    const lock = Bun.file(join(at, ".release.lock"));
    if ((await lock.exists()) && Number((await lock.text()).trim()) === packing.pid)
      throw new Error("Packing left its lock and release/ behind; postpack keeps them.");

    // Its own repository, so a Git call that strays from the bundle answers with this one's HEAD.
    const app = join(scratch, "host");
    await mkdir(app);
    await Bun.write(join(app, "package.json"), '{ "name": "operator-check", "private": true }\n');
    const gitEnv: Record<string, string | undefined> = {
      ...withoutGitVariables(process.env),
      GIT_AUTHOR_NAME: "Pack check",
      GIT_COMMITTER_NAME: "Pack check",
    };
    const inApp = (command: string[], failure: string, env = gitEnv) =>
      run(command, app, failure, env);
    await inApp(["git", "init", "--quiet"], "git init failed.");
    await inApp(
      [
        "git",
        "-c",
        "user.email=pack@example.com",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "fictional",
      ],
      "git commit failed.",
    );
    await inApp(
      ["bun", "add", "--exact", `@bricole/operator@file:${join(out, packed)}`],
      "Installing the operator tarball failed.",
    );

    const installed = join(app, "node_modules/@bricole/operator");
    const release = join(installed, "release");
    const { version }: { version: string } = await Bun.file(join(at, "package.json")).json();
    // The release's own tag only when HEAD carries it and the bundle is HEAD's; else a development
    // build's describe tag: the same rule release:verify and release:publish apply.
    const problems = await bundleProblems(release, version, false, root);
    if (problems.length > 0)
      throw new Error(`The installed bundle does not match this checkout: ${problems.join("; ")}.`);
    const { manifest } = await readBundle(release);
    const bundled = Object.keys(manifest.files);
    for (const file of bundled) {
      const text = await Bun.file(join(release, file)).text();
      for (const path of [root, homedir()])
        if (text.includes(path)) throw new Error(`release/${file} names ${path}.`);
    }

    // Signed out by environment alone: a fresh home, and no Cloudflare credential.
    const home = join(scratch, "home");
    await mkdir(home);
    // Wrangler also takes CF_API_TOKEN and CF_API_KEY with CF_EMAIL, and WRANGLER_* settings can
    // point it at another configuration folder.
    const signedOut = {
      ...Object.fromEntries(
        Object.entries(gitEnv).filter(([name]) => !/^(?:CLOUDFLARE_|CF_|WRANGLER_)/.test(name)),
      ),
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
    };
    const before = await digests(installed);
    const operator = (args: string[]) =>
      Bun.spawn(["bunx", "bricole-operator", ...args], {
        cwd: app,
        env: signedOut,
        stdout: "pipe",
        stderr: "pipe",
      });
    const outcome = async (child: ReturnType<typeof operator>) => {
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { stdout, stderr, code };
    };
    const init = await outcome(operator(["init", "bricole.jsonc", "--sign-in", "email"]));
    if (init.code !== 0)
      throw new Error(`bricole-operator init failed:\n${init.stdout}${init.stderr}`);
    const checked = await outcome(operator(["check", "--config", "bricole.jsonc"]));
    const named = `Release: ${manifest.tag} (${manifest.commit}), the bundle in node_modules/@bricole/operator/release.`;
    if (checked.code !== 0 || !checked.stdout.includes(named))
      throw new Error(
        `bricole-operator check did not pass on the bundle:\n${checked.stdout}${checked.stderr}`,
      );
    const planned = await outcome(
      operator(["plan", "--new", "--json", "--config", "bricole.jsonc"]),
    );
    const report = JSON.parse(planned.stdout) as {
      verdict: string;
      target: { tag: string; commit: string } | null;
      reasons: string[];
      try: string | null;
    };
    if (
      planned.code !== 1 ||
      report.reasons.join() !== "Wrangler is signed out." ||
      report.try !== "bunx bricole-operator login" ||
      report.target?.tag !== manifest.tag ||
      report.target.commit !== manifest.commit
    )
      throw new Error(
        `bricole-operator plan --new did not stop at the sign-in:\n${planned.stdout}${planned.stderr}`,
      );

    // Unbundled, Wrangler uploads the bundle's own bytes: its dry run of the generated file writes
    // the same entry point.
    const generated = join(app, ".bricole-operator");
    const dryRun = join(scratch, "dry-run");
    await inApp(
      [
        join(app, "node_modules/.bin/wrangler"),
        "deploy",
        "--dry-run",
        "--config",
        join(generated, "bricole.json"),
        "--outdir",
        dryRun,
      ],
      "Wrangler's dry run of the generated host configuration failed.",
      signedOut,
    );
    const entry = "host/worker/worker.js";
    if (
      !Buffer.from(await Bun.file(join(dryRun, "worker.js")).bytes()).equals(
        await Bun.file(join(release, entry)).bytes(),
      )
    )
      throw new Error(`Wrangler's dry run did not upload ${entry} as bundled.`);

    const output = [init, checked, planned].map((o) => o.stdout + o.stderr).join("");
    const written = await Promise.all(
      (await files(generated)).map((file) => Bun.file(join(generated, file)).text()),
    );
    if ([output, ...written].some((text) => text.includes(root)))
      throw new Error(`The installed operator named a path in this repository (${root}).`);
    if ((await Bun.file(join(generated, ".gitignore")).text()) !== "*\n")
      throw new Error(".bricole-operator/ does not ignore itself.");
    const after = await digests(installed);
    if (JSON.stringify([...before]) !== JSON.stringify([...after]))
      throw new Error("Running the installed operator changed files inside its package.");
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(
      `@bricole/operator packed with ${manifest.tag} (${Object.keys(manifest.files).length} files), installed outside the repository; init, check on the bundle and plan --new stopping at the sign-in pass (${seconds}s).`,
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    options: { out: { type: "string" }, check: { type: "boolean" } },
    allowPositionals: true,
  });
  if (values.check === true && positionals.length > 0)
    await check(positionals.map((folder) => ({ folder })));
  else if (values.check === true) {
    await check(await officialTemplates());
    await checkOperator();
  } else {
    if (positionals.length > 0) throw new Error("bun run pack [--out <dir>]");
    for (const { tarball } of await pack(resolve(values.out ?? join(root, "dist"))))
      console.log(tarball);
  }
}
