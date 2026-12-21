# @bricole/operator

`bricole-operator` installs, checks and upgrades one Bricole installation, described by a `bricole.jsonc` in the operator's own repository. Its command line follows the conventions every Bricole CLI shares: `bricole-operator --help` lists the commands, and `bricole-operator <command> --help` explains one. Every command that reads the file takes `--config <file>`, default `./bricole.jsonc`.

Run `bun add --dev --exact @bricole/operator` in a dedicated installation folder, then `bunx bricole-operator init`. Follow the [installation guide](https://docs.bricole.app/docs/installation/) to configure Cloudflare. Keep `bricole.jsonc`, `package.json` and `bun.lock` together. To upgrade, run `bun add --dev --exact @bricole/operator@latest`, review `bunx bricole-operator plan`, then run `bunx bricole-operator deploy`.

The package carries its release: `bun pm pack` (or `npm pack`) runs `src/bundle.ts`, which builds `release/` with each Worker prebuilt by `wrangler deploy --dry-run --outdir`, the shell's assets, the identity migrations, a base `wrangler.jsonc` per Worker that deploys those bytes with `no_bundle`, and `release.json`, naming the release, the commit it was built from and the SHA-256 of every file. `release.json` also records the migration surfaces (storage and directory migrations, identity D1 migrations, the Worker configurations and the manifest and protocol validators) of this release and of every earlier `host-v` tag the packed commit reaches, as Git blob IDs. The release workflow checks out the full history so those tags are there. The release is `host-v<version>` only when packed at that tag with the release sources (`apps/host`, `apps/identity`, `packages`, `bun.lock`, `package.json`) unchanged; any other pack is named by `git describe` (`host-vX.Y.Z-N-gSHA`, or a short commit), marked `-dirty` when those sources differ from the commit, so a development bundle never passes for a release. Edits elsewhere in the checkout, such as the docs, do not mark it. A second pack of the same checkout is refused while one is building. Installed, `check`, `plan` and `deploy` use that bundle, after checking that `release/` holds exactly the files `release.json` lists, each with its digest; the version you installed is the release you deploy. In a checkout of this repository, where the program runs as `bun run operator <command>` from the repository root, they build and use the checkout instead.

The default installation serves one host. A new Access deployment can instead [provision managed hosts](https://docs.bricole.app/docs/operator-configuration/#managed-personal-hosts) with `tenancy.domain`. It adds a SQLite HostRegistry and wildcard zone routes for managed hosts and apps. Add `tenancy.google` to support Google sign-in alongside Access, or `tenancy.organization` to admit people through your own private identity Worker. It has no global setup code, creator list, email, website aliases or usage analytics. The control hostname answers provisioning requests and health checks, not sign-in, MCP or the single-host `admin` command. To keep an existing single host, [promote it in place](https://docs.bricole.app/docs/operator-configuration/#promote-a-single-host). Preserve its configuration, add `tenancy.domain` and `tenancy.promotion`, then use `plan --promote` and `deploy --promote` once. Keep the block on later upgrades. Promotion checks the original host and its issuer as well as the managed control origin. There is no reverse conversion.

## `init`

`bricole-operator init [<file>] [--sign-in email|oidc|access]` writes a commented starter file from [`bricole.example.jsonc`](bricole.example.jsonc) (email codes, the default), [`bricole.oidc.example.jsonc`](bricole.oidc.example.jsonc) (your own OpenID Connect provider) or [`bricole.access.example.jsonc`](bricole.access.example.jsonc) (Cloudflare Access), with a comment naming the packaged schema for editor validation. On a terminal it asks for the provider when `--sign-in` names none. It never overwrites a file and touches no account. Every value in the examples is fictional, and CI runs `check` on all three.

## `check`

`bricole-operator check [--config <file>] [--diff <wrangler file>]` reads and writes nothing in the Cloudflare account. It runs the pinned Wrangler with telemetry off and without its banner, whose update check asks the npm registry for the latest version. It leaves these files on the machine:

- In a checkout only, `packages/shell/dist/` and `apps/host/dist/wrapper/`, the shell and facet wrapper builds that `bun run build` also writes.
- `.bricole-operator/<worker>.json` beside the operator file (in the working folder when the file is inside `node_modules`, such as a shipped example) and, when the file names an identity Worker, `.bricole-operator/<identity worker>.json`: the generated Wrangler configurations, rewritten on every run, holding no secret. The folder carries a `.gitignore` that ignores it, and nothing is ever written inside the installed package.

The dry runs write into a temporary folder that the command deletes.

## What the generator takes from the release

The release bases in `apps/host/wrangler.jsonc` and `apps/identity/wrangler.jsonc` (in the installed package, `release/host/wrangler.jsonc` and `release/identity/wrangler.jsonc`) define the entry points, runtime settings and storage bindings. The host base declares its SQLite Durable Object classes under `exports`. The operator file supplies each installation's names, routes, resource IDs and identity settings. An existing Worker can supply its own `legacyMigrations` in place of the release's `exports` until it converts.

## Sign-in providers

`identity.provider` is `email`, `access` or `oidc`, and one host has exactly one. The `oidc` provider takes `identity.service` (it signs in through the identity Worker) and this block, with no `scopes` key; the Worker always asks for `openid email`:

```jsonc
"oidc": {
  "issuer": "https://idp.example.com/realms/example", // https, no query or fragment, exactly as discovery states it
  "clientId": "bricole-host",
  "clientSecret": { "secret": "OIDC_CLIENT_SECRET" }  // a reference; the value is never in the file
}
```

It generates the host's `SIGN_IN_PROVIDER=oidc` and, on the identity Worker, the variables `HOST_ORIGIN` (`https://` and `domains.host`), `OIDC_ISSUER` and `OIDC_CLIENT_ID`, and requires the secret `OIDC_CLIENT_SECRET` next to `AUTH_SECRET`. `identity.email` is optional and, when present, turns on invitation mail as on any host.

`OIDC_CLIENT_SECRET` comes from your provider, so the command never generates it. Export it in the shell that runs `deploy` under that name; the first deploy of the identity Worker uploads it, and on an upgrade it is uploaded only if the Worker lacks it (`secret put OIDC_CLIENT_SECRET --name <identity worker>` through the pass-through changes it). A `--new` run, or an upgrade whose identity Worker does not hold the secret, is refused before any write when the shell lacks it; an upgrade whose Worker holds it needs nothing in the shell and uploads nothing. `check` and `plan` print the manual step: register a client at the provider with the redirect URI `https://<host>/auth/oidc/callback/oidc`. A changed `issuer` makes every person a new actor, so an upgrade refuses it without `--accept-change`.

With `email`, the host sends a code only to an address it admits, and refuses any other before mail is sent. It admits the addresses and `@domains` an admin lists, each address an artifact invitation was sent to, the addresses on `CREATORS`, and anyone who has signed in on the host by email before. Every address gets a code while the host has never had an admin, so the first admin can sign in to claim `/setup`. An admin can switch the host from invite-only, the default, to open, and back, without a deploy; the operations are `getAdmission`, `setAdmissionMode`, `admitEmail` and `removeAdmission` (MCP tools `get_admission`, `set_admission_mode`, `admit_email` and `remove_admission`). Removing an address disables nobody. On a single host with `access` or `oidc`, the identity provider decides who signs in.

### Google on a managed deployment

Keep `identity.provider` set to `access` and keep the original `identity.access` settings. Do not add `identity.service` or `identity.oidc`. Register a Google web client with the redirect URI `https://auth.<tenancy.domain>/auth/oidc/callback/oidc`. Reserve that hostname for sign-in; never reuse an existing tenant's origin. Here is the `tenancy` block for a fictional installation:

```jsonc
"tenancy": {
  "domain": "hosts.example",
  "google": {
    "service": { "worker": "bricole-google", "secret": { "secret": "AUTH_SECRET" } },
    "clientId": "fictional.apps.googleusercontent.com",
    "clientSecret": { "secret": "OIDC_CLIENT_SECRET" }
  }
}
```

Export `OIDC_CLIENT_SECRET` in the shell that runs the first deploy. The operator creates a D1 database and a private Worker named after `tenancy.google.service.worker`. Only that Worker receives the Google client secret and the generated `AUTH_SECRET`. The host binds it as `GOOGLE_IDENTITY`, not `IDENTITY`. Adding Google does not convert existing Access hosts.

- **New installation:** preview with `plan --new`, then use `deploy --new --save` to record both resource IDs.
- **Existing managed Access installation:** keep the pinned `resources.oauthKv`. Both commands check that the control origin confirms `auth` is free. If the Worker predates this check, upgrade without Google first. Run `plan`, then `deploy` without `--new` or `--save`. Add the printed D1 UUID as `tenancy.google.service.database` before the next run.

Optional `tenancy.slugSuffix` restricts tenant slugs to those ending in a hyphen followed by the specified 1–31 lowercase letters or digits, for example `-pilot`. Set it at installation. An upgrade cannot add, change or remove it. On promotion into the original workspace zone it is required and scopes the new workspace routes. Otherwise the routes remain wildcards.

Keep untrusted apps on a separate registered domain from sign-in. To [share a zone](https://docs.bricole.app/docs/operator-configuration/#sharing-a-zone) with trusted apps, give both roles the same zone and set `tenancy.trustedApps` to `true` at installation or promotion. The operator checks for collisions and reuses existing wildcard coverage. Omit the flag for separate zones.

### Organization sign-in on a managed deployment

`tenancy.organization` lets your own identity system admit people to each workspace. It takes an issuer and the name of a private Worker that you have already deployed in the same account:

```jsonc
"tenancy": {
  "domain": "hosts.example",
  "organization": { "issuer": "https://id.example", "worker": "existing-private-worker" }
}
```

The operator sets `MANAGED_ORGANIZATION_ISSUER` on the host and binds the Worker as `ORGANIZATION_IDENTITY`. It reads the Worker's deployment status, but never deploys it or gives it a secret. Keep `identity.provider` and the Access settings as they are. The block cannot be combined with `tenancy.google`. Add it at installation, promotion or a later upgrade. After that, no flag can change or remove it. The [organization sign-in guide](https://docs.bricole.app/docs/operator-configuration/#managed-organization-sign-in) covers the adapter contract, provisioning and limits.

## Usage

The admin Usage page (`/usage`) reads Cloudflare's GraphQL Analytics API live; the host stores none of it. It needs a read-only token, so it is opt-in:

```jsonc
"resources": { "oauthKv": "<the OAuth KV namespace ID>" },  // required with analytics
"analytics": {
  "token": { "secret": "CLOUDFLARE_ANALYTICS_TOKEN" },  // a reference; never the value
  "namespaces": { "artifacts": "<the Artifact class's namespace ID>", "directory": "<the Directory class's>" }
}
```

Create an API token with the single permission **Account Analytics: Read** on the file's account, and export it as `CLOUDFLARE_ANALYTICS_TOKEN` in the shell that runs `deploy`; the deploy that first needs it uploads it as a host secret. The two Durable Object namespaces exist from the host's first deploy on, so `analytics` is added after it. Their IDs are on the dashboard's Durable Objects page, or in `GET /accounts/<account>/workers/durable_objects/namespaces` under the host Worker's `script` and the classes `Artifact` and `Directory`. The page reads both whatever their traffic, storage included. The deploy passes the file's `account`, `worker`, `resources.oauthKv` and the two namespaces to the host as the variables `CLOUDFLARE_ANALYTICS_ACCOUNT`, `_WORKER`, `_KV`, `_ARTIFACTS` and `_DIRECTORY`. A file without `analytics` needs nothing, and its page says usage is not set up.

Removing `analytics` and deploying turns the page off: every deploy replaces the host's variables, and the page needs all five with the token. The token stays a secret on the Worker until you delete it with `bricole-operator wrangler -- secret delete CLOUDFLARE_ANALYTICS_TOKEN --name <worker>`, and revoke it in the dashboard. To rotate it: `secret put` under the same name. The [development settings](../../sites/docs/content/docs/developer-configuration.mdx#usage-and-cost-cli) say what the page reads.

## Limits

The optional `limits` block sets the host's policy limits: how large a file, revision or artifact may be, how long logs are kept, how long sessions, visits, invitations and tokens last, and how sign-in codes and share-link passwords are throttled. It has the groups `publish`, `retention`, `lifetimes` and `throttles`, and every key is optional; an omitted key keeps its default. Each value is a whole number, with its unit in its name (`fileBytes`, `logAgeSeconds`, `probeCpuMs`). Every example lists every key, commented out at its default, with what it limits:

```jsonc
"limits": {
  "publish": { "fileBytes": 10485760 },       // one file: 10 MiB in place of 25 MiB
  "retention": { "logAgeSeconds": 259200 }    // logs kept 3 days in place of 7
}
```

`check` refuses, before anything deploys, an unknown group or key, a value that is not a whole number, and a value past its bound, naming the key: `fileBytes` stays within one RPC message, `revisionBytes` within `artifactBytes`, `artifactBytes` within a Durable Object's storage, and one publish request's manifest and inline files within one RPC message. It then prints every effective limit, marking the ones the file sets. The deploy passes the keys the file sets, and only those, to the host as the variable `LIMITS`, compact JSON grouped as in the file; on the `email` provider, the identity Worker gets the four `throttles.code*` keys it applies to the codes it mails, the same way. A file without the block, or with an empty one, writes no `LIMITS`, so its Workers deploy as before.

A changed limit takes effect on the next deploy. Lowering one refuses new writes only: stored files and revisions stay, and a rollback to a stored revision still works. Lowered retention drops older log entries at the next prune. An expiry already stamped on a session, visit, link or invitation keeps its end.

## `deploy`

`bricole-operator deploy [--config <file>] [--new [--save]] [--accept-change]` installs a host with `--new` and upgrades it on every later run; in a checkout, `bun run operator deploy --config <file>` is the same command. In order:

1. Takes `.bricole-operator/<account>-<worker>.lock` beside the operator file, created exclusively. A second real deploy of the same installation from that folder is refused while it exists. A killed run leaves it behind, and the refusal says to delete it.
2. Deletes and reports `.bricole-operator/run-<pid>-*` folders and temporary `bricole-operator-secrets-<pid>-*` folders whose process is gone. A live run's folder is left alone.
3. Runs `check`, and stops if it fails.
4. Writes this run's configurations to its own folder, `.bricole-operator/run-<pid>-<unique suffix>/`, which no other invocation writes and which is deleted when the run ends.
5. Reads the account, before any write: each Worker's active version (`deployments status`, then `versions view`) and secrets (`secret list`), the zone and route owners, the KV namespaces, the D1 databases and applied identity migrations, and Email Sending for the sender's domain. On an upgrade whose file carries `legacyMigrations`, it also reads the host's Durable Object migration tag. `versions view --json` reports it at `resources.script_runtime.migration_tag`. The guard uses Wrangler's own credential (`wrangler auth token --json`, captured, never printed) to read zones, routes, custom domains and the Worker service's migration tag.
6. Plans (`src/deploy/plan.ts`) and prints the steps and any refusal. A refusal stops the run before any write.
7. Decides everything it can locally before the first write: the final configurations with placeholders for IDs a create will return, their KV and D1 bindings, and every secret value.
8. Creates unpinned resources on `--new`, or the unpinned identity database when adding managed Google. Each ID comes from the creation's own output, checked for its shape, and is printed to add to the file. With `--save`, the operator writes each ID into the original JSONC file before the next write. It stops on a changed file or a save failure. Add the printed ID manually if needed and inspect `plan --new` before retrying.
9. On first deployment, prints `OPERATOR_TOKEN` and, for a single host only, the `/setup` URL and setup code on separate lines.
10. Applies the identity database's new migrations, deploys the identity Worker, then the host, each tagged with the release: the bundle's `host-v<version>`, or from a checkout `host-v*` at a tag and a commit ID otherwise.
11. For managed deployments, verifies `/healthz` on the control origin and, with Google enabled, on the auth origin. For a single host, prints the line that connects an agent, then waits up to three minutes for `/healthz` and the OAuth issuer. If either does not answer, it prints both `curl` checks and exits 1: deployed, not verified.

**Refusals.**

- **The Worker and the flags.** An unreadable config version. No host Worker without `--new`, or one with it. A Worker that exists with no active deployment: the refusal prints the recovery, `versions list` then `versions deploy <version-id>@100%` through the pass-through, which keeps its secrets because they belong to the Worker.
- **The release.** A deployed host or identity Worker carrying a newer `host-v*` tag than the checkout, or a known commit outside its ancestry. An unresolved commit produces a warning that the release order is unknown. The installed package has no history to resolve one in. It orders `host-v` tags by version, counting a `git describe` tag (`host-vX.Y.Z-N-gSHA`) as after X.Y.Z, and refuses any deployed release it cannot order, such as a bare commit, a `-dirty` build, or the same tag built from another commit or other bytes (the deploy message names the commit and the bundle's `release.json` digest): deploy that installation from a checkout containing the commit. Traffic split between versions.
- **Resources.** On `--new`: `legacyMigrations`; a KV namespace titled `<worker>-oauth` or a D1 database named after the identity Worker that the file does not pin, since a name does not prove it is this installation's; an existing identity Worker without `--accept-change` (an interrupted first run). On an upgrade: a missing identity Worker, an unpinned resource or an ID the account lacks. Adding Google to managed Access is the exception: the new private Worker and D1 database follow the first-install checks.
- **Durable Object classes.** The only class change allowed is adding `HostRegistry` during explicit promotion. The command never deletes a class. It refuses:
  - a generated `exports` entry with `"state": "deleted"`
  - any other difference between the classes the deployed host binds for itself and the classes the release declares
  - an unreadable class binding
  - with `legacyMigrations`, a host migration tag that is not its last tag: absent from the history, which would make Wrangler apply every tag again, or followed by pending tags
- **Organization sign-in.** An adapter Worker without an active deployment. A changed or removed issuer or adapter Worker, even with `--accept-change`.
- **Bindings.** A changed `OAUTH_KV`, `IDENTITY`, `SIGN_IN_PROVIDER`, identity `DB` or `OIDC_ISSUER` without `--accept-change`. An unreadable one, always. Even with `--accept-change`, managed deployments refuse changed zones, trust settings or sign-in provider, removal or replacement of an existing slug restriction or Google service, and changes to the Google callback origin, client ID, issuer or database.
- **Secrets and variables.** A required secret missing on an existing Worker that the command would have to generate, or an operator-supplied one in neither the Worker nor the shell. A generated variable named like a secret on its Worker. Email Sending off for the sender's domain.
- **Reads.** Any read that fails, other than Wrangler's structured "Worker not found" failure (API code 10007, read from its output file). Any answer in a shape this release does not read: a malformed or repeated ID, a repeated binding or secret name, a non-`secret_text` secret, or a sender answer naming another domain.

**Secrets.** [`src/providers.ts`](src/providers.ts) says where each comes from:

- **Generated:** `OPERATOR_TOKEN`, `SETUP_CODE` and `AUTH_SECRET`, 32 random bytes each, on the Worker's first deploy only.
- **The file:** `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, uploaded when missing, and again only with `--accept-change`. Promotion uploads a separate `MANAGED_ACCESS_TEAM_DOMAIN` and `MANAGED_ACCESS_AUD` once. Neither pair is rewritten on promoted upgrades, and `--accept-change` cannot rebind storage or identity there.
- **The shell's environment,** under the secret's own name: `OIDC_CLIENT_SECRET`, and with `analytics` `CLOUDFLARE_ANALYTICS_TOKEN`.

Values travel in a JSON file, mode 0600, in a fresh 0700 folder under the system temp folder, passed to `wrangler deploy --secrets-file` and deleted when it returns. They never appear in arguments, and only the token and setup code are printed. Every child process the command starts (the builds, git, Wrangler, `login` and the pass-through included, all through `src/process.ts`) runs without any variable named like a secret of an installation, so an exported `OIDC_CLIENT_SECRET` is read by the command alone; `secret put` takes its value from stdin. `CREATORS` is yours to set: `bricole-operator wrangler -- secret put CREATORS --name <worker>`.

**Wrangler's logs.** Every call runs with these settings, and with secret names and inherited output-file settings removed from its environment:

- `WRANGLER_LOG_SANITIZE=true`, which hides request bodies, the deploy's multipart upload with its secrets among them.
- `WRANGLER_WRITE_LOGS=false`. Otherwise Wrangler appends every debug line to a file under `WRANGLER_LOG_PATH`, by default the `logs/` folder of its global configuration (`~/.wrangler/logs/`, or the `.wrangler/logs/` folder under your platform's configuration directory).
- `WRANGLER_LOG=log`, whatever the shell sets.

Reads write Wrangler's structured output to a file in the run's folder, which is read and then deleted.

**Preview with `bricole-operator plan`.** After `check`, sign in with `login` and complete the printed setup. Run `plan --new` before installing or `plan` before upgrading. It compares the file and release with the real account, lists the proposed writes and reports the rollback effects: the migration sources, manifest validators and Worker configuration sources changed since the deployed release, and the oldest verified rollback target: the oldest release in an unbroken run of earlier releases whose surfaces match this one. A checkout reads both from its Git tags; an installed package looks the deployed release's tag up in its `release.json`. A deployed release the record lacks, such as a development build, is reported as unavailable. A refusal exits 1. Use `--json` for one object, `--verbose` for the refusal conditions, or `--accept-change` to preview an acknowledged change.

**Verified on existing installations.** On December 1, 2026, both hosts upgraded through the operator and converted to `exports` with their Durable Object namespace IDs intact. The upgrades exercised the account reads, D1 migration check, deployment and closing checks. Creating resources on a fresh account, substituting the returned IDs and uploading first-install secrets with `--secrets-file` still need a first-install trial.

## `wrangler` and `login`

`bricole-operator wrangler [--config <file>] -- <wrangler arguments>` runs the pinned Wrangler with `CLOUDFLARE_ACCOUNT_ID` set to the file's account. Everything after `--` goes to Wrangler untouched, its own `--config` and `-c` included. It refuses a Wrangler configuration Wrangler would read whose `account_id` differs, an inherited `CLOUDFLARE_ACCOUNT_ID` naming another account, and `--temporary`. `bricole-operator login` is the pinned Wrangler's `wrangler login`.

## `admin`

`bricole-operator admin <command> [--config <file>]` runs the break-glass commands over the host's `/admin/` routes against `https://<domains.host>`: `actor list`, `actor add <label> [--can-create]`, `role <act_…> --role member|creator|admin`, `token <act_…>`, `connections <act_…>`, `revoke <act_…> [--connection <con_…>]`, `disable <act_…>` and `enable <act_…>`. The operator token is read from `OPERATOR_TOKEN` only, after the command line, so a typo is reported as a typo; it is never an argument. Each prints the host's JSON answer.

In a checkout, `bun run admin <command>` (`tools/admin.ts`) runs the same commands against `BRICOLE_URL` (default `https://localhost:8787`; http only to localhost, and never past a redirect), taking the token from `OPERATOR_TOKEN` or, for localhost, `apps/host/.dev.vars`. It hands the CLI that host in `BRICOLE_OPERATOR_ADMIN_URL`, which the CLI obeys only when started by the wrapper from a checkout; anywhere else the variable is refused, so the operator token goes only to the host the operator file names. The wrapper refuses `--config`, which would name a second target.
