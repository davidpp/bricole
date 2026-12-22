# Develop Bricole from a checkout

[CONTRIBUTING.md](../CONTRIBUTING.md) is the short path: install, start a local host, run the checks. This page holds the rest of what a contributor runs. [Coding principles](../CODING_PRINCIPLE.md) hold the rules the code follows, and [How we build Bricole](engineering.md) says what each gate step proves.

## Set up and run the gate

[mise](https://mise.jdx.dev/) installs the Bun and Node versions pinned in `mise.toml`.

```sh
git clone https://github.com/davidpp/bricole.git
cd bricole
mise install
bun install --frozen-lockfile   # also installs the Lefthook pre-commit hook
cp apps/host/.dev.vars.example apps/host/.dev.vars   # then set OPERATOR_TOKEN; the file says how
mise exec -- bun run verify     # the full CI and release gate: check, test, build, example operator files, local security proofs, all templates and packed packages
bun run dev --local-protocol https   # the shell, then the local Worker and its Durable Objects at https://localhost:8787
```

Run the Worker proofs in sequence. A concurrent shell build can reload a running Worker and disconnect its test clients. The local Workers use temporary home directories. `mise exec` puts the pinned Node binary ahead of shims that need your usual home directory. If the pinned tools are already on `PATH`, use `bun run verify` directly.

For a shorter feedback loop, run `bun run check` and `bun run test` as the commit hook does. After building, `bun run proof:security` runs the managed, organization, Google and promotion proofs without packaging. All four use local Workers and fictional identities.

To test another MCP client, import `withOrganizations` from `tools/proof-organization.ts` in a standalone Bun script. Call it once per process. Its callback receives the loopback Worker `url`, two fictional hostnames in `organizations`, and `authorize(host)` for a short-lived agent credential. Use the hostname as the request’s Host header and keep credentials in memory. The Worker and its storage last only for the callback. This client check does not replace the full organization proof.

Before cutting a host release, run the template proof with a trusted, standalone server project from the previous release. Keep its `bun.lock`, `template.json` with a read tool in `proof.tool`, and fictional seed data. The proof installs locked dependencies in a temporary copy, prints the CLI and SDK versions, builds the app, publishes it with its own CLI to the candidate Worker and exercises the app’s tool and visitor path. The original project's link and build stay untouched.

```sh
bun run proof --complete --previous ../previous-app
```

To prepare the project while the previous release is still tagged `latest` on npm, run `(cd .. && bun create bricole@latest previous-app --template board && cd previous-app && bun install)` from the checkout. Keep the project outside any workspace. For local packages, scaffold with the previous creator's `--packages` option and keep the referenced SDK and CLI tarballs in place.

The parts of `check`, and the commands that fix what it reports:

```sh
bun run typecheck               # tsc in every workspace
bun run lint                    # Oxlint; warnings fail
bun run format                  # apply Oxfmt formatting; check runs format:check
bun run deps                    # import rules over apps, packages, templates and tools, host module boundaries included
bun run principle               # no document concept or template word in the core
bun run design                  # regenerate DESIGN.md's token groups from ui/tokens.css; check runs design:check, which also holds the CSS lint to config/css-allowlist.json
bun run reference               # regenerate wiki/http-operations.md from the operation definitions; check runs reference:check
bun run copies                  # copy the limits and packages/publish/src/typed.ts into the packages that import no workspace package; check runs copies:check
bun run catalog                 # regenerate templates/index.json from every template.json; check runs catalog:check, which also fails when a template's @bricole/sdk or @bricole/cli range does not accept the workspace version
bun run typegen                 # regenerate Worker types after editing wrangler.jsonc or .dev.vars.example
```

Use `bun run quality --base HEAD` for uncommitted work or `bun run quality --base origin/main` for a branch with committed changes. Check the base is current first. A clean checkout compared to HEAD misses the commits under review. The differential audit is advisory. If the base predates `fallow.policy.json`, add `--gate all`: Fallow then checks all findings in changed files, including inherited ones, without trying to load a missing rule pack from the base.

Run `bun run audit:code` for an advisory Fallow report on unused code, duplication and complexity. It prints source locations. Exit 0 means the scan passed its configured thresholds, 1 means it found issues, and 2 indicates a command or analysis error. Each template ships independently. Fallow omits reviewed clone groups shared across templates by fingerprint and occurrence count. New or changed matches surface for review, including repeated code within a template. CI enforces the architecture rules through `bun run deps`.

After the frozen install, Codex and Claude Code can query the same pinned Fallow binary over MCP. Trust the checkout in your harness and approve the project server when prompted. The registrations live in [Codex configuration](../.codex/config.toml) and [Claude Code configuration](../.mcp.json).

## Command-line conventions

`create-bricole` (`packages/create`), `bricole` (`@bricole/cli` in `packages/publish`) and `bricole-operator` (`packages/operator`) share these rules, and one module, `packages/publish/src/typed.ts`, which masks and quotes a typed value and picks the nearest name; the other two carry a generated copy of it, and `packages/publish/src/typed.test.ts` holds its rules. Each CLI's `args.test.ts` holds its help, version and typo handling; `packages/publish/src/args.test.ts` also holds the flag forms, which words count as a command's typo and that a value shaped like a token is never printed back, and `packages/publish/src/call.test.ts` holds `bricole call`'s spellings, flags, typos, write-only refusal and path check for every operation, the help of an argument that is the whole body, the `Try:` line after a host's refusal, the masking of a host's refusal and the request key a lost answer names. Each CLI's entry point is run as a real child process too: `packages/create/src/launcher.test.ts` through `bun create bricole`, and `cli.test.ts` in `packages/publish` and `packages/operator`, for the unknown option, the unexpected positional, `--json --version`, masking (the operator's and the creator's against the values `call.test.ts` masks), the CLI's own sentences that name the `pat_…` placeholder and the `Try:` rules below. `packages/publish/src/sign-in.test.ts` holds the sign-in store's refusals and its renewal lock, contended by real processes, one killed and one stopped while it holds it, `login.test.ts` the loopback listener `bricole login` waits on, the callback address it accepts handed back and the lines pasted into its terminal, and `bricole`'s `cli.test.ts` the order in which a credential is chosen and `login --finish` against a real listener, past an exported proxy; `bricole login` against a real host, with its renewal, the lock, a disconnect a browser on another computer whose address is piped to `login --finish`, and, in a job-control bash on Bun's pseudo-terminal, `login &` left running by a line typed at the shell and finished through `--finish`, and a foreground `login` signed in by the pasted address, with look-alike C libraries in its working folder never loaded (on macOS, with a compiler), is held by `tools/proof-sign-in.ts` in `bun run proof --complete`. The operator's prompt rule, `bricole`'s JSON error and the colour rule are not held by a test.

- **Help and version.** `--help`, `-h`, `--version` and `-v` work in every CLI, and the version prints as `<program> <semver>`, or with `--json` as one JSON document, `{"name": "<program>", "version": "<semver>"}`. Under `bun create`, Bun keeps `-t` and `-v` for itself, so the creator's help shows neither. Given both, `--help` wins, and `--help` or `--version` with a value is refused as `--help takes no value.` `bricole` and `bricole-operator` also take `help [<command>]`, and with no arguments print the short help, at most 25 lines, and exit 0. `bricole`'s short help ends its commands with calls to start with, each one that parses as written once its `art_…` is filled in. `bricole call --help` lists every host operation in one line each, and `bricole call <operation> --help` prints an example with every argument the operation needs (a `writeOnly` one in a file in the reader's home, read through `--input`, so it reaches neither the shell's history nor a publish of the folder), its arguments, description and error codes, all built from the operation definitions; an argument that may be text or null says that null goes only in `--input`. An option `--help` does not know is still refused: `bricole call --help --bogus` exits 2, as `bricole publish --help --bogus` does.
- **Errors.** An error is one sentence on stderr, followed by `Try: <command>` when a command fixes it. An unknown command or option is named, and when a known one is close, the nearest is suggested, by one rule in all three CLIs: a prefix of two or more letters, or within a number of edits that grows with the name, an option's leading dashes left out and letter case ignored. In `bricole`, a word is close to a command only as a prefix of it or when it needs fewer edits than it has letters. An operation's name typed as a command is offered as `call <operation>`, and any other word near no command, such as `list`, is answered `Unknown command "list". Host operations run through call.` with `Try: bricole call --help`. `logout` is never corrected into `login`, its opposite: the sentence says `bricole` has no logout and names the host's Connected agents page, with no `Try:` line. An operation name is close only as a prefix of one or within two edits, so an artifact's own tool is never offered as an operation: the sentence points to `tools.list` in the `inspect_artifact` answer and to `call_artifact_tool` to run one. The `Try:` line runs `inspect_artifact` when `--artifact` or the folder's link names one. An unknown template gets `--list` on the same catalog, keeping the selected repository and ref. A positional a command does not take is refused in one wording, `<command> takes no argument, so "<value>" is not understood.`, and one past the single positional it takes as `<command> takes one <thing>, so "<value>" is not understood.`, as `create-bricole takes one folder` and `bricole-operator init takes one file` do. A switch given a value is refused as `--<flag> takes no value.` A `Try:` line, run as printed, gets past the argument stage: a switch is offered without the value typed, a corrected `bricole call` names every argument the operation requires, the folder's link counting for `--artifact`, and passes the path check, or the operation's `--help` is offered, a template only when the catalog has it, a correction that would be refused in turn, or would repeat a hidden value, becomes the help of the command the reader typed, such as `bricole call set_share_link --help` for `--pasword`, a `Try:` line rebuilt from the reader's words never carries a `writeOnly` argument's value, and a typo is never corrected into a command with an effect: a mistyped command, option, operation or argument whose correction would publish, roll back, send anything but a `GET`, or read or write a local file through `--input` or `--output` gets that command's `--help` as its `Try:` line. For `bricole-operator` the commands that read are `check`, `plan`, `help`, `admin actor list` and `admin connections`, and for `create-bricole` only `--list`, `--help` and `--version`; a mistyped role or sign-in is answered with the help too. An operation or argument `bricole` does not know is named with `bricole`'s version, since a newer host may have it. A `Try:` line holds no `<` or `>` placeholder, which a shell reads as a redirection: when the value is the reader's to choose, such as an artifact's ID or a title, the sentence names the option instead, as `Pass the artifact's ID with --artifact.` does.
- **Creator retries.** The packaged creator pins help examples and `Try:` commands to its own version so Bun uses the same catalog. Running from a checkout keeps the local script path. A missing template from a custom catalog gets `--list` with the same `--from` and `--ref`. The creator’s `launcher.test.ts` and `plan.test.ts` cover these paths.
- **Prompts.** Only when stdin and stdout are both terminals, and never in `bricole`, whose first reader is an agent whose harness may give it a terminal. Elsewhere a missing input exits 2 and names the flag that supplies it; `bricole-operator init` is the exception and takes `email` as the sign-in provider. `bricole` reads stdin only when `--input -`, `--credential-stdin` or `login --finish` asks, and in `bricole login` when stdin is a terminal and `login` is its foreground job as it starts: a background job that reads its terminal is stopped by it, so `bricole login &` reads nothing, and its line names only `--finish`. Whether it is the foreground job is asked of the C library by a name no project file can answer: `/usr/lib/libSystem.B.dylib` on macOS, glibc's already loaded `libc.so.6` on Linux, and nothing elsewhere, where nothing is read. `bricole login` is the one command that waits on a person: it may start a browser on the consent page and keeps running until the answer comes there, up to 10 minutes, asking nothing; its help and the `not-signed-in` sentence tell an agent to start it in the background and pass the address on. A browser on another computer ends on the loopback address without reaching it, so `login` also takes that address pasted into its terminal until the wait ends, answering any other line with one sentence and waiting on, and `login --finish` reads one whole line on stdin, at most 8,192 characters, and requests it on the waiting listener.
- **Secrets.** Tokens come only from the environment (`BRICOLE_TOKEN`, `OPERATOR_TOKEN`), stdin (`--credential-stdin`) or `bricole login`'s own store outside any project (`~/.config/bricole/sign-in.json`, mode 0600), never a flag or a project file. A project's `.env` may not change how `bricole` sends a request either: a proxy variable with a value, or `NODE_TLS_REJECT_UNAUTHORIZED=0`, in a file Bun loads for the run (`.env`, `.env.local` and the active mode's `.env.<mode>` and `.env.<mode>.local`, without `.env.local` under `NODE_ENV=test`) stops every command that sends one, even when the same variable is also exported; exported alone they are used, and every request is sent with Bun's verbose fetch off; a `bunfig.toml` in the working folder runs before `bricole` and is outside what these rules can protect. No credential goes in a URL, except `bricole login`'s authorization code in the query of the loopback redirect, as OAuth requires: it is single-use, bound to the run's PKCE verifier, and never printed or written. Handed back from a browser on another computer, that address is read only from a terminal or stdin, never an argument, and `login --finish` requests only `http://127.0.0.1:<port>/callback?…`, with Bun's `proxy: false`, so an exported proxy never sees it, and without following a redirect. A sign-in's refresh token travels only in the token endpoint's form body, as OAuth requires; every other credential is sent only in the Authorization header, and no request that carries a credential follows a redirect. An operation argument whose schema says `writeOnly` is refused as a flag and read only from `bricole call`'s `--input` document. An error may quote a value it did not understand, taken as one argument with its spaces, but one that holds a run shaped like a token anywhere (a `pat_` or `ppc_` prefix, a sign-in token `act_…:…:…`, or a run of 40 or more letters, digits, `_` or `-`), or is over 120 characters, is printed as `(hidden)`, and a URL in it loses its user, password, query and fragment: the user and password run to the last `@` before the host, and a query or fragment to the end of the argument. Masking reads the value as typed, never as a path resolves it, so `bricole-operator` refuses an operator file, `init` file, `--diff` file or development `BRICOLE_URL` that masking would change, and `create-bricole` refuses a folder name that holds a token's prefix, a URL's user, password, query or fragment, or a control character, before reading or creating anything. The refusal quotes none of the value: it shows a path with the part at fault as `(hidden)`, says what that part holds, and says what to do, rename it or run from inside that folder. `bun run admin` passes `BRICOLE_URL` to the operator as typed. A `Try:` line that would repeat a hidden value is left out, and `bricole` refuses a `BRICOLE_URL` whose host looks like a token. Under every `bricole` command, a host's refusal is masked the same way, its sentence, its `Try:` line and every recovery field, key or value, since it may quote an argument or a credential back; a sign-in token is hidden whole wherever it sits. Under `bricole call`, where the arguments are typed: each value typed as a flag that masking would change is replaced whole by its masked form where the text quotes it whole (after the start, a space or an opening quote, and before the end or a space, punctuation between), so a value holding a space is hidden entirely and the full stop after it is kept, and the rest of the text, a longer run holding the value included, is masked run by run as the host wrote it; a content digest is kept. A path argument, from a flag or `--input`, is checked before anything is sent, and refused with exit 2 and that operation's `--help` when its schema refuses it, when it starts with a credential's prefix (`pat_` or `ppc_`, in any case) or when it holds `://`, so neither a value the host would refuse nor one plainly a credential or a URL travels in a URL, where request logs may keep it. Nothing else is held back: a path argument cannot be renamed as a folder can, so a long name, or one holding `pat_` inside a word, is sent, and the display masking alone decides whether a sentence shows it or `(hidden)`. The request log masks each path and query value as it is recorded, so `bricole publish --json`'s `requests` never shows a typed secret, while the artifact IDs and digests publish sends stay as sent. The creator lets a long folder name, a repository and a full commit ID for `--ref` through, though not one carrying a token's prefix.
- **Flags.** Long and kebab-case, as `--flag value` or `--flag=value`. The only short flags are `-h`, `-v` and the creator's `-t`. A command takes at most one positional after its command words, as `bricole rollback <revision>` does, and `bricole-operator wrangler` passes everything after `--` to Wrangler. An attached value is everything after the first `=`, a newline included, when what precedes it is a plain option name; otherwise the whole word is one unknown option, masked whole and corrected to nothing, since a URL's userinfo may hold an `=`. `bricole call` names each flag as its argument in the schema, camelCase, and takes its kebab-case form too; every one takes a value, so the words split the same way for each operation. A flag is text wherever the schema allows a string, `--expiresAt null` included, and JSON null for such an argument is said in `--input`. Where the schema allows no string, a flag is JSON, so `--revision null` is null.
- **Exit codes.** 0 for done or help, 1 for understood but failed, 2 for not understood. `bricole call` with no operation says it needs one and points at `bricole call --help`, and an unknown command is answered as **Errors** says, both on stderr with exit 2; `bricole` has no command groups. A `bricole-operator` group typed alone, such as `admin`, prints its help on stderr and exits 2. The creator exits 130 on Ctrl-C, and `bricole-operator login` and `wrangler` pass on Wrangler's code.
- **`--json`.** Every CLI prints its version as one JSON document beside `--version`, and its help names `--json`. A document is indented by two spaces, except in `bricole`, which prints every JSON document on one line. `bricole` prints one JSON document on stdout for everything else too, help included, and a failure as `{"error": {code, message, try}}`; `bricole call` prints an operation's answer as JSON whether or not `--json` is given. `create-bricole` also prints its errors in that shape and the `--list` catalog as JSON; its help stays text. `bricole-operator` takes `--json` otherwise on `plan` only, where a refusal is the plan report itself and arguments it does not understand are refused in the `{"error": …}` shape.
- **Colour.** Only the creator's terminal prompts use colour, and none when `NO_COLOR` is set.

## Run the local Worker over HTTPS

The host's session and artifact cookies are `Secure` `__Host-` cookies, so over plain `http://` the sign-in and the handover to an artifact's origin fail. The `bricole` CLI accepts plain HTTP for credentials only on `localhost`, `127.0.0.1` and `[::1]`. Wrangler's local certificate is self-signed for `localhost`, so the Bun tools that call the local Worker need `NODE_TLS_REJECT_UNAUTHORIZED=0`, exported rather than in a `.env`, which `bricole` refuses, and curl needs `-k`. Never use either against a real host. Each artifact is served on its own origin, `art-<26>.<APPS_DOMAIN>`; `.dev.vars.example` sets `APPS_DOMAIN=localhost:8787`, so after `--port <n>` set it to `localhost:<n>`.

`bun run admin` runs the operator's break-glass commands against `https://localhost:8787` unless `BRICOLE_URL` names another host, reading the operator token from `apps/host/.dev.vars`. It accepts the self-signed certificate of a loopback host on its own requests, so it needs no `NODE_TLS_REJECT_UNAUTHORIZED`. Plain `bun run dev` serves http: there, set `BRICOLE_URL=http://localhost:8787`, as its `Try:` line says. It sends the token over http only to localhost. The [development settings](../sites/docs/content/docs/developer-configuration.mdx#administrative-cli) list them.

## Publish a mockup to the local host

With `bun run dev --local-protocol https` running in another terminal, point the tools at it and create two fictional actors: an author agent that may create artifacts and a person to share with. Each command prints JSON; copy the `act_…` values into the variables.

```sh
export BRICOLE_URL=https://localhost:8787
bun run admin actor add "Avery Lund, author agent" --can-create
bun run admin actor add "Blake Ortiz, reader"
AUTHOR=act_…   READER=act_…
```

Issue the author a token. It is shown once: paste the `pat_…` value at the silent prompt so it stays in your shell, out of its history and out of any file.

```sh
bun run admin token $AUTHOR
read -rs BRICOLE_TOKEN && export BRICOLE_TOKEN
```

Build the mockup and publish it as the author. In the workspace, `bunx bricole` runs the checkout's publisher. `--new` creates a fresh artifact and leaves the folder's link alone, so a second run of this walkthrough, with a new author, never publishes to the previous author's artifact. Copy the `art_…` ID it prints.

```sh
cd templates/mockup
bun run build
NODE_TLS_REJECT_UNAUTHORIZED=0 bunx bricole publish --new --title "Rollout checks"
MOCKUP=art_…
```

Share it with the reader as `contributor`, the first role that may comment ([`grant_access`](http-operations.md#grant)), and print a sign-in link:

```sh
NODE_TLS_REJECT_UNAUTHORIZED=0 bunx bricole call grant_access --artifact $MOCKUP --actor $READER --role contributor
cd ../..
echo "$BRICOLE_URL/auth/dev?actor=$READER&next=/"
```

**Pending manual verification in a browser; this path was checked with curl only, below.** With `DEV_SIGNIN=1` in `.dev.vars`, as the example file sets, the link signs a browser in as the reader and lands on the home, which lists the mockup under "Shared with you". Opening it shows the shell at `/a/{id}`. Its frame loads `/a/{id}/entry`, which hands a one-time ticket to the artifact's origin, `https://art-<26>.localhost:8787`; that origin sets its own artifact cookie and serves `index.html`. Two things can stop this in a browser, neither tried:

- **The artifact cookie is `SameSite=Lax`.** A browser sends it inside the shell's frame only if it treats `localhost` and `art-<26>.localhost` as the same site. One that treats them as different sites withholds it, and the frame never gets past the entry.
- **The certificate.** The browser has to accept the self-signed certificate on both origins, and a frame cannot show that warning. Opening the artifact's origin once in its own tab may get past it.

A contributor can [comment on a control or passage](../templates/mockup/SKILL.md). The author can [list the comments](http-operations.md#listcomments), edit `index.html`, rebuild and publish a new revision with `bunx bricole publish --artifact $MOCKUP`.

The same handover without a browser, with a cookie jar standing in for it; the last command compares the served page with the local build:

```sh
JAR=$(mktemp)
curl -sk -c "$JAR" -o /dev/null "$BRICOLE_URL/auth/dev?actor=$READER&next=/"
TICKET=$(curl -sk -b "$JAR" "$BRICOLE_URL/a/$MOCKUP/entry" | sed -n 's/.*name="ticket" value="\([^"]*\)".*/\1/p')
APP="https://art-${MOCKUP#art_}.localhost:8787"
curl -sk -c "$JAR" -b "$JAR" -o /dev/null -w '%{http_code} %{redirect_url}\n' -X POST "$APP/__bricole/enter" \
  -H "Origin: $BRICOLE_URL" --data-urlencode "ticket=$TICKET" --data-urlencode "path=/"
curl -sk -b "$JAR" "$APP/" | cmp - templates/mockup/dist/index.html && echo "served the local build"
rm "$JAR"
```

The enter answers `303` to `$APP/`, and the page is byte for byte the local build. A ticket is spent once: send the entry again for another.

## Preview the manual and the website

The [manual](https://docs.bricole.app/docs/) is built from `sites/docs`. Run `bun run docs:dev` from the repository root and open `/docs/` at the address Astro prints. `bun run docs:build` produces the static site in `sites/docs/dist/`. To publish a new revision or restore an earlier one, follow the [manual release guide](../sites/docs/RELEASE.md).

The website has its own [workspace guide](../sites/website/AGENTS.md). Run `bun run website:dev` from the repository root. It builds the Astro site, applies local D1 migrations and starts the local Worker. Open [the landing page](http://localhost:8788). Its agent CTA opens the [local setup guide](../sites/website/public/setup.md). The hosted waitlist uses local storage during preview. Use a fictional address when testing.

For a commentable Bricole review of the same page, run `bun run --filter @bricole/website build:review`. Publish `sites/website/review/dist` with `--config sites/website/review/bricole.json` to the intended Bricole instance. Select a passage to start a comment in the artifact shell. Each review artifact stores its own test signups. Choose **Copy prompt** to give an agent with an existing checkout the review's short setup handoff.

To build the public site from the same source, run `bun run --filter @bricole/website build:website`. Publish `sites/website/release/dist` to the production artifact using [the publishing guide](../sites/docs/content/docs/publishing.mdx#update-an-existing-artifact). Its waitlist is stored separately from review signups.
