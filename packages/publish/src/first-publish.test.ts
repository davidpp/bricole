// A folder's first publish, run as a reader runs it: each usual mistake (no --title, no
// bricole.json, no entry) is answered in one refusal, and two at once are named together. Every
// refusal here stops before the host is reached, so the host's address is never contacted.
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedHome } from "./isolated-home";

const isolated = await isolatedHome();
afterAll(isolated.remove);

const env = { BRICOLE_URL: "https://bricole.example.invalid", BRICOLE_TOKEN: "pat_fictional0000" };
const page = "<!doctype html><title>Field station</title>";

/** Runs bricole in a folder holding `files`, by path, and nothing else. */
async function publishIn(files: Record<string, string>, ...args: string[]) {
  const folder = await mkdtemp(join(tmpdir(), "bricole-first-"));
  try {
    for (const [path, text] of Object.entries(files)) await Bun.write(join(folder, path), text);
    const child = Bun.spawn(["bun", join(import.meta.dir, "cli.ts"), "publish", ...args], {
      cwd: folder,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...isolated.env, ...env },
    });
    const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    return { stderr, code };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** A folder that is its own build: one page, and bricole.json when given. */
const site = (config?: unknown) => ({
  "index.html": page,
  ...(config === undefined ? {} : { "bricole.json": JSON.stringify(config) }),
});

const noFile =
  'There is no bricole.json in this folder: write one here, such as {"entry": "index.html"} for a page served at /, or name another file with --config.';
const noEntry =
  'bricole.json has one fault: entry: missing; name the page served at /, such as "index.html", or set server.';
const noTitle = "A new artifact needs a title: pass it with --title.";
const help = "Try: bunx bricole publish --help\n";

test("each first-publish mistake alone is one sentence and a Try line that runs", async () => {
  expect(await publishIn(site({ entry: "index.html" }), ".")).toEqual({
    stderr: `${noTitle}\n${help}`,
    code: 2,
  });
  expect(await publishIn(site(), ".", "--title", "Field station")).toEqual({
    stderr: `${noFile}\n${help}`,
    code: 2,
  });
  expect(await publishIn(site({}), ".", "--title", "Field station")).toEqual({
    stderr: `${noEntry}\n${help}`,
    code: 2,
  });
});

test("a first publish with two mistakes at once names both", async () => {
  expect(await publishIn(site(), ".")).toEqual({
    stderr: `${noFile} ${noTitle}\n${help}`,
    code: 2,
  });
  expect(await publishIn(site({}), ".")).toEqual({
    stderr: `${noEntry} ${noTitle}\n${help}`,
    code: 2,
  });
  expect(await publishIn(site({}), ".", "--new")).toEqual({
    stderr: `${noEntry} ${noTitle}\n${help}`,
    code: 2,
  });
});

test("a missing title is still a usage error, exit 2, when the build is missing too", async () => {
  expect(await publishIn(site({ entry: "index.html" }))).toEqual({
    stderr: `${noTitle}\n${help}`,
    code: 2,
  });
});

test("with no dist/, the Try line builds only where a build script exists, else it is the help", async () => {
  const noDist =
    "There is no dist/ folder to publish: build the project first, or name the folder that holds the build, such as . for this one.";
  expect(await publishIn(site({ entry: "index.html" }), "--title", "Field station")).toEqual({
    stderr: `${noDist}\n${help}`,
    code: 1,
  });
  const project = {
    ...site({ entry: "index.html" }),
    "package.json": JSON.stringify({ scripts: { build: "vite build" } }),
  };
  expect(await publishIn(project, "--title", "Field station")).toEqual({
    stderr: `${noDist}\nTry: bun run build\n`,
    code: 1,
  });
});

test("a missing tool list offers the build only where a build script exists", async () => {
  const config = {
    server: { main: "index.html", compatibilityDate: "2026-11-18" },
    mcp: true,
    tools: "tools.json",
  };
  const missing =
    "bricole.json names tools.json as its tool list, and there is no such file. Build the project first.";
  expect(await publishIn(site(config), ".", "--title", "Field station")).toEqual({
    stderr: `${missing}\n${help}`,
    code: 1,
  });
  const project = {
    ...site(config),
    "package.json": JSON.stringify({ scripts: { build: "vite build" } }),
  };
  expect(await publishIn(project, ".", "--title", "Field station")).toEqual({
    stderr: `${missing}\nTry: bun run build\n`,
    code: 1,
  });
});
