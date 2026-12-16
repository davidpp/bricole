import { expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ancestorOfTarget,
  bundleEffects,
  changedSurfaces,
  oldestCompatible,
  recordHistory,
  releaseHistory,
  rollbackEffects,
  surfacesAt,
} from "./rollback";
import { git } from "../release-identity";

test("rollback stops at the most recent floor even if an older release matches again", () => {
  const history = ["host-v0.3.2", "host-v0.3.1", "host-v0.3.0", "host-v0.2.0", "host-v0.1.0"];
  expect(oldestCompatible(history[0]!, history, (tag) => tag !== "host-v0.2.0")).toBe(
    "host-v0.3.0",
  );
});

const manifestSource = (fields: string[]) =>
  `export const Manifest = z.strictObject({\n${fields.map((f) => `  ${f}: z.string(),\n`).join("")}});\n`;

test("changed surfaces are the files added, deleted or changed between two releases", () => {
  const from = {
    tag: "host-v1.0.0",
    files: { "a.ts": "1", "b.ts": "2", "c.ts": "3" },
  };
  const to = {
    tag: "host-v1.1.0",
    files: { "a.ts": "1", "b.ts": "9", "d.ts": "4" },
  };
  expect(changedSurfaces(from, to)).toEqual(["b.ts", "c.ts", "d.ts"]);
  expect(changedSurfaces(to, to)).toEqual([]);
});

/** A Git repository in a temp folder, where `change` commits one file and tags the commit. */
async function scratchRepo() {
  const dir = await mkdtemp(join(tmpdir(), "operator-rollback-"));
  function run(...args: string[]) {
    const output = git(args, dir);
    if (output === undefined) throw new Error(`git ${args[0]} failed`);
    return output;
  }
  async function commit(path: string, content: string, message: string) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
    run("add", path);
    run(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      message,
    );
  }
  async function change(path: string, tag: string, content = tag) {
    await commit(path, content, tag);
    run("tag", tag);
  }
  run("init", "-q");
  return { dir, run, commit, change };
}

