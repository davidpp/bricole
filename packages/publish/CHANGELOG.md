# @bricole/cli

## 0.6.0

### Minor Changes

- 3fd4b18: Upload files larger than one request in parts. An operator sets `limits.publish.largeFileBytes` to allow them; the default, 0, keeps today's limit. `bricole publish` sends such files in parts and continues from what the host already holds. Stored files answer byte ranges, and large ones are streamed.

## 0.5.0

### Minor Changes

- 5d02c96: MCP and `bricole call` now share explicit tool names, argument guidance and compact artifact inspection. Previous tool names still work, but inspection returns callable names instead of HTTP operation details. Unknown top-level arguments are rejected before a change can take effect.

## 0.4.3

### Patch Changes

- f7f106f: The help shows where to start: `bricole --help` and `bricole call --help` end with calls to run first, such as `call list_artifacts --relation owned`, and each `bricole call <operation> --help` opens with an example that runs it with every argument it needs. A CLI installed with mise names itself `bricole` rather than `bunx bricole`, and `--input ~/file.json` reads from the home folder even when no shell expanded the `~`.

## 0.4.2

### Patch Changes

- c5e8b0d: New projects install the author CLI from `@bricole/cli`. The command stays `bunx bricole`. If `create-bricole@0.1.3` generated your project, rename the `bricole` key in `devDependencies` to `@bricole/cli`, set `$schema` in `bricole.json` to `./node_modules/@bricole/cli/schema/bricole-1.json`, then run `bun install`.

## 0.4.1

### Patch Changes

- 015b9f2: Each author package now includes a README with setup instructions and guidance for updating an existing project.
- 268a173: Use an HTTPS `BRICOLE_URL` when sending an agent token or minted publish credential. The CLI now refuses plain HTTP with `credential-needs-https` except on `localhost`, `127.0.0.1` and `[::1]`. When a build contains unsafe files, the CLI lists them in a consistent order.

## 0.4.0

### Minor Changes

- 929f4fc: `bricole login` works when the browser is on another computer, as over SSH or in a container: after Allow, the browser ends on an address beginning `http://127.0.0.1` that does not load, and that address is pasted into the terminal of a `login` waiting in the foreground or piped to the new `bricole login --finish`, which hands it to the waiting `login` straight, never through an exported proxy. `login`'s stderr line, its help and the `login-timeout` sentence say so; `--finish` adds the codes `login-not-waiting` and `login-not-this-sign-in`.

## 0.3.0

### Minor Changes

- 11a7437: `bricole login` signs a person in to `BRICOLE_URL`'s host through a browser on the same computer, and every command then works as that person with no `BRICOLE_TOKEN`: `publish` and `rollback` with no minted credential, and `call` for the person's own operations; host administration still needs an agent token. A sign-in goes only to an `https://` host, or one on this computer. The command prints the consent page's address on stderr, opens it with the platform's opener, and waits up to 10 minutes. The sign-in is stored in `~/.config/bricole/sign-in.json` at mode 0600, one entry per host, and renewed as it is used, one run at a time under a lock the system releases when a run ends. A request that carries a credential, an agent token's included, no longer follows a redirect: a 3xx stops it with `not-bricole`. An exported `BRICOLE_TOKEN` is still used first, and a `.env` that sets it still stops the command.

  A command with neither a token nor a sign-in now stops with code `not-signed-in` and `Try: bricole login`, where it said `missing-token`. New codes: `signed-out`, `sign-in-busy`, `sign-in-store-unsafe`, `sign-in-store-unreadable`, `sign-in-needs-https`, `login-timeout`, `login-denied` and `login-unsupported`. A sign-in token, `act_…:…:…`, is masked wherever a message would quote it; a bare `act_` ID stays visible. A host's refusal is now masked under `publish` and `rollback` as under `call`. `bricole call` on a keyed write now names its request key whenever the request may have run, after a 5xx, a redirect, or a refusal or failed renewal that followed a lost answer, not only after a dropped connection. `bricole call` refuses a sign-in token typed as a value that goes in the address, as it refuses a `pat_` one.

### Patch Changes

