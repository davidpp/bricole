// `bun run build`: brief.md to dist/index.html, one self-contained page. The page's
// script, with the SDK's browser entry and its annotator, is bundled into one inline module, and
// style.css is inlined, so the page is one file. Beside it goes the cover the artifact grid shows,
// and the two still publish in one request. The output depends only on the sources, so an
// unchanged brief rebuilds to the same digest.
import { copyFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { render } from "./render";

const root = join(import.meta.dir, "..");
const out = join(root, "dist");

/** Text for an HTML element or a double-quoted attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * Script text that cannot end its own element early. `</script` would close it and `<!--` would
 * change how the parser reads the rest; written `<\/script` and `<\!--` they mean the same in
 * JavaScript strings, templates and regular expressions, where a minified bundle can hold them.
 */
export function inlineScript(code: string): string {
  return code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

export function page(parts: { title: string; css: string; body: string; script: string }): string {
  if (/<\/style/i.test(parts.css)) throw new Error("style.css may not contain </style.");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(parts.title)}</title>
<style>
${parts.css}</style>
</head>
<body>
<main class="brief">
${parts.body}
</main>
<script type="module">${inlineScript(parts.script)}</script>
</body>
</html>
`;
}

async function bundle(): Promise<string> {
  const result = await Bun.build({
    entrypoints: [join(root, "src/main.ts")],
    target: "browser",
    format: "esm",
    minify: true,
  });
  const [output] = result.outputs;
  if (!result.success || output === undefined || result.outputs.length !== 1)
    throw new AggregateError(result.logs, "The page script did not bundle to one file.");
  return (await output.text()).trimEnd();
}

/**
 * The cover's file name: the one bricole.json names as `preview`, or else the first preview image
 * beside it. The source sits at the template's root and lands under the same name in dist/.
 */
async function coverName(named: string | undefined): Promise<string | undefined> {
  if (named !== undefined) {
    if (!(await Bun.file(join(root, named)).exists()))
      throw new Error(`bricole.json names ${named} as the cover, and there is no such file.`);
    return named;
  }
  for (const name of ["preview.png", "preview.jpg", "preview.jpeg", "preview.webp"])
    if (await Bun.file(join(root, name)).exists()) return name;
  return undefined;
}

if (import.meta.main) {
  const markdown = await Bun.file(join(root, "brief.md")).text();
  const { html, title } = render(markdown, "Brief");
  const index = page({
    title: title ?? "Brief",
    css: await Bun.file(join(root, "style.css")).text(),
    body: html,
    script: await bundle(),
  });
  // A stale file left in dist/ would be published with the next revision.
  await rm(out, { recursive: true, force: true });
  await mkdir(out);
  const bytes = new TextEncoder().encode(index);
  await Bun.write(join(out, "index.html"), bytes);
  const config: { preview?: string } = await Bun.file(join(root, "bricole.json")).json();
  const cover = await coverName(config.preview);
  if (cover !== undefined) await copyFile(join(root, cover), join(out, cover));
  const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  console.log(`dist/index.html  ${bytes.length} bytes  sha256:${digest}  "${title ?? "Brief"}"`);
}