test("rollback compares tagged checkout floors and commit ancestry", async () => {
  const { dir, run, change } = await scratchRepo();
  try {
    expect(run("rev-parse", "--show-toplevel")).toBe(await realpath(dir));
    await change("README.md", "host-v1.0.0");
    const older = run("rev-parse", "--short", "HEAD");
    for (const [index, path] of [
      "apps/identity/migrations/0002_new.sql",
      "apps/host/src/domain/manifest.ts",
      "packages/operator/src/generate.ts",
    ].entries()) {
      const from = `host-v1.${index}.0`;
      const target = `host-v1.${index + 1}.0`;
      await change(path, target);
      const effects = rollbackEffects(from, target, false, dir);
      expect(effects.at(-1)).toContain(`${target} (no earlier release verified)`);
      if (index === 0) expect(effects[0]).toContain(path);
      if (index === 1) expect(effects[1]).toContain("host validation sources changed");
      // What the packer records answers the same as the checkout, for every pair of releases.
      const history = {
        target: surfacesAt("HEAD", target, dir)!,
        releases: releaseHistory(dir),
      };
      for (const prior of ["host-v1.0.0", from])
        expect(bundleEffects(prior, history, target, false)).toEqual(
          rollbackEffects(prior, target, false, dir),
        );
      // A deployed tag the history lacks, such as a development build, stays unavailable.
      expect(bundleEffects("host-v1.0.0-2-gabcdef0", history, target, false)).toEqual([
        "Storage migration sources: installed revision unavailable.",
        "Manifest compatibility: installed revision unavailable.",
        `Oldest verified rollback target within Cloudflare's retention limits: ${target} (no earlier release verified).`,
      ]);
      expect(bundleEffects(from, undefined, target, false)).toEqual(
        bundleEffects(undefined, history, target, false),
      );
    }
    await change("packages/protocol/src/manifest.test.ts", "host-v1.3.1");
    expect(rollbackEffects("host-v1.0.0", "host-v1.3.1", false, dir).at(-1)).toEndWith(
      "host-v1.3.0.",
    );
    const history = {
      target: surfacesAt("HEAD", "host-v1.3.1", dir)!,
      releases: releaseHistory(dir),
    };
    expect(history.releases.map((release) => release.tag).slice(0, 2)).toEqual([
      "host-v1.3.1",
      "host-v1.3.0",
    ]);
    // A test beside a surface is not part of it.
    expect(Object.keys(history.target.files)).not.toContain(
      "packages/protocol/src/manifest.test.ts",
    );
    expect(bundleEffects("host-v1.3.0", history, "host-v1.3.1", false)).toEqual([
      "Storage migration sources: unchanged.",
      "Manifest compatibility: unchanged.",
      "Oldest verified rollback target within Cloudflare's retention limits: host-v1.3.0.",
    ]);
    // A new top-level manifest field is read from the recorded fields as from the source.
    await change("packages/protocol/src/manifest.ts", "host-v1.4.0", manifestSource(["name"]));
    await change(
      "packages/protocol/src/manifest.ts",
      "host-v1.5.0",
      manifestSource(["name", "icon"]),
    );
    const latest = {
      target: surfacesAt("HEAD", "host-v1.5.0", dir)!,
      releases: releaseHistory(dir),
    };
    expect(latest.target.manifestFields).toEqual(["name", "icon"]);
    const checkout = rollbackEffects("host-v1.4.0", "host-v1.5.0", false, dir);
    expect(checkout[1]).toContain("New top-level fields: icon.");
    expect(bundleEffects("host-v1.4.0", latest, "host-v1.5.0", false)).toEqual(checkout);
    const newer = run("rev-parse", "--short", "HEAD");
    expect(ancestorOfTarget(older, dir)).toBe(true);
    run("checkout", "--detach", older);
    expect(ancestorOfTarget(newer, dir)).toBe(false);
    expect(ancestorOfTarget("host-v9.9.9", dir)).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the report names every changed surface file, the shared migration runner included", async () => {
  const { dir, change } = await scratchRepo();
  try {
    await change("README.md", "host-v1.0.0");
    await change("apps/host/src/object/sqlite-migrations.ts", "host-v1.1.0");
    await change("apps/host/wrangler.jsonc", "host-v1.2.0");
    await change("apps/host/src/object/operations/create.ts", "host-v1.3.0");
    const effects = rollbackEffects("host-v1.0.0", "host-v1.3.0", false, dir);
    expect(effects).toEqual([
      "Storage migration sources: apps/host/src/object/sqlite-migrations.ts.",
      "Manifest compatibility: host validation sources changed (apps/host/src/object/operations/create.ts).",
      "Worker configuration sources: apps/host/wrangler.jsonc.",
      "Oldest verified rollback target within Cloudflare's retention limits: host-v1.3.0 (no earlier release verified).",
    ]);
    const history = {
      target: surfacesAt("HEAD", "host-v1.3.0", dir)!,
      releases: releaseHistory(dir),
    };
    expect(bundleEffects("host-v1.0.0", history, "host-v1.3.0", false)).toEqual(effects);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a tag whose tree cannot be read ends the history, and refuses the pack", async () => {
  const { dir, run, change } = await scratchRepo();
  const runner = "apps/host/src/object/sqlite-migrations.ts";
  try {
    // 1.2.0 reverts 1.1.0's change, so skipping 1.1.0 would pass 1.0.0 as a rollback target.
    await change(runner, "host-v1.0.0", "a");
    await change(runner, "host-v1.1.0", "b");
    await change(runner, "host-v1.2.0", "a");
    const tree = run("rev-parse", "host-v1.1.0^{tree}");
    await rm(join(dir, ".git/objects", tree.slice(0, 2), tree.slice(2)));
    expect(releaseHistory(dir).map((release) => release.tag)).toEqual(["host-v1.2.0"]);
    expect(rollbackEffects("host-v1.2.0", "host-v1.2.0", false, dir).at(-1)).toEndWith(
      "host-v1.2.0 (no earlier release verified).",
    );
    expect(() => releaseHistory(dir, "HEAD", true)).toThrow(
      "could not read the tree of host-v1.1.0",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the pack records surfaces at the identified commit, and refuses if HEAD moved", async () => {
  const { dir, run, commit, change } = await scratchRepo();
  try {
    await change("apps/identity/migrations/0001_init.sql", "host-v1.0.0");
    const head = run("rev-parse", "HEAD");
    const recorded = recordHistory(head, "host-v1.0.0", dir);
    expect(recorded.target.files).toEqual(surfacesAt("host-v1.0.0", "host-v1.0.0", dir)!.files);
    expect(recorded.releases.map((release) => release.tag)).toEqual(["host-v1.0.0"]);
    // An edit after the clean check, before the copy, would ship under this commit's digests.
    await writeFile(join(dir, "apps/identity/migrations/0001_init.sql"), "edited during the pack");
    expect(() => recordHistory(head, "host-v1.0.0", dir)).toThrow(
      "release sources changed during the pack",
    );
    await commit("apps/identity/migrations/0002_more.sql", "more", "moved");
    expect(() => recordHistory(head, "host-v1.0.0", dir)).toThrow("HEAD moved");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the installed lookup finds a release deployed under its -0-g describe form", async () => {
  const { dir, run, change } = await scratchRepo();
  try {
    await change("README.md", "host-v1.0.0");
    await change("apps/identity/migrations/0002_new.sql", "host-v1.1.0");
    const history = recordHistory(run("rev-parse", "HEAD"), "host-v1.1.0", dir);
    const live = `host-v1.0.0-0-g${run("rev-parse", "--short=7", "host-v1.0.0")}`;
    expect(bundleEffects(live, history, "host-v1.1.0", false)).toEqual(
      bundleEffects("host-v1.0.0", history, "host-v1.1.0", false),
    );
    expect(bundleEffects(live, history, "host-v1.1.0", false)[0]).toContain("0002_new.sql");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the installed lookup finds the target's own untagged build, as the checkout does", async () => {
  const { dir, run, commit, change } = await scratchRepo();
  try {
    await change("README.md", "host-v1.0.0");
    await commit("apps/identity/migrations/0002_new.sql", "new", "untagged");
    const build = `host-v1.0.0-1-g${run("rev-parse", "--short=7", "HEAD")}`;
    const history = recordHistory(run("rev-parse", "HEAD"), build, dir);
    const checkout = rollbackEffects(build, build, false, dir);
    expect(checkout[0]).toBe("Storage migration sources: unchanged.");
    expect(bundleEffects(build, history, build, false)).toEqual(checkout);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("surface paths are read raw, whatever core.quotePath says", async () => {
  const { dir, run, change } = await scratchRepo();
  try {
    const path = "apps/identity/migrations/0002_café.sql";
    await change(path, "host-v1.0.0");
    run("config", "core.quotePath", "true");
    const quoted = Object.keys(surfacesAt("HEAD", "host-v1.0.0", dir)!.files);
    run("config", "core.quotePath", "false");
    expect(quoted).toEqual([path]);
    expect(Object.keys(surfacesAt("HEAD", "host-v1.0.0", dir)!.files)).toEqual(quoted);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("host validators and protocol sources changed together keep their own labels", async () => {
  const { dir, run, commit, change } = await scratchRepo();
  try {
    await change("README.md", "host-v1.0.0");
    await commit("apps/host/src/domain/manifest.ts", "validator", "validator");
    await change("packages/protocol/src/manifest.ts", "host-v1.1.0", manifestSource(["name"]));
    const effects = rollbackEffects("host-v1.0.0", "host-v1.1.0", false, dir);
    expect(effects[1]).toBe(
      "Manifest compatibility: host validation sources changed (apps/host/src/domain/manifest.ts); protocol sources changed (packages/protocol/src/manifest.ts). New top-level fields: unknown. Treat changed validators as a floor.",
    );
    const history = recordHistory(run("rev-parse", "HEAD"), "host-v1.1.0", dir);
    expect(bundleEffects("host-v1.0.0", history, "host-v1.1.0", false)).toEqual(effects);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