- 462d457: A `.env` that Bun loads for the run can no longer change how `bricole` sends a request. Every command that sends one, `call describe` and `publish --credential-stdin` included, stops with exit 2 and code `request-setting-in-env-file` before sending anything when `.env`, `.env.local`, or the active mode's `.env.<mode>` or `.env.<mode>.local` gives a value to `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` or `NO_PROXY`, any of them in lowercase, or sets `NODE_TLS_REJECT_UNAUTHORIZED=0`. The sentence names the file and the variables and says to remove them, with no `Try:` line. Exported, the same variables are used as before, but not while a loaded file still sets them. Every request is now sent with Bun's verbose fetch off, so `BUN_CONFIG_VERBOSE_FETCH`, from a `.env` or exported, no longer prints request headers. `BRICOLE_URL` may still come from a `.env`.
- 99c94ef: `bricole login --help` and the `not-signed-in` sentence say that `login` keeps running until the person allows it, so an agent starts it in the background and passes the address on. A renewal that reaches no host is worded as any request that reaches no host, with code `unreachable` and the same `Try:` line, so a local host's self-signed certificate names `NODE_TLS_REJECT_UNAUTHORIZED=0` there too; a server error or a redirect is still `failed`. An empty `BRICOLE_TOKEN=` in a `.env`-named file, as an example file's placeholder, no longer stops every command. The `signed-out` sentence says the sign-in is no longer kept on this computer, so the next command's `not-signed-in` is expected. Help says a second `login` replaces the sign-in kept on this computer and that the earlier connection stays listed on the host until it is disconnected or goes unused. `bricole logout` is answered that there is no logout, naming the host's Connected agents page, and is no longer corrected into `login`.

## 0.2.0

### Minor Changes

- 43205d3: `bricole call <operation>` runs any host operation by its MCP tool name, with each argument as a flag or the whole arguments object from `--input <file>` or `--input -`, and prints the answer's JSON on one line. `bricole call --help` lists every operation and `bricole call <operation> --help` shows its arguments, and for an argument that is the whole body, such as `define_property`'s `definition`, the fields its object carries. Every JSON document `bricole` prints is now one line instead of indented. `publish` no longer prompts for a missing title at a terminal: it exits 2 and names `--title`, as it already did elsewhere. A mistyped command or option that would write is answered with that command's `--help` rather than the corrected command. A connection that drops after the host's status arrived and before its answer did is reported as a lost answer, `unreachable` with reason `interrupted`, rather than `not-bricole`, so a create's request key is kept.

  An argument that is part of the address, such as `--artifact` or `--table`, whether a flag or in `--input`, is checked before anything is sent: one its schema refuses, or one that starts with `pat_` or `ppc_` in any case or holds `://`, exits 2 with that operation's `--help`, so neither travels in a URL. Any other name the schema takes is sent, however long. A typo's `Try:` line is the corrected command only when it reads and passes these checks and names every required argument, the folder's link counting for `--artifact`; otherwise it is the operation's `--help`, as it is for a correction that would be refused in turn, such as `--pasword` for the write-only `--password`. A name that is not an operation is corrected only when it is a prefix of one or within two edits of it, so an artifact's own tool such as `read_notes` is never offered as `read_rows`; the sentence says an artifact's own tools run through `call_tool` and that `discover` lists them under `tools.list`, and the Try line is `call discover --artifact <id>` when `--artifact` names an artifact ID or the folder is linked to one.

  After a host refuses an operation, the Try line is that operation's `--help` for `invalid-request` and `precondition-required`, the token's export for `unauthenticated`, `call discover --artifact <id>` for `forbidden` on any operation on one artifact but `discover` itself, which gets none, `call read_artifact --artifact <id>` for `stale-revision`, and absent otherwise. The host's sentence and every recovery field are masked: each value you typed as a flag that may be a secret is hidden whole where the sentence quotes it whole, so a value holding a space is hidden entirely and the punctuation after it is kept; every other run shaped like a token is hidden, and a URL loses its user, password, query and fragment. `bricole call`'s own sentences print whole, the agent token's `pat_…` placeholder included. Under `--json`, a host's recovery fields never replace `bricole`'s `code`, `message`, `try`, `status` or `requestKey`.

- deef4e3: `bricole.json` has a schema. The package ships it as `schema/bricole-1.json`, and a `bricole.json` may start with `"$schema": "./node_modules/bricole/schema/bricole-1.json"` so an editor completes and checks the file; the publisher accepts `$schema` and never sends it, and the templates carry the line. `bricole publish --help` lists every field of `bricole.json` on one line each, says what a publish needs, and names the schema's path.

  A bad `bricole.json` is refused once, with exit code 2, naming every fault by its field path, such as `server.compatibilityDate`, where it named only the first: an unknown field, including one inside `server`, which was dropped before and is now refused; a value of the wrong shape; and the faults between fields, which were exit code 1 and came one run later: no `entry` without `server` or `base`, a binding other than `live` without `server`, a binding declared twice, `migrations` without the `database` binding, `mcp` without `server`, `tools` without `mcp`, and a field a `base` supplies. A rule that depends on a malformed field is skipped rather than guessed. A key that may be a secret is named as `(hidden)`.

  Everything in the folder `publish` sends is published and served, and the help says so. The `.bricole/` link folder is never part of a bundle. A folder holding a `.git` or `node_modules` folder, or a `.env` or `.env.*` file, is refused with exit code 2 before anything is sent: publish the build folder instead. Other dotfiles, such as `.well-known/`, are still published.

  A missing `bricole.json` says what to write and points at `bricole publish --help`. A first publish missing its `--title` and its `bricole.json`, or its `entry`, names both in one refusal. With no `dist/` or no tool list, the refusal offers `bun run build` only where `package.json` has a build script, else `bricole publish --help`, and a missing `dist/` says `.` publishes a folder that holds only the site.

