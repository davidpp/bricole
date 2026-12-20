# @bricole/operator

## 0.4.1

No changes in this release.

## 0.4.0

### Minor Changes

- 6ce80be: Use `deploy --new --save` to record each new KV and D1 ID in the operator file as it is created. The starter configuration leaves the example public website disabled.

### Patch Changes

- 709ef64: The operator keeps its host token and Cloudflare credentials out of Bun’s request traces even when `BUN_CONFIG_VERBOSE_FETCH` is set.

## 0.3.0

### Patch Changes

- 11a7437: `bricole-operator` and `create-bricole` mask a Bricole sign-in token, `act_…:…:…`, as `bricole` does, wherever a message would quote a typed value; a bare `act_` ID stays visible.

## 0.2.0

### Minor Changes

- c821960: `bricole.jsonc` takes an optional `limits` block that sets the host's policy limits: publish sizes, log retention, lifetimes and throttles, each a whole number with its unit in its name. `check` refuses an unknown key or a value past its bound, naming the key, and prints every effective limit with the ones the file sets marked. The deploy passes the keys the file sets to the host as the variable `LIMITS`, and the sign-in code throttles to the identity Worker; a file without the block deploys exactly as before. Limits no longer include the local-development session.

### Patch Changes

- fffaa74: The operator carries a generated copy of Bricole's limits: each Cloudflare ceiling with its source, plan and the day it was checked, and each configurable limit with its default and maximum. No limit changes.
- d68d1de: `bricole-operator` and `create-bricole` mask a typed value as `bricole` does, reading each argument whole, spaces included. A URL's user and password are removed up to the last `@` before its host, so no part of a password holding an `@` or a space is printed, a query or fragment is removed to the end of the argument, and an argument holding a `pat_` or `ppc_` anywhere, as in `xpat_…` or a folder named `compat_mode`, or a run of 40 or more letters, digits, `_` or `-`, is shown as `(hidden)`. Masking reads the value as typed, not as a path resolves it: `bricole-operator` refuses an operator file, `init` file or `--diff` file that masking would change, and `create-bricole` refuses a folder name holding a token's prefix, a URL's user, password, query or fragment, or a control character, with exit 2, before reading the catalog or the packages or creating anything, so no line after a creation hides the folder it names. The refusal shows the path with the part at fault as `(hidden)`, says what it holds, and says what to do: `--config compat_layer/bricole.jsonc` is refused as `--config (hidden)/bricole.jsonc is not used: the folder shown as (hidden) holds the prefix of a Bricole token, so no message may print its name; rename that folder, or run from inside it and name the file from there.` No error or recovery command prints the hidden-value marker; a command that would repeat a hidden value is left out, in `plan --json` too.

  A mistyped command, option or value is never corrected into a command that writes. The sentence still names the nearest name; the `Try:` line is the corrected command only when it reads (`check`, `plan`, `help`, `admin actor list` and `admin connections` in `bricole-operator`, `--list` in `create-bricole`), and that command's `--help` otherwise, so `deploy`, `init`, `admin revoke`, a role, a sign-in or a creation is never offered from a typo. The nearest name follows `bricole`'s rule, ignoring letter case: a prefix of two or more letters is enough (`bricole-operator ch` suggests `check`), more edits are allowed in a longer name, an option is compared without its dashes, and `DEPLOY`, `--LIST` and `-V` find `deploy`, `--list` and `-v`. `bricole` uses the same rule, so its uppercase typos get their suggestion too: `PUBLISH` suggests `publish` and `--TITEL` suggests `--title`.

  `bricole` reads a typed value whole the same way, so no part of a password or query holding a space, or of a token-shaped run inside a URL's query, is printed. In all three CLIs an unknown option's name ends at its `=` only when what comes before is a plain option name; a word such as `--https://user:password=x@host` is masked whole and offered no correction, so a URL's userinfo is never cut at its `=` and printed.

## 0.1.0

- First release of the host, its identity Worker and the operator command that installs, checks and upgrades them on your Cloudflare account. This release is tagged `host-v` with the operator's version, and the operator refuses to deploy an older release over it.
- The package carries the release as a prebuilt bundle, so an installed `@bricole/operator` checks, plans and deploys a host with no checkout of the repository. `plan` names the bundle's release and the SHA-256 of its files, and what a run generates goes to `.bricole-operator/` beside the operator file.
