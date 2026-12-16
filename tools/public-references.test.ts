import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

test("the public references check reports private references, code citing documentation and any cited decision record", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "public-references-"));
  // Hooks export the caller's Git index. Only the temporary repository belongs to this test.
  const options = {
    cwd,
    env: { PATH: process.env["PATH"], GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
  };
  const tracker = ["JPAT", 1].join("-");
  const maintainer = ["Da", "vid"].join("");
  const adr = ["AD", "R"].join("");
  const cited = `${adr} 0007`;
  const check = () =>
    Bun.spawnSync([process.execPath, join(import.meta.dir, "public-references.ts")], options);
  try {
    expect(Bun.spawnSync(["git", "init", "--quiet"], options).exitCode).toBe(0);
    const trackerOnly = [
      ".impeccable/config.json",
      "config/stylelint.config.mjs",
      "notes.md",
      "plugins/LICENSE",
      "packages/example/dist/out.js",
      "tools/node_modules/example/index.js",
      "apps/host/.impeccable/notes.ts",
    ];
    for (const path of [
      ...trackerOnly,
      "apps/example.ts",
      "apps/host/migrations/0001-example.ts",
      ".github/workflows/ci.yml",
      "tools/reference.ts",
      "sites/notes.md",
      "sites/manual/manual-evidence.json",
      "sites/manual/notes-evidence.json",
      "packages/create/src/closing.ts",
      "wiki/notes.md",
    ]) {
      await mkdir(dirname(join(cwd, path)), { recursive: true });
      await Bun.write(join(cwd, path), tracker);
    }
    expect(Bun.spawnSync(["git", "add", "-f", "."], options).exitCode).toBe(0);
    await Bun.write(join(cwd, "tools/untracked.ts"), `${tracker} ${cited}`);
    await Bun.write(
      join(cwd, "apps/example.ts"),
      [
        `// ${cited}`,
        `// ${tracker}`,
        `// ${maintainer}`,
        "// see wiki/architecture.md",
        "// as ../wiki/engineering.md says",
        "// as /wiki/development.md says",
        "// https://github.com/example/bricole/blob/main/wiki/engineering.md",
        "// the host's button (DESIGN.md)",
        "// as apps/host/.impeccable/surfaces/admin.md draws it",
        // The word alone is no citation, even when its number wraps onto the next line.
        `// as the ${adr}`,
        "",
      ].join("\n"),
    );
    // The manual's evidence record maps pages to code, so it names both; no other file does.
    const record = `{"wiki/architecture.md": {"README.md": "x"}}\n`;
    await Bun.write(join(cwd, "sites/manual/manual-evidence.json"), record);
    await Bun.write(join(cwd, "sites/manual/notes-evidence.json"), record);
    // A generated project's own AGENTS.md is data.
    await Bun.write(join(cwd, "packages/create/src/closing.ts"), `const file = "AGENTS.md";\n`);
    // Applied migrations get no exemption: their comments may change, their statements may not.
    await Bun.write(join(cwd, "apps/host/migrations/0001-example.ts"), `-- ${cited}\n`);
    await Bun.write(join(cwd, ".github/workflows/ci.yml"), `# ${cited}\n`);
    // A tool that writes a page names its path as data.
    await Bun.write(join(cwd, "tools/reference.ts"), `const page = "wiki/http-operations.md";\n`);
    // Decision records live outside the repository, so documentation neither cites nor links one.
    await Bun.write(join(cwd, "sites/notes.md"), `${adr}s 0007 and 0009\n`);
    await Bun.write(
      join(cwd, "wiki/notes.md"),
      `Fine.\n[the old record](decisions/0008-old.md)\n${["Pat", "ente"].join("")} hosts it.\n`,
    );
    const rejected = check();
    expect(rejected.exitCode).toBe(1);
    expect(
      rejected.stderr
        .toString()
        .trim()
        .split("\n")
        .map((line) => line.split(" ")[0])
        .toSorted(),
    ).toEqual(
      [
        ...trackerOnly.map((path) => `${path}:1`),
        ".github/workflows/ci.yml:1",
        "apps/example.ts:1",
        "apps/example.ts:2",
        "apps/example.ts:3",
        "apps/example.ts:4",
        "apps/example.ts:5",
        "apps/example.ts:6",
        "apps/example.ts:7",
        "apps/example.ts:8",
        "apps/example.ts:9",
        "apps/host/migrations/0001-example.ts:1",
        // Both the wiki page and the document it maps.
        "sites/manual/notes-evidence.json:1",
        "sites/manual/notes-evidence.json:1",
        "sites/notes.md:1",
        "wiki/notes.md:2",
        "wiki/notes.md:3",
      ].toSorted(),
    );
    expect(rejected.stderr.toString()).toContain(
      "apps/example.ts:4 points at the wiki. State the reason in the comment",
    );
    expect(rejected.stderr.toString()).toContain(
      "apps/example.ts:8 cites a repository document. State the reason in the comment",
    );
    await Bun.write(
      join(cwd, "apps/example.ts"),
      `// X${tracker}, ${maintainer}son, X${cited}, en.wikipedia.org/wiki/Example\n`,
    );
    for (const path of trackerOnly) await Bun.write(join(cwd, path), maintainer);
    await Bun.write(join(cwd, "sites/manual/notes-evidence.json"), "{}\n");
    await Bun.write(join(cwd, "apps/host/migrations/0001-example.ts"), "-- the reason itself\n");
    await Bun.write(join(cwd, ".github/workflows/ci.yml"), "# the reason itself\n");
    await Bun.write(join(cwd, "sites/notes.md"), "The architecture page states the rule.\n");
    await Bun.write(join(cwd, "wiki/notes.md"), "Fine.\n");
    const accepted = check();
    expect(accepted.stderr.toString()).toBe("");
    expect(accepted.exitCode).toBe(0);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
