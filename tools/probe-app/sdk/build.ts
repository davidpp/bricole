// Bundles the SDK probe app's server, the official MCP SDK included, into dist/ for bricole.
const built = await Bun.build({
  entrypoints: [new URL("src/server.js", import.meta.url).pathname],
  outdir: new URL("dist/server", import.meta.url).pathname,
  naming: "index.js",
  target: "browser",
  format: "esm",
});
if (!built.success) {
  for (const log of built.logs) console.error(log);
  process.exit(1);
}
console.log(`built dist/server/index.js (${built.outputs[0]?.size ?? 0} bytes)`);
