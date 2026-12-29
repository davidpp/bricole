# @bricole/host

## 0.6.0

### Minor Changes

- 725b89f: Change the role a shared or company workspace gives people on first sign-in with `PUT /operator/hosts/{id}/default-role`. People who have already signed in keep their role.
- a2e95ca: Admit people to a shared workspace by the exact domain of their Google-verified email without claiming the domain in DNS. The host registry migration sets a rollback floor.
- 3fd4b18: Upload files larger than one request in parts. An operator sets `limits.publish.largeFileBytes` to allow them; the default, 0, keeps today's limit. `bricole publish` sends such files in parts and continues from what the host already holds. Stored files answer byte ranges, and large ones are streamed. The artifact migration sets a rollback floor.
- ab53bd3: Sign in once with Google to open a single matching workspace automatically or choose among several. Switch workspaces for ten minutes without another Google prompt. Workspace permissions and sessions remain independent.
- 17314d7: List every managed workspace with `GET /operator/hosts` and review recent control changes with `GET /operator/audit` on the control origin. Both are paginated and need the operator token. The audit trail keeps the newest 10,000 entries without names, addresses or request details. The host registry migration sets a rollback floor.
- 026cc06: Let a backend reserve and look up organization workspaces without the operator token. Set the optional `PROVISIONING_TOKEN` secret on the host Worker. It grants no other operator route, and the host turns off its operator routes if both tokens have the same value.
- 17314d7: Turn off public websites across a managed installation with `tenancy.publicWebsites: false`. Released websites, their aliases and public POST paths stop answering and new releases are refused, while private artifacts keep working. Set it to `true` to serve the released revisions again. Older host releases ignore the setting, so it is a rollback floor.
- 725b89f: Let everyone signed in to a workspace view an artifact, or also comment and write app data, without a grant each. Owners choose it under **Share → Everyone in this workspace** or with `set_workspace_access`. The artifact migration sets a rollback floor.
- 17314d7: Limit how many app runs each managed workspace starts per UTC minute with the optional `tenancy.appRunsPerMinute`. Omit it for unlimited; zero stops app runs. A refused run spends neither the minute nor the monthly allowance. Existing files and single-host installations are unchanged.

### Patch Changes

- eca660b: Keep agents connected to a managed Google workspace for 30 days after their person last signed in, instead of ending every connection 24 hours after approval. Signing in again extends connections that still work. Service tokens still last 24 hours. Disable people in People when they leave, since Google does not report a suspended account.
- ab1bbc3: Name ZACT by product when it asks to act as you, instead of by the domain of its client document.
- f24dae8: Managed workspace admins can see monthly admission counts and quota limits in Admin Usage, including the next UTC reset. Cloudflare analytics remain available on single-host installations.
- b41a8be: Choose Sign out from your avatar menu to end this browser’s session in the current workspace. On managed Google workspaces, Bricole also forgets the account it remembered for switching workspaces without signing you out of Google.

## 0.5.0

### Minor Changes

- 5d02c96: MCP and `bricole call` now share explicit tool names, argument guidance and compact artifact inspection. Previous tool names still work, but inspection returns callable names instead of HTTP operation details. Unknown top-level arguments are rejected before a change can take effect.
- 734b3af: Add shared Google sign-in for managed personal and company workspaces, with DNS ownership checks, Google Workspace membership and invitation policies. Limit new sign-ins by client and workspace, and refuse upgrades that could displace existing hosts. Registry and directory migrations set a rollback floor; managed Google sessions and agent credentials have absolute lifetimes.
- d76815e: Recover a workspace reservation by exact external ID with an authenticated POST to `/operator/hosts/lookup` on the control origin.
- b374892: Choose `originLabel: "slug"` at workspace reservation to give artifacts, websites and shared views shorter organization-specific addresses under a single wildcard. Existing addresses are unchanged.

  The registry migration is a rollback floor, even for installations that keep the default addresses.

- d1f64c2: Provision ownerless workspaces backed by an existing private organization identity Worker. Browser and agent credentials last at most five minutes, and the registry migration sets a rollback floor.
- fc0cd6b: Provision isolated personal hosts on one new Cloudflare Access deployment. Existing single-host installations keep their storage addresses and configuration. The managed HostRegistry Durable Object and host-scoped storage establish a rollback floor for managed deployments.
- 86f935e: Promote a single-host installation to managed workspaces in place. Use `plan --promote` and `deploy --promote` with `tenancy.promotion` to retain the original workspace’s URLs, identity and data while adding isolated workspaces on separate domains.
- f9f0aec: Reuse a Cloudflare zone at installation or promotion with `tenancy.trustedApps: true`. Scope new workspace names with `tenancy.slugSuffix` when reusing the original workspace zone. Keep untrusted apps on a separate registered domain from sign-in.
- 5b5501b: Cap how often app server code runs per managed workspace each month. Add the optional `appRuns` allowance to `tenancy.monthlyQuota` or a workspace override; the quota response now reports `appRuns` usage. Existing files, overrides and single-host installations are unchanged and uncapped.

  The new quota ledger and override fields are a rollback floor. A PUT without `appRuns` keeps the current effective run limit.

- 12ebdf3: Set monthly authoring quotas per managed workspace. Configure a deployment default and use the operator API to inspect usage, replace a workspace’s limits or restore the default. Single-host installations are unchanged.

