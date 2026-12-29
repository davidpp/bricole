# create-bricole

## 0.2.2

### Patch Changes

- New projects use the updated templates and their package versions.

## 0.2.1

### Patch Changes

- 5d02c96: MCP and `bricole call` now share explicit tool names, argument guidance and compact artifact inspection. Previous tool names still work, but inspection returns callable names instead of HTTP operation details. Unknown top-level arguments are rejected before a change can take effect.

## 0.2.0

### Minor Changes

- 93d2f3c: Use `--template blank` to start a React app with TypeScript, Vite and passage comments. Edit `src/App.tsx` to build your view. The `starter` template remains available for a working full-stack example.
- 93d2f3c: Use `--template docs` for new briefs and shared documents. The standalone Brief template has left the catalog. Existing Brief projects still build and publish as before. To recreate the original scaffold, run `bun create bricole@0.1.4 field-notes --template brief`.

### Patch Changes

- 93d2f3c: Docs now appears among the first templates in the catalog. In a new Docs project, select text and choose Comment to start a discussion on that passage. Ask agent remains a separate action.
- 93d2f3c: Use `bun create bricole@latest` to get the current templates even when Bun has cached an older creator. Existing projects keep using their installed CLI and SDK.
- 93d2f3c: The creator’s suggested commands now use its exact version so a retry reads the same catalog even when Bun has another release cached.
- 93d2f3c: Include the shadcn/ui copyright notice in the App starter’s MIT license.
- 93d2f3c: Update the full-stack Starter's TanStack Query, TanStack Router and Vite React plugin dependencies. Its guide now covers trying the example, upgrading the SDK and CLI, and safely retrying a connected publish.

## 0.1.4

### Patch Changes

- c5e8b0d: New projects install the author CLI from `@bricole/cli`. The command stays `bunx bricole`. If `create-bricole@0.1.3` generated your project, rename the `bricole` key in `devDependencies` to `@bricole/cli`, set `$schema` in `bricole.json` to `./node_modules/@bricole/cli/schema/bricole-1.json`, then run `bun install`.
- 133b963: The collaborative document template shows how to publish one document and share editor updates across documents using your existing CLI sign-in.

## 0.1.3

### Patch Changes

- 015b9f2: Each author package now includes a README with setup instructions and guidance for updating an existing project.
- d244a9a: The creator lists login before the first publish. The template guides start with a browser sign-in and explain how to publish from a connected agent or an unattended job. New projects install the SDK and CLI directly from npm.

## 0.1.2

### Patch Changes

- 223b261: The closing message and the `AGENTS.md` a new project gets name `bunx bricole login` for a person, and an agent token in `BRICOLE_TOKEN` for a run with no person to sign in, where they named only the agent token.
- 11a7437: `bricole-operator` and `create-bricole` mask a Bricole sign-in token, `act_…:…:…`, as `bricole` does, wherever a message would quote a typed value; a bare `act_` ID stays visible.

## 0.1.1

### Patch Changes

- d68d1de: `bricole-operator` and `create-bricole` mask a typed value as `bricole` does, reading each argument whole, spaces included. A URL's user and password are removed up to the last `@` before its host, so no part of a password holding an `@` or a space is printed, a query or fragment is removed to the end of the argument, and an argument holding a `pat_` or `ppc_` anywhere, as in `xpat_…` or a folder named `compat_mode`, or a run of 40 or more letters, digits, `_` or `-`, is shown as `(hidden)`. Masking reads the value as typed, not as a path resolves it: `bricole-operator` refuses an operator file, `init` file or `--diff` file that masking would change, and `create-bricole` refuses a folder name holding a token's prefix, a URL's user, password, query or fragment, or a control character, with exit 2, before reading the catalog or the packages or creating anything, so no line after a creation hides the folder it names. The refusal shows the path with the part at fault as `(hidden)`, says what it holds, and says what to do: `--config compat_layer/bricole.jsonc` is refused as `--config (hidden)/bricole.jsonc is not used: the folder shown as (hidden) holds the prefix of a Bricole token, so no message may print its name; rename that folder, or run from inside it and name the file from there.` No error or recovery command prints the hidden-value marker; a command that would repeat a hidden value is left out, in `plan --json` too.

  A mistyped command, option or value is never corrected into a command that writes. The sentence still names the nearest name; the `Try:` line is the corrected command only when it reads (`check`, `plan`, `help`, `admin actor list` and `admin connections` in `bricole-operator`, `--list` in `create-bricole`), and that command's `--help` otherwise, so `deploy`, `init`, `admin revoke`, a role, a sign-in or a creation is never offered from a typo. The nearest name follows `bricole`'s rule, ignoring letter case: a prefix of two or more letters is enough (`bricole-operator ch` suggests `check`), more edits are allowed in a longer name, an option is compared without its dashes, and `DEPLOY`, `--LIST` and `-V` find `deploy`, `--list` and `-v`. `bricole` uses the same rule, so its uppercase typos get their suggestion too: `PUBLISH` suggests `publish` and `--TITEL` suggests `--title`.

  `bricole` reads a typed value whole the same way, so no part of a password or query holding a space, or of a token-shaped run inside a URL's query, is printed. In all three CLIs an unknown option's name ends at its `=` only when what comes before is a plain option name; a word such as `--https://user:password=x@host` is masked whole and offered no correction, so a URL's userinfo is never cut at its `=` and printed.

## 0.1.0

- First public release. `bun create bricole my-app` starts a project from one of the official templates; `--list` names them.
