// `bun run build` runs `vite build`, which writes the page to dist/ (index.html and its hashed
// assets, with relative URLs from vite.config.ts's base "./"), and then this script, which adds the
// server module, the migrations bricole.json lists, SKILL.md and the build-time tool list, which the CLI reads
// into the manifest and does not publish as a file. dist/ is the folder bricole publishes
// with ./bricole.json.
import { cp } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const dist = join(root, "dist");
const config: { migrations: string[]; server: { main: string }; tools: string; skill: string } =
  await Bun.file(join(root, "bricole.json")).json();

// The server module: one ES module with Drizzle, the document model and the SDK bundled in.
const server = await Bun.build({
  entrypoints: [join(root, "src/server/index.ts")],
  target: "browser",
  format: "esm",
  minify: true,
  conditions: ["workerd", "worker", "browser"],
});
if (!server.success) throw new AggregateError(server.logs, "Could not bundle the server module.");
const [output] = server.outputs;
if (output === undefined) throw new Error("Bundling the server module wrote nothing.");
await Bun.write(join(dist, config.server.main), output);

for (const path of config.migrations) await cp(join(root, path), join(dist, path));
// The skill travels with the app: every document on this base serves it over its MCP.
await cp(join(root, config.skill), join(dist, config.skill));

// The build-time tool list: the built module's own tools/list, called with no bindings
// and no caller, as the platform's probe calls it. Each tool's _meta["bricole/action"] becomes the
// registry entry's action.
type ListedTool = {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: { "bricole/action"?: string };
};
const module: { default: { fetch(request: Request, env: object): Promise<Response> } } =
  await import(join(dist, config.server.main));
const listed = await module.default.fetch(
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
  `Built dist/ with the server module, ${registry.length} tools and ${config.migrations.length} migrations.`,
);
