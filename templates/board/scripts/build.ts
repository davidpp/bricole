// `bun run build`: writes dist/, the folder bricole publishes with ./bricole.json. It holds
// the page, its cover image, the server module, the migrations bricole.json lists and the build-time tool list,
// which the CLI reads into the manifest and does not publish as a file.
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const config: {
  migrations: string[];
  tools: string;
  server: { main: string };
  preview?: string;
} = await Bun.file(join(root, "bricole.json")).json();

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

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

async function bundle(entry: string, outfile: string, conditions: string[]) {
  const result = await Bun.build({
    entrypoints: [join(root, entry)],
    target: "browser",
    format: "esm",
    minify: true,
    conditions,
  });
  if (!result.success) throw new AggregateError(result.logs, `Could not bundle ${entry}.`);
  const [output] = result.outputs;
  if (output === undefined) throw new Error(`Bundling ${entry} wrote nothing.`);
  await Bun.write(join(dist, outfile), output);
}

await bundle("src/server/index.ts", config.server.main, ["workerd", "worker", "browser"]);
await bundle("src/browser/main.ts", "app.js", ["browser"]);
await cp(join(root, "src/browser/index.html"), join(dist, "index.html"));
await cp(join(root, "src/browser/style.css"), join(dist, "style.css"));
const cover = await coverName(config.preview);
if (cover !== undefined) await cp(join(root, cover), join(dist, cover));
for (const path of config.migrations) await cp(join(root, path), join(dist, path));

// The build-time tool list: the built module's own tools/list, called here with no
// bindings and no caller, as the platform's probe will call it once it runs. Each tool's
// _meta["bricole/action"] becomes the registry entry's action.
type ListedTool = {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: { "bricole/action"?: string };
};
const server: { default: { fetch(request: Request, env: object): Promise<Response> } } =
  await import(join(dist, config.server.main));
const listed = await server.default.fetch(
  new Request("http://build.invalid/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }),
  {},
);
const answer = (await listed.json()) as {
  result?: { tools: ListedTool[] };
  error?: { message: string };
};
if (answer.result === undefined)
  throw new Error(`tools/list failed: ${answer.error?.message ?? listed.status}`);
const registry = answer.result.tools.map(({ _meta, ...tool }) => ({
  ...tool,
  action: _meta?.["bricole/action"],
}));
await Bun.write(join(root, config.tools), `${JSON.stringify(registry, null, 2)}\n`);

console.log(
  `Built dist/ with ${registry.length} tools and ${config.migrations.length} migrations.`,
);
