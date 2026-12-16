import { defineConfig } from "vite";

// The host serves these assets and reads .vite/manifest.json to find fingerprinted files; there is no index.html.
// Three entries: the chrome around every artifact (src/chrome), and in src/admin the library and
// Connected agents (library.ts) and People (people.ts, with UI SDK). Each
// imports src/common and never the other (.fallowrc.json), and tools/shell-budget.ts holds each
// entry, with every chunk it loads, under packages/shell/size-budget.json.
export default defineConfig({
  build: {
    manifest: true,
    rolldownOptions: {
      // TanStack Router marks its modules "use client", a server-components hint this browser-only
      // bundle has no use for; the warning repeats for each module and buries the build's output.
      onwarn(warning, warn) {
        const useClient = /The semantics of the module level directive "use client" in /;
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && useClient.test(warning.message)) return;
        warn(warning);
      },
      input: {
        shell: "src/chrome/shell.ts",
        library: "src/admin/library.ts",
        people: "src/admin/people.ts",
      },
    },
  },
});