## 0.4.1

### Patch Changes

- 0952d9f: Apps can copy to the clipboard with navigator.clipboard: the host's app frame now grants clipboard-write.

## 0.4.0

No changes in this release.

## 0.3.0

### Minor Changes

- 484af57: The host's HTTP API, `<origin>/api`, accepts a person's sign-in: an OAuth access token issued for exactly that resource, as `bricole login` gets one. It is a third protected resource beside `/mcp` and each artifact's `/a/{id}/mcp`, and a token for one of them is refused at the others. Any client may ask for it; an authorization request that names no resource is still for `/mcp`, and existing `/mcp` grants keep refreshing. At `/api`, an `Authorization` header that is neither a `pat_` nor a `ppc_` bearer is judged as such a token and never falls back to the browser session. A signed-in token reaches what its person's artifact roles and approved scopes allow. Creating an artifact needs a host role that may create and `bricole:write`. Every other host action answers `403 insufficient_scope` to it, even for an admin whose role allows it, as over `/mcp`. A bearer that is not shaped like a token the host issued answers `401` at `/api`, `/mcp` and each `/a/{id}/mcp` before any lookup.

  The host registers its own public client for the CLI. `GET /oauth/cli` answers `{"client_id": "…"}`. One request creates the client, with the one redirect `http://127.0.0.1/callback` at any port and no secret, and directory migration 21 keeps its ID; requests that arrive meanwhile wait for it, and answer `503 unavailable` with `Retry-After` if it takes more than a few seconds. The consent page, Connected agents and People name it "Bricole CLI", and a connection at `/api` reads as acting on the host.

### Patch Changes

- 223b261: The host administration operations' help, served at `GET /api` and in the MCP tool list, says they need a `pat_` token or this host's pages in a browser, where it said a signed-in session, which a `bricole login` sign-in is not.

## 0.2.0

### Minor Changes

- 26c1c04: Email sign-in is invite-only: the host sends a code only to an address an admin admitted (one address or an `@domain`), an address an artifact invitation was sent to, an address on `CREATORS`, or someone who has signed in by email before, and refuses any other before mail is sent. Until the first admin has signed in, any address is sent a code. Admins read and change admission with `getAdmission`, `setAdmissionMode`, `admitEmail` and `removeAdmission`, and can open the host to every address. Directory migration 20 adds the admission tables and keeps each existing email sign-in's address; it is a rollback floor.
- 3d74216: The host enforces its installation's publish limits from the `LIMITS` var, compact JSON grouped like the limits module and holding only overrides, and `GET /api` answers the values it enforces under `limits`. An invalid value makes every request answer 503 naming the key. A lowered limit refuses new writes only: a rollback is never refused for size, `publish.fileBytes` applies only to bytes that arrive, `publish.artifactBytes` only to a publish that adds bytes, and a based instance's move to a new base revision is not judged. Refusals state the effective number. New bundle bytes are stored in 7 MiB rows instead of 1 MiB; bytes already stored read back as before.
- c5cc329: The host follows its installation's `retention`, `lifetimes` and `throttles` limits: log retention and message length, browser sessions, share-link visits, how far ahead a link may expire, the password throttle, live visits per link, invitations, OAuth access and refresh tokens, publish credentials and the tool probe. The identity Worker follows `throttles.code*` for emailed sign-in codes. Defaults are unchanged. A lowered lifetime applies to what starts afterwards: sessions, visits, invitations, credentials and OAuth grants keep the end they were given, and lowered log retention drops older entries at the next write. Descriptions that stated these numbers name the key, whose value `GET /api` answers under `limits`.

  `retention.orphanBlobSeconds` is no longer a limit: an upload no revision lists is kept a day, as before. OAuth lifetimes are at least 60 seconds, password waits at most an hour, `probeTools` at most 100, `logMessageBytes` at least 64, and `logEntries` with `logMessageBytes` must fit one RPC message.

- a8ce088: On a host that signs people in by email, the People page shows who can sign in: admins admit an address or an `@domain`, remove one, and switch between invite only and open, with a confirmation before opening sign-in to every address. Admitting someone sends no mail; the page says to share the host's address.

### Patch Changes

- 719204d: An MCP tool argument that is the whole request body is now required in the tool's input schema when the body requires a field: `define_property` lists `definition` as required, and `call_tool`'s `arguments` stays optional. The platform MCP server's instructions say that `discover` lists an artifact's own tools under `tools.list`.
- 7d7e458: The share link's `password` argument is marked `writeOnly` in the schemas `GET /api` and MCP `tools/list` serve, so a client can treat it as a secret. Ten operation descriptions now open with one whole sentence of at most 120 characters, the line a one-per-operation listing shows; what each says is unchanged.
- 3e4ebc6: The properties page's empty state names `bunx bricole call define_property`, or the `define_property` tool over MCP, as the way a host admin defines the first property.
- 9ed1c49: The SDK, shell and host now read the same bounds for presence timing, event payloads, labels and comment selections. Their wire formats, sizes and lifetimes stay the same.

## 0.1.0

- First release of the host, its identity Worker and the operator command that installs, checks and upgrades them on your Cloudflare account. This release is tagged `host-v` with the operator's version, and the operator refuses to deploy an older release over it.