- 688cac3: `bricole publish` reads the host's publish limits from `GET /api` once per run, without the token. A bundle for a new artifact over one of them stops with `too-large` and the host's number before anything is created, and the host's `inlineBytes` decides whether a create sends the files in one request. A host that answers no limits, from an earlier release, is held to the defaults. A publish to an existing artifact is left to the host, which judges it before any upload by what the artifact already stores.
- 3e4ebc6: The `list`, `release` and `property` commands are removed; `bricole call` runs the same operations. `list` is `call list_artifacts --relation owned`, or `--relation shared`, which answers one page: while `nextCursor` is not null, ask again with `--cursor` set to it. `release list` is `call list_releases`, `release set` is `call set_release --channel <name> --revision <n>`, and `release remove` is `call set_release --channel <name> --revision null`. `property list` is `call list_properties`, `property set` is `call set_property --key <key> --add <value>`, and `property define` is `call define_property --key <key> --definition <json>`. A mistyped command is corrected only when it is a prefix of one or needs fewer edits than it has letters, and a word near no command, such as `list`, is answered as an unknown command that says host operations run through `call`, with `bricole call --help` as its Try line. A corrected command that would read or write a local file through `--input` or `--output` is offered as that operation's `--help`, never as the command to run. A publish or rollback refused for an artifact you cannot see, or given a malformed `--artifact`, offers `call list_artifacts --relation owned`. `bricole help help` prints the command list instead of failing. The host's Properties card, on a host with no properties defined, names `bunx bricole call define_property`.

### Patch Changes

- ea5cc66: Creating an artifact with `bricole publish` checks the combined size of its server main and modules before creating the first revision. A bundle over the host's 64 MiB server-code ceiling now fails without leaving an empty artifact.
- d68d1de: `bricole-operator` and `create-bricole` mask a typed value as `bricole` does, reading each argument whole, spaces included. A URL's user and password are removed up to the last `@` before its host, so no part of a password holding an `@` or a space is printed, a query or fragment is removed to the end of the argument, and an argument holding a `pat_` or `ppc_` anywhere, as in `xpat_…` or a folder named `compat_mode`, or a run of 40 or more letters, digits, `_` or `-`, is shown as `(hidden)`. Masking reads the value as typed, not as a path resolves it: `bricole-operator` refuses an operator file, `init` file or `--diff` file that masking would change, and `create-bricole` refuses a folder name holding a token's prefix, a URL's user, password, query or fragment, or a control character, with exit 2, before reading the catalog or the packages or creating anything, so no line after a creation hides the folder it names. The refusal shows the path with the part at fault as `(hidden)`, says what it holds, and says what to do: `--config compat_layer/bricole.jsonc` is refused as `--config (hidden)/bricole.jsonc is not used: the folder shown as (hidden) holds the prefix of a Bricole token, so no message may print its name; rename that folder, or run from inside it and name the file from there.` No error or recovery command prints the hidden-value marker; a command that would repeat a hidden value is left out, in `plan --json` too.

  A mistyped command, option or value is never corrected into a command that writes. The sentence still names the nearest name; the `Try:` line is the corrected command only when it reads (`check`, `plan`, `help`, `admin actor list` and `admin connections` in `bricole-operator`, `--list` in `create-bricole`), and that command's `--help` otherwise, so `deploy`, `init`, `admin revoke`, a role, a sign-in or a creation is never offered from a typo. The nearest name follows `bricole`'s rule, ignoring letter case: a prefix of two or more letters is enough (`bricole-operator ch` suggests `check`), more edits are allowed in a longer name, an option is compared without its dashes, and `DEPLOY`, `--LIST` and `-V` find `deploy`, `--list` and `-v`. `bricole` uses the same rule, so its uppercase typos get their suggestion too: `PUBLISH` suggests `publish` and `--TITEL` suggests `--title`.

  `bricole` reads a typed value whole the same way, so no part of a password or query holding a space, or of a token-shaped run inside a URL's query, is printed. In all three CLIs an unknown option's name ends at its `=` only when what comes before is a plain option name; a word such as `--https://user:password=x@host` is masked whole and offered no correction, so a URL's userinfo is never cut at its `=` and printed.

## 0.1.0

- First public release of the author CLI. `bunx bricole publish` sends a build to a Bricole host; `rollback`, `list`, `release` and `property` manage what you published.
