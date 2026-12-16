// `bun run cover`: draws the default cover, the picture the artifact grid shows for this app, from
// <page> into <out> at 1200×750 (16:10), in the light scheme. It serves the page's folder on a
// loopback port, so root-relative links such as Vite's /assets/… resolve as they do when published,
// and runs a Chrome already on this machine, headless with a throwaway profile; it adds no
// dependency: set CHROME to its binary when it is not in the usual place. A `<!-- built styles -->`
// comment in the page becomes a link to each stylesheet the build wrote under dist/assets/. A
// request for a file that is not there fails the run, and <out> is replaced only once Chrome has
// written the new picture. Builds never run this; the image is committed, and an agent replaces it
// with a capture of the real artifact, as SKILL.md says.
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

const root = join(import.meta.dir, "..");
const [page, out] = process.argv.slice(2);
if (page === undefined || out === undefined)
  throw new Error("Usage: bun scripts/cover.ts <page> <out.png>");

const chrome = [
  process.env["CHROME"],
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  Bun.which("google-chrome"),
  Bun.which("chromium"),
].find((path): path is string => typeof path === "string" && existsSync(path));
if (chrome === undefined)
  throw new Error("No Chrome found. Set CHROME to a Chrome or Chromium binary.");

const source = resolve(root, page);
const folder = dirname(source);
const assets = join(root, "dist/assets");
const styles = (await readdir(assets).catch(() => []))
  .filter((name) => name.endsWith(".css"))
  .map((name) => `<link rel="stylesheet" href="${relative(folder, join(assets, name))}">`)
  .join("");
const html = (await Bun.file(source).text()).replace("<!-- built styles -->", styles);

const missing: string[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    if (path === `/${basename(source)}`)
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
    const file = resolve(folder, `.${path}`);
    if ((file === folder || file.startsWith(folder + sep)) && (await Bun.file(file).exists()))
      return new Response(Bun.file(file));
    // The host answers /__bricole/ for the SDK on a published artifact; here the page renders without it.
    if (path !== "/favicon.ico" && !path.startsWith("/__bricole/")) missing.push(path);
    return new Response("Not found", { status: 404 });
  },
});

const target = resolve(root, out);
const work = await mkdtemp(join(tmpdir(), "cover-"));
// Beside the target, so the final rename stays on one file system.
const fresh = `${target}.${process.pid}.tmp.png`;
try {
  const run = Bun.spawn(
    [
      chrome,
      "--headless=new",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--window-size=1200,750",
      "--blink-settings=preferredColorScheme=1",
      "--no-first-run",
      // Lets fonts and stylesheets finish loading before the picture is taken.
      "--virtual-time-budget=5000",
      `--user-data-dir=${join(work, "profile")}`,
      `--screenshot=${fresh}`,
      `http://127.0.0.1:${server.port}/${basename(source)}`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const exitCode = await run.exited;
  if (exitCode !== 0 || !(await Bun.file(fresh).exists()))
    throw new Error(`Chrome did not draw ${page}.\n${await new Response(run.stderr).text()}`);
  if (missing.length > 0)
    throw new Error(`${page} asked for files that are not there: ${missing.join(", ")}.`);
  await rename(fresh, target);
  console.log(`${out}  ${Bun.file(target).size} bytes`);
} finally {
  await server.stop(true);
  await rm(fresh, { force: true });
  await rm(work, { recursive: true, force: true });
}
