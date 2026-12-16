import { mkdir, copyFile, cp } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import review from "./review/bricole.json";
import website from "./release/bricole.json";

const target = process.argv[2];
if (target !== "review" && target !== "release") throw new Error("Expected review or release");
const root = join(import.meta.dir, target);
const manifest = target === "release" ? website : review;
const dist = join(root, "dist");
// The review build supplies its own setup guide, so it needs the public assets separately.
if (target === "review") await cp(join(root, "../public/assets"), join(dist, "assets"), { recursive: true });
const server = await Bun.build({
  entrypoints: [join(root, "server.ts")],
  target: "browser",
  format: "esm",
  minify: true,
});
if (!server.success) throw new AggregateError(server.logs, `Failed to build the ${target} server`);
await Bun.write(join(dist, manifest.server.main), server.outputs[0]!);
await mkdir(join(dist, "migrations"), { recursive: true });
for (const migration of manifest.migrations) {
  await copyFile(join(root, "..", migration), join(dist, migration));
}

// Pinned revisions serve the same document below /__bricole/revisions/<n>/.
// Its resources must resolve inside that revision, including URLs inside the stylesheet.
const entry = join(dist, manifest.entry);
const relativeAssets = new HTMLRewriter();
// Astro islands import their component and renderer by URL, so those are resources too.
for (const [selector, attribute] of [
  ["link[href]", "href"],
  ["script[src]", "src"],
  ["img[src]", "src"],
  ["a[href]", "href"],
  ["astro-island[component-url]", "component-url"],
  ["astro-island[renderer-url]", "renderer-url"],
]) {
  relativeAssets.on(selector, {
    element(element) {
      const value = element.getAttribute(attribute);
      if (value?.startsWith("/") && !value.startsWith("//")) element.setAttribute(attribute, "." + value);
    },
  });
}
await Bun.write(entry, await relativeAssets.transform(new Response(Bun.file(entry))).text());
for await (const file of new Bun.Glob("**/*.css").scan({ cwd: dist })) {
  const path = join(dist, file);
  const css = await Bun.file(path).text();
  await Bun.write(path, css.replaceAll("url(/assets/", "url(" + relative(dirname(file), "assets") + "/"));
}
