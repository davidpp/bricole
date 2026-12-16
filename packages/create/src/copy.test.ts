import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claim,
  copyFolder,
  packageName,
  standAlone,
  targetState,
  withProvenance,
  writeGitignore,
  writeProvenance,
} from "./copy";

async function inTemp(use: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "create-bricole-"));
  try {
    await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const copiedFrom = {
  repository: "https://example.com/owner/repo.git",
  ref: "main",
  commit: "0123456789abcdef0123456789abcdef01234567",
};

test("provenance is added after the manifest's own keys, which keep their order", () => {
  const text = withProvenance(
    '{"name":"alpha","provenance":{"note":"internal"},"version":"0.1.0"}',
    copiedFrom,
  );
  expect(Object.keys(JSON.parse(text))).toEqual(["name", "version", "copiedFrom"]);
  expect(JSON.parse(text).copiedFrom).toEqual(copiedFrom);
  expect(text.endsWith("}\n")).toBe(true);
});

test("copying again replaces copiedFrom rather than nesting it", () => {
  const once = withProvenance('{"name":"alpha"}', { ...copiedFrom, ref: "old" });
  expect(JSON.parse(withProvenance(once, copiedFrom)).copiedFrom).toEqual(copiedFrom);
});

test("the provenance write lands in the copied template.json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "create-bricole-"));
  try {
    const path = join(dir, "template.json");
    await Bun.write(path, '{\n  "name": "alpha"\n}\n');
    await writeProvenance(path, copiedFrom);
    expect(await Bun.file(path).json()).toEqual({ name: "alpha", copiedFrom });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a template.json that is not an object is refused", () => {
  expect(() => withProvenance("[]", copiedFrom)).toThrow("not an object");
});

test("the copy is named after its folder; packed tarballs replace their ranges, others stay", () => {
  const template = {
    name: "@fictional/template-alpha",
    private: true,
    dependencies: { "@fictional/sdk": "^0.1.0", other: "^1.0.0" },
    devDependencies: { "fictional-cli": "workspace:*" },
  };
  const tarballs = new Map([
    ["@fictional/sdk", "/packed/fictional-sdk-0.1.0.tgz"],
    ["fictional-cli", "/packed/fictional-cli-0.1.0.tgz"],
  ]);
  expect(standAlone(template, "field-station", tarballs)).toEqual({
    name: "field-station",
    private: true,
    dependencies: { "@fictional/sdk": "file:/packed/fictional-sdk-0.1.0.tgz", other: "^1.0.0" },
    devDependencies: { "fictional-cli": "file:/packed/fictional-cli-0.1.0.tgz" },
  });
  expect(standAlone(template, "field-station", new Map())["dependencies"]).toEqual(
    template.dependencies,
  );
});

test("a folder name becomes a package name npm accepts", () => {
  expect(packageName("field-station")).toBe("field-station");
  expect(packageName("My App!")).toBe("my-app");
  expect(packageName(".hidden_notes")).toBe("hidden_notes");
  expect(packageName("!!!")).toBe("app");
});

test("a claimed folder is created, or found empty; one filled meanwhile, or a file, is taken", () =>
  inTemp(async (dir) => {
    expect(await targetState(join(dir, "new/nested"))).toBe("free");
    expect(await claim(join(dir, "new/nested"))).toBe(true);
    expect(await readdir(join(dir, "new/nested"))).toEqual([]);
    expect(await claim(join(dir, "new/nested"))).toBe(false);
    await Bun.write(join(dir, "new/nested/note.txt"), "fictional");
    expect(await claim(join(dir, "new/nested"))).toBe("taken");
    expect(await targetState(join(dir, "new/nested/note.txt"))).toBe("taken");
  }));

test("a copy overwrites nothing that appears in the target after the claim", () =>
  inTemp(async (dir) => {
    await Bun.write(join(dir, "from/template.json"), "{}");
    await Bun.write(join(dir, "to/template.json"), '{"theirs":true}');
    await expect(copyFolder(join(dir, "from"), join(dir, "to"))).rejects.toThrow();
    expect(await Bun.file(join(dir, "to/template.json")).json()).toEqual({ theirs: true });
  }));

test("a symbolic link in the template, or as its template.json, is refused", () =>
  inTemp(async (dir) => {
    await Bun.write(join(dir, "outside.json"), "{}");
    await mkdir(join(dir, "from/nested"), { recursive: true });
    await symlink(join(dir, "outside.json"), join(dir, "from/nested/template.json"));
    await mkdir(join(dir, "to"));
    await expect(copyFolder(join(dir, "from"), join(dir, "to"))).rejects.toThrow("symbolic link");
    await expect(
      writeProvenance(join(dir, "from/nested/template.json"), copiedFrom),
    ).rejects.toThrow("symbolic link");
    expect(await Bun.file(join(dir, "outside.json")).text()).toBe("{}");
  }));

test("merged ignore rules keep template exclusions and track the artifact link", () =>
  inTemp(async (dir) => {
    await Bun.write(join(dir, ".gitignore"), "local.txt\n.bricole/");
    await writeGitignore(dir);
    for (const path of ["local.txt", ".bricole/artifact.json", "dist/output"]) {
      await Bun.write(join(dir, path), "fictional");
    }
    // Commit hooks export Git variables pointing at the caller's index and worktree.
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", ...args], {
        cwd: dir,
        env: { PATH: process.env["PATH"] },
      });
      expect(result.exitCode).toBe(0);
      return result.stdout.toString().trim();
    };
    git("init", "-q");
    expect(git("ls-files", "--others", "--exclude-standard").split("\n")).toEqual([
      ".bricole/artifact.json",
      ".gitignore",
    ]);
  }));
