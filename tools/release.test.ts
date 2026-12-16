import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../packages/operator/src/release-identity";
import {
  checkCandidate,
  cleanHead,
  manifestProblems,
  parseTag,
  releases,
  staleCreator,
  verification,
} from "./release";

test("a tag names one release and its version", () => {
  expect(parseTag("host-v1.2.3")?.release.name).toBe("@bricole/operator");
  expect(parseTag("bricole-v0.1.0")?.release.name).toBe("@bricole/cli");
  expect(parseTag("create-bricole-v0.1.0")?.release.name).toBe("create-bricole");
  expect(parseTag("sdk-v0.1.0")?.version).toBe("0.1.0");
  for (const tag of ["operator-v0.1.0", "sdk-v0.1", "sdk-0.1.0", "@bricole/sdk@0.1.0"])
    expect(parseTag(tag)).toBeUndefined();
});

test("a packed manifest npm would refuse, or publish as something else, is named", () => {
  const sdk = releases.find((r) => r.name === "@bricole/sdk")!;
  const good = {
    name: "@bricole/sdk",
    version: "0.1.0",
    license: "MIT",
    repository: {},
    files: ["*.js"],
    publishConfig: { access: "public" },
  };
  expect(manifestProblems(JSON.stringify(good), sdk, "0.1.0")).toEqual([]);
  expect(manifestProblems(JSON.stringify({ ...good, private: false }), sdk, "0.1.0")).toEqual([]);
  const bad = {
    ...good,
    private: true,
    publishConfig: undefined,
    dependencies: { x: "workspace:*" },
  };
  expect(manifestProblems(JSON.stringify(bad), sdk, "0.2.0")).toEqual([
    "its version is 0.1.0, not 0.2.0",
    "it is marked private",
    "it names a workspace range",
    "it is scoped and its publishConfig.access is not public",
  ]);
});

test("every package needs its own tag on a clean HEAD, and supplied archives need the verified bytes for that commit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bricole-release-test-"));
  const run = (...args: string[]) => {
    const output = git(args, dir);
    if (output === undefined) throw new Error(`git ${args.join(" ")} failed`);
    return output;
  };
  const commit = () =>
    run(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "-qm",
      "release",
      "--allow-empty",
    );
  try {
    run("init", "-q");
    const version = "0.1.0";
    for (const release of releases) {
      for (const folder of [release.dir, ...release.with]) {
        await mkdir(join(dir, folder), { recursive: true });
        await Bun.write(
          join(dir, folder, "package.json"),
          JSON.stringify({ name: release.name, version }),
        );
      }
    }
    const catalog = join(dir, "templates/index.json");
    const template = join(dir, "templates/app/package.json");
    await Bun.write(catalog, JSON.stringify({ templates: [{ path: "app" }] }));
    await Bun.write(template, JSON.stringify({ devDependencies: { "@bricole/cli": "^0.1.0" } }));
    run("add", ".");
    commit();
    const archive = join(dir, "download.tgz");
    for (const release of releases) {
      const pack = async (content: string) => {
        const entries = {
          "package/package.json": JSON.stringify({
            name: release.name,
            version,
            license: "MIT",
            files: ["cli.js"],
            repository: {},
            publishConfig: { access: "public" },
          }),
          "package/cli.js": content,
        };
        await Bun.write(archive, await new Bun.Archive(entries, { compress: "gzip" }).bytes());
      };
      await pack("original");
      const tag = `${release.tag}-v${version}`;
      const head = cleanHead(dir);
      const check = (verified?: string[], published = false, at = head) =>
        checkCandidate({ release, version, tarball: archive, head: at, verified, published }, dir);
      expect(await check([], true)).toBeUndefined();
      await expect(check()).rejects.toThrow(`${tag} is not a tag on HEAD`);
      run("tag", tag);
      const receipt = await verification(tag, head, archive);
      await expect(check([])).rejects.toThrow("--verified");
      await expect(check([await verification(tag, "other", archive)])).rejects.toThrow(
        "--verified",
      );
      await expect(check([await verification("other", head, archive)])).rejects.toThrow(
        "--verified",
      );
      if (release.name === "@bricole/operator") {
        await expect(check([receipt])).rejects.toThrow("no release bundle");
      } else {
        expect(await check()).toBeDefined();
        expect(await check(["another receipt", receipt])).toBeDefined();
      }
      await pack("changed");
      await expect(check([receipt])).rejects.toThrow("--verified");
      commit();
      await expect(check(undefined, false, cleanHead(dir))).rejects.toThrow("not a tag on HEAD");
    }
    await Bun.write(join(dir, "templates/catalog.ts"), "// unshipped");
    run("add", "templates");
    commit();
    expect(await staleCreator(dir)).toBe(false);
    await Bun.write(template, JSON.stringify({ devDependencies: { "@bricole/cli": "^0.2.0" } }));
    expect(await staleCreator(dir)).toBe(true);
    run("add", "templates");
    commit();
    expect(await staleCreator(dir)).toBe(true);
    await Bun.write(join(dir, "packages/create/package.json"), '{"version":"0.1.1"}');
    expect(await staleCreator(dir)).toBe(false);
    run("add", "packages/create");
    commit();
    await Bun.write(join(dir, "packages/sdk/extra.ts"), "untracked");
    expect(() => cleanHead(dir)).toThrow("clean checkout");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
