# HTTP operations

**Generated** from the operation definitions in `packages/protocol/src/operations/` and the error registry in `packages/protocol/src/errors.ts` by `bun tools/reference.ts`. `bun run reference:check` fails when this page is stale, so change the definitions, never this page.

## Calling them

- **Over HTTP** each operation is its route below. `GET /api` lists them all with their body schemas, and needs no credential.
- **Over MCP** the authoring server is `POST /mcp`. Each operation with a tool takes its path, query and body fields, and `expectedRevision` for a precondition, as one flat arguments object. Unknown top-level arguments are rejected before execution. Over MCP and the CLI, `inspect_artifact` returns only callable tool names in `operations` and preserves the artifact's own schemas under `tools.list`. A success is `structuredContent` with the same JSON as text, its status in `_meta["bricole/status"]` and named headers in `_meta["bricole/headers"]`; bytes are one embedded resource; an empty `204` is `{}` and "Done.". A refusal is `isError` with the same body as over HTTP.
- **From a shell** `bricole call <tool>` runs an operation by its MCP tool name, each argument a flag (`--<argument> <value>`), or the whole arguments object, the same one an MCP client sends, from a file with `--input <file>` or from stdin with `--input -`. An argument whose schema says `writeOnly`, such as a share link's `password`, is a secret: it is never taken as a flag and travels only in the `--input` document.
- **Credentials.** `/api` takes a browser session, `Authorization: Bearer pat_…`, an OAuth access token issued for exactly `<origin>/api`, which `bricole login` gets, or a publish credential `Bearer ppc_…` from `mintPublishCredential`, which works only for `uploadBlob`, `uploadBlobPart` and `publish` on the artifact it was minted for. `/mcp` and an artifact's `/a/{id}/mcp` take a `pat_` token or a connected agent's OAuth access token issued for exactly that server, never a session; a token issued for one of the three resources is refused at the other two. An artifact's `POST /a/{id}/tools/{name}` and `GET /a/{id}/events` take a `pat_` token only: a session, a `ppc_` credential or an OAuth token there answers `401`. A request with an `Authorization` header is judged by that header alone, never by a cookie. A disabled actor's credentials of every kind answer `401`, as an unknown one does. A browser mutation also sends this host's `Origin` and `X-Bricole-CSRF`. A `401` names its challenge in `WWW-Authenticate`, and on an MCP server its resource metadata.
- **An artifact's tools over HTTP**: `POST /a/{id}/tools/{name}` calls one tool, the body its arguments as a JSON object of at most 1 MiB, or none. It answers `200` with `{content, structuredContent?}` and the `Bricole-Revision` header, and a tool that answers an error `422 tool-error`. `discover` names this route as `tools.http` when the artifact has tools and `discover` is asked with a `pat_` token. The same tools answer through `callTool` and `/a/{id}/mcp`, with the credentials those take.
- **An artifact's events**: `GET /a/{id}/events` opens its event stream as a WebSocket (`Upgrade: websocket`); without the upgrade it answers `400 invalid-request`, and on an artifact whose head does not declare live `409 live-off`. `discover` names it as `events` only where the head declares live. Delivery is at most once and nothing is replayed.
- **One artifact's operations** for one credential: `GET /api/artifacts/{artifact}/operations`, or `GET /a/{artifact}` without asking for HTML.

## Identifiers

| Thing | Shape |
| --- | --- |
| Artifact | `art_` and 26 lowercase base32 characters, stable for the artifact's life; its address is `/a/{id}` |
| Actor | `act_` and 26 lowercase base32 characters, the same on every artifact of the host |
| Revision | a positive integer; its strong ETag is `"r<n>"` |
| Comment, connection, token | `cmt_`, `con_` and `tok_`, each with 26 lowercase base32 characters |
| Digest | `sha256:` and 64 lowercase hex digits, the SHA-256 of a file's bytes |
| Service-agent token | `pat_` and 43 base64url characters: a bearer secret, never in a URL, log, document or commit |
| Publish credential | `ppc_` and 43 base64url characters: a bearer secret from `mintPublishCredential`, good for up to `lifetimes.publishCredentialSeconds`, and only while the connection, token or session that minted it stands, for `uploadBlob`, `uploadBlobPart` and `publish` on the one artifact it was minted for; never in a URL, log, document or commit |

## Operator routes

These break-glass bootstrap routes take `Authorization: Bearer <OPERATOR_TOKEN>` and run the host operations below as the operator, who names no actor, so nothing they revoke names who revoked it. `bun run admin` wraps them: `GET` and `POST /admin/actors` (`{label, canCreate?}`, or `{label, hostRole}`), `PUT /admin/actors/{actor}/role` (`{role}`; the first admin claims the host at `/setup` instead, and an admin named here closes that claim), `POST` and `GET /admin/actors/{actor}/tokens`, `DELETE /admin/actors/{actor}/tokens/{token}`, `GET` and `DELETE /admin/actors/{actor}/connections` (every connection; `DELETE` revokes all it still has), `DELETE /admin/actors/{actor}/connections/{connection}`, `POST /admin/actors/{actor}/disable` and `POST /admin/actors/{actor}/enable`, and `POST /admin/listing/backfill` (`{artifacts}`).

A person disconnects their own agents with `POST /connections/disconnect`, a form from their browser session only: `csrf`, and `connection` (one `con_` ID, or absent for all). Otherwise only an admin revokes a connection, with `revokeConnection` or `revokeConnections`, which name the admin as `revokedBy`.

## Roles

`viewer` < `contributor` < `editor` < `owner`: each role holds every action of the one before it. [The action definitions](../apps/host/src/domain/actions.ts) gives each role's actions. A delegated token needs the scope of each action it uses:

| Action | Scope |
| --- | --- |
| `artifact.read` | `bricole:read` |
| `people.list` | `bricole:read` |
| `comments.read` | `bricole:read` |
| `comments.write` | `bricole:write` |
| `comments.resolve` | `bricole:write` |
| `properties.write` | `bricole:write` |
| `data.read` | `bricole:read` |
| `data.write` | `bricole:write` |
| `data.writeAll` | `bricole:write` |
| `artifact.publish` | `bricole:write` |
| `grants.manage` | `bricole:share` |
| `artifact.base` | `bricole:write` |

## Host roles

`member` < `creator` < `admin`, one per actor: every signed-in actor is a member, a creator holds `artifacts.create`, and an admin also holds `actors.manage`, `credentials.manage`, `host.maintain`, `properties.define`, `listing.grant`. A host gate decides the host role first, then the scope: `artifacts.create` needs `bricole:write` of a delegated token, and no delegated connection may take the other host actions, which answer `insufficient_scope` to it.

## Limits

**Policy limits** are an installation's to set, each within its bounds; an operator sets them in its operator file, and a host with an invalid value answers every request `503 unavailable` naming the key. `GET /api` answers the values a host enforces under `limits`, and the operations below name these keys rather than numbers. Lowering one refuses new writes only: a publish whose manifest equals a stored revision's is a rollback, which no size limit judges; `publish.fileBytes` applies to bytes that arrive, at upload or inline, never to a file the manifest lists that the artifact already holds; `publish.artifactBytes` refuses only a publish that adds bytes; and a based instance's move to a new base revision is not judged.

| Key | Default | Unit | At least | At most |
| --- | --- | --- | --- | --- |
| `publish.fileBytes` | 25 MiB | bytes | 1 | `derived.rpcPayloadBytes`, 32,704 KiB |
| `publish.largeFileBytes` | 0 bytes | bytes | 0 | `ceilings.doStorageBytes`, 10 GB |
| `publish.filesPerRevision` | 5,000 | count | 1 | none |
| `publish.revisionBytes` | 100 MiB | bytes | 1 | `publish.artifactBytes` |
| `publish.artifactBytes` | 1 GiB | bytes | 1 | `ceilings.doStorageBytes`, 10 GB |
| `publish.inlineBytes` | 4 MiB | bytes | 1 | none |
| `retention.logEntries` | 1,000 | count | 1 | none |
| `retention.logAgeSeconds` | 7 days | seconds | 1 | `derived.durationSeconds`, 50,000,000 days |
| `retention.logMessageBytes` | 2 KiB | bytes | 64 | `ceilings.doRowBytes`, 8 MB |
| `retention.pageLogEntries` | 100 | count | 1 | none |
| `lifetimes.sessionSeconds` | 1 day | seconds | 1 | `derived.durationSeconds`, 50,000,000 days |
| `lifetimes.visitSeconds` | 30 days | seconds | 1 | `derived.durationSeconds`, 50,000,000 days |
| `lifetimes.protectedVisitSeconds` | 1 day | seconds | 1 | `derived.durationSeconds`, 50,000,000 days |
| `lifetimes.maxLinkSeconds` | 366 days | seconds | 86400 | `derived.durationSeconds`, 50,000,000 days |
| `lifetimes.invitationSeconds` | 7 days | seconds | 1 | `derived.durationSeconds`, 50,000,000 days |
| `lifetimes.oauthAccessSeconds` | 1 hour | seconds | 60 | `derived.durationSeconds`, 50,000,000 days |
| `lifetimes.oauthRefreshIdleSeconds` | 30 days | seconds | 60 | `derived.durationSeconds`, 50,000,000 days |
| `lifetimes.publishCredentialSeconds` | 15 minutes | seconds | 1 | `derived.durationSeconds`, 50,000,000 days |
| `throttles.passwordFreeFailures` | 5 | count | 0 | none |
| `throttles.passwordFirstWaitSeconds` | 30 seconds | seconds | 1 | `fixed.passwordWindowSeconds`, 1 hour |
| `throttles.passwordLongestWaitSeconds` | 15 minutes | seconds | 1 | `fixed.passwordWindowSeconds`, 1 hour |
| `throttles.passwordFailuresPerHour` | 30 | count | 1 | none |
| `throttles.liveVisitsPerLink` | 1,000 | count | 1 | none |
| `throttles.codeExpirySeconds` | 5 minutes | seconds | 1 | `derived.durationSeconds`, 50,000,000 days |
| `throttles.codeAttempts` | 3 | count | 1 | none |
| `throttles.codeRequests` | 3 | count | 1 | none |
| `throttles.codeWindowSeconds` | 1 minute | seconds | 1 | `derived.durationSeconds`, 50,000,000 days |
| `throttles.probePages` | 10 | count | 1 | none |
| `throttles.probeTools` | 100 | count | 1 | `fixed.registryTools`, 100 |
| `throttles.probeCpuMs` | 2 seconds | milliseconds | 1 | `ceilings.loaderCpuDefaultMs`, 30 seconds |

One publish request crosses to the artifact's object in one RPC message, so `publish.filesPerRevision` × 2 KiB per manifest entry plus `publish.inlineBytes` × 2, inline text serialized as UTF-16, may not pass `derived.rpcPayloadBytes`.

**Cloudflare's ceilings** bound them and no setting changes them. A ceiling's status says how it is known: `documented` on its source page, `inferred` from a documented neighbour, or `undocumented` but enforced. `derived.rpcPayloadBytes`, one RPC message less a 64 KiB allowance for its other arguments and framing, is 32,704 KiB.

| Ceiling | Value | Plan | Status | Checked | Source |
| --- | --- | --- | --- | --- | --- |
| `doStatementBytes` | 100 KB | `any` | documented | 2026-12-09 | https://developers.cloudflare.com/durable-objects/platform/limits/ |
| `doRowBytes` | 8 MB | `any` | documented | 2026-12-09 | https://developers.cloudflare.com/durable-objects/platform/limits/ |
| `doStorageBytes` | 10 GB | `workers-paid` | documented | 2026-12-09 | https://developers.cloudflare.com/durable-objects/platform/limits/ |
| `requestBodyBytes` | 100 MB | `zone-free-pro` | documented | 2026-12-09 | https://developers.cloudflare.com/workers/platform/limits/#request-and-response-limits |
| `rpcMessageBytes` | 32 MiB | `any` | documented | 2026-12-09 | https://developers.cloudflare.com/workers/runtime-apis/rpc/#limitations |
| `workerBytes` | 64 MiB | `any` | documented | 2026-12-09 | https://developers.cloudflare.com/workers/platform/limits/#worker-size |
| `loaderCodeBytes` | 64 MiB | `workers-paid` | inferred | 2026-12-09 | https://developers.cloudflare.com/dynamic-workers/api-reference/ |
| `loaderCpuDefaultMs` | 30 seconds | `workers-paid` | documented | 2026-12-09 | https://developers.cloudflare.com/dynamic-workers/usage/limits/ |
| `loaderCpuMaxMs` | 5 minutes | `workers-paid` | documented | 2026-12-09 | https://developers.cloudflare.com/dynamic-workers/usage/limits/ |
| `dynamicWorkersPerObject` | 10 | `any` | documented | 2026-12-09 | https://developers.cloudflare.com/dynamic-workers/platform/limits/ |
| `pbkdf2Iterations` | 100,000 | `any` | undocumented | 2026-12-09 | https://github.com/cloudflare/workerd/issues/1346 |
| `webSocketMessageBytes` | 32 MiB | `any` | documented | 2026-12-09 | https://developers.cloudflare.com/durable-objects/platform/limits/ |
| `subrequests` | 10,000 | `workers-paid` | documented | 2026-12-09 | https://developers.cloudflare.com/workers/platform/limits/#subrequests |
| `workerNameChars` | 255 characters | `any` | documented | 2026-12-09 | https://developers.cloudflare.com/workers/configuration/routing/workers-dev/ |
| `dateMs` | 100,000,000 days | `any` | documented | 2026-12-10 | https://tc39.es/ecma262/#sec-time-values-and-time-range |
| `workerVarBytes` | 5 KB | `workers-paid` | documented | 2026-12-09 | https://developers.cloudflare.com/workers/platform/limits/#environment-variables |

## Operations

| Operation | MCP tool | HTTP | Gate | Scope |
| --- | --- | --- | --- | --- |
| [`describe`](#describe) | none | `GET /api` | none | none |
| [`listArtifacts`](#listartifacts) | `list_artifacts` | `GET /api/artifacts` | artifact.read, per row | `bricole:read` |
| [`listProperties`](#listproperties) | `list_properties` | `GET /api/properties` | artifact.read, per row | `bricole:read` |
| [`defineProperty`](#defineproperty) | `define_property` | `PUT /api/properties/{key}` | host properties.define | none |
| [`setProperty`](#setproperty) | `set_artifact_property` | `PATCH /api/artifacts/{artifact}/properties/{key}` | properties.write | `bricole:write` |
| [`createArtifact`](#createartifact) | `create_artifact` | `POST /api/artifacts` | host artifacts.create | `bricole:write` |
| [`discover`](#discover) | `inspect_artifact` | `GET /api/artifacts/{artifact}/operations` | artifact.read | `bricole:read` |
| [`read`](#read) | `read_artifact` | `GET /api/artifacts/{artifact}` | artifact.read | `bricole:read` |
| [`readRevision`](#readrevision) | `read_revision` | `GET /api/artifacts/{artifact}/revisions/{revision}` | artifact.read | `bricole:read` |
| [`uploadBlob`](#uploadblob) | `upload_file` | `PUT /api/artifacts/{artifact}/blobs/{digest}` | artifact.publish | `bricole:write` |
| [`uploadBlobPart`](#uploadblobpart) | none | `PUT /api/artifacts/{artifact}/blobs/{digest}/parts` | artifact.publish | `bricole:write` |
| [`readBlob`](#readblob) | `read_file` | `GET /api/artifacts/{artifact}/blobs/{digest}` | artifact.publish | `bricole:write` |
| [`readPreview`](#readpreview) | `read_preview` | `GET /api/artifacts/{artifact}/preview` | artifact.read | `bricole:read` |
| [`publish`](#publish) | `publish_revision` | `PUT /api/artifacts/{artifact}` | artifact.publish | `bricole:write` |
| [`mintPublishCredential`](#mintpublishcredential) | `mint_publish_credential` | `POST /api/artifacts/{artifact}/publish-credentials` | artifact.publish | `bricole:write` |
| [`listPeople`](#listpeople) | `list_artifact_members` | `GET /api/artifacts/{artifact}/people` | people.list | `bricole:read` |
| [`grant`](#grant) | `grant_access` | `PUT /api/artifacts/{artifact}/grants/{actor}` | grants.manage | `bricole:share` |
| [`removeGrant`](#removegrant) | `revoke_access` | `DELETE /api/artifacts/{artifact}/grants/{actor}` | grants.manage | `bricole:share` |
| [`getWebsite`](#getwebsite) | `get_public_website` | `GET /api/artifacts/{artifact}/website` | grants.manage | `bricole:share` |
| [`setWebsite`](#setwebsite) | `set_public_website` | `PUT /api/artifacts/{artifact}/website` | grants.manage | `bricole:share` |
| [`setRelease`](#setrelease) | `set_release` | `PUT /api/artifacts/{artifact}/releases/{channel}` | artifact.publish | `bricole:write` |
| [`listReleases`](#listreleases) | `list_releases` | `GET /api/artifacts/{artifact}/releases` | artifact.base | `bricole:write` |
| [`getWorkspaceAccess`](#getworkspaceaccess) | `get_workspace_access` | `GET /api/artifacts/{artifact}/workspace-access` | grants.manage | `bricole:share` |
| [`setWorkspaceAccess`](#setworkspaceaccess) | `set_workspace_access` | `PUT /api/artifacts/{artifact}/workspace-access` | grants.manage | `bricole:share` |
| [`getShareLink`](#getsharelink) | `get_share_link` | `GET /api/artifacts/{artifact}/link` | grants.manage | `bricole:share` |
| [`setShareLink`](#setsharelink) | `set_share_link` | `PUT /api/artifacts/{artifact}/link` | grants.manage | `bricole:share` |
| [`resetShareLink`](#resetsharelink) | `reset_share_link` | `POST /api/artifacts/{artifact}/link/reset` | grants.manage | `bricole:share` |
| [`setLinkPassword`](#setlinkpassword) | `set_link_password` | `PUT /api/artifacts/{artifact}/link/password` | grants.manage | `bricole:share` |
| [`comment`](#comment) | `add_comment` | `POST /api/artifacts/{artifact}/comments` | comments.write | `bricole:write` |
| [`listComments`](#listcomments) | `list_comments` | `GET /api/artifacts/{artifact}/comments` | comments.read | `bricole:read` |
| [`resolveComment`](#resolvecomment) | `resolve_comment` | `PUT /api/artifacts/{artifact}/comments/{comment}/resolution` | comments.resolve | `bricole:write` |
| [`listEvents`](#listevents) | `list_events` | `GET /api/artifacts/{artifact}/events` | artifact.read | `bricole:read` |
| [`publishEvent`](#publishevent) | `publish_event` | `POST /api/artifacts/{artifact}/events` | data.write | `bricole:write` |
| [`listPresence`](#listpresence) | `list_presence` | `GET /api/artifacts/{artifact}/presence` | people.list | `bricole:read` |
| [`inspectStorage`](#inspectstorage) | `inspect_storage` | `GET /api/artifacts/{artifact}/storage` | artifact.publish | `bricole:write` |
| [`readRows`](#readrows) | `read_rows` | `GET /api/artifacts/{artifact}/storage/{table}` | artifact.publish | `bricole:write` |
| [`readLogs`](#readlogs) | `read_logs` | `GET /api/artifacts/{artifact}/logs` | artifact.publish | `bricole:write` |
| [`callTool`](#calltool) | `call_artifact_tool` | `POST /api/artifacts/{artifact}/tools/{name}` | artifact.read | `bricole:read` |
| [`listActors`](#listactors) | `list_actors` | `GET /api/host/actors` | host actors.manage | none |
| [`createActor`](#createactor) | `create_actor` | `POST /api/host/actors` | host actors.manage | none |
| [`setHostRole`](#sethostrole) | `set_host_role` | `PUT /api/host/actors/{actor}/role` | host actors.manage | none |
| [`disableActor`](#disableactor) | `disable_actor` | `POST /api/host/actors/{actor}/disable` | host actors.manage | none |
| [`enableActor`](#enableactor) | `enable_actor` | `POST /api/host/actors/{actor}/enable` | host actors.manage | none |
| [`issueToken`](#issuetoken) | `issue_token` | `POST /api/host/actors/{actor}/tokens` | host credentials.manage | none |
| [`listTokens`](#listtokens) | `list_tokens` | `GET /api/host/actors/{actor}/tokens` | host credentials.manage | none |
| [`revokeToken`](#revoketoken) | `revoke_token` | `DELETE /api/host/actors/{actor}/tokens/{token}` | host credentials.manage | none |
| [`listConnections`](#listconnections) | `list_connections` | `GET /api/host/actors/{actor}/connections` | host credentials.manage | none |
| [`revokeConnection`](#revokeconnection) | `revoke_connection` | `DELETE /api/host/actors/{actor}/connections/{connection}` | host credentials.manage | none |
| [`revokeConnections`](#revokeconnections) | `revoke_connections` | `DELETE /api/host/actors/{actor}/connections` | host credentials.manage | none |
| [`backfillListing`](#backfilllisting) | `backfill_listing` | `POST /api/host/listing/backfill` | host host.maintain | none |
| [`listArtifactObjects`](#listartifactobjects) | `list_artifact_objects` | `GET /api/host/artifact-objects` | host host.maintain | none |
| [`readCloudflareUsage`](#readcloudflareusage) | `read_cloudflare_usage` | `GET /api/host/usage` | host host.maintain | none |
| [`listListingGrants`](#listlistinggrants) | `list_listing_grants` | `GET /api/host/listing-grants` | host listing.grant | none |
| [`setListingGrant`](#setlistinggrant) | `set_listing_grant` | `PUT /api/host/listing-grants/{artifact}` | host listing.grant | none |
| [`removeListingGrant`](#removelistinggrant) | `remove_listing_grant` | `DELETE /api/host/listing-grants/{artifact}` | host listing.grant | none |
| [`getAdmission`](#getadmission) | `get_admission` | `GET /api/host/admission` | host actors.manage | none |
| [`setAdmissionMode`](#setadmissionmode) | `set_admission_mode` | `PUT /api/host/admission/mode` | host actors.manage | none |
| [`admitEmail`](#admitemail) | `admit_email` | `POST /api/host/admission/entries` | host actors.manage | none |
| [`removeAdmission`](#removeadmission) | `remove_admission` | `DELETE /api/host/admission/entries/{entry}` | host actors.manage | none |

### describe

`GET /api` · gate `none`

Describe the API: the host release, how each kind of agent authenticates, where the authoring MCP server and each artifact's discovery live, every platform operation, and the limits this host enforces, by the keys the operations' descriptions name. Needs no credential. It has no MCP tool: MCP's server/discover on /mcp answers the authoring server's protocol versions, capabilities and instructions instead, and needs a credential like every /mcp request: a pat_ token, or an OAuth access token for /mcp that an MCP client gets by signing its person in.

- Answers: 200 always: JSON
- Errors: `unavailable`

### listArtifacts

`GET /api/artifacts` · MCP tool `list_artifacts` · gate `artifact.read, per row` · scope `bricole:read`

List the artifacts you own (relation owned) or that are shared with you in any other role (shared): {artifacts: [{id, title, revision, role, owners, since, updated, preview?, properties}], nextCursor}. since is when you got the artifact; updated is when its current head was published. sort updated (the default) lists the most recently published first, sort created the most recently got first. preview, present when the head serves a preview image, is the host-relative URL that serves it, as read_preview does; for an instance on a base, that is its own preview unless the base revision it serves ships the same path, otherwise the base's cover, from creation on. base, present when the head runs on another artifact's app, is {artifact} naming that artifact; ask with base=art_… to list only the instances of one base. While nextCursor is not null, ask again with cursor set to it and the same sort, even after a short page. Filter by up to 20 repeated property arguments: key, !key, or key=value (AND across keys, OR among values for one key). A whitespace-only value is invalid. A newly created or shared artifact can take a moment to appear. The shell relays a page's listing with header Bricole-From-Artifact naming the page's artifact: such a listing takes only a browser session, is forbidden unless the viewer or an admin allowed that page to list the scope its head asks for now (for an instance on a base, the scope of the base revision it serves), lists only artifacts within that scope, narrowed by property, and never lists the page itself.

- Query: `relation`, `sort?`, `base?`, `property?`, `cursor?`, `limit?`
- Answers: 200 one page: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`

### listProperties

`GET /api/properties` · MCP tool `list_properties` · gate `artifact.read, per row` · scope `bricole:read`

List all property definitions and up to 100 values in use per open key, most used first, from artifacts you can read.

- Answers: 200 definitions and visible usage: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`

### defineProperty

`PUT /api/properties/{key}` · MCP tool `define_property` · gate `host properties.define`

Create or update the whole property definition. Keep existing option IDs and open/closed kind; cardinality may only widen. Disable rather than remove.

- Path: `key`
- Body (JSON): `key`, `name?`, `description?`, `disabled?`, `cardinality?`, `options?`, `setBy?`
- Answers: 200 stored definition: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `property-conflict`

### setProperty

`PATCH /api/artifacts/{artifact}/properties/{key}` · MCP tool `set_artifact_property` · gate `properties.write` · scope `bricole:write`

Add and remove values of a defined key. Read list_properties first; reuse existing values. A one key replaces its value on add.

- Path: `artifact`, `key`
- Body (JSON): `add?`, `remove?`
- Answers: 200 current properties: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### createArtifact

`POST /api/artifacts` · MCP tool `create_artifact` · gate `host artifacts.create` · scope `bricole:write`

Create an artifact. Its art_ ID is new and stable for its life, and so is its address /a/{id}. Without a manifest, revision 1 is the empty bundle: upload files to it and publish revision 2. A manifest sent here is empty, static, or based: with base naming another artifact's released app, the new artifact runs that app on its own files and data, and needs the base action there, or the answer is not-found at manifest.base.artifact. It has no server, bindings, migrations or mcp of its own. Send small files' bytes in content, keyed by digest, as {"utf8": "…"} or {"base64": "…"}, at most the host's publish.inlineBytes in all; upload larger ones by digest after. The host's publish limits, which GET /api answers under limits, apply as at publish. Send a requestKey so that a retry returns the same artifact instead of a second one. Needs a host role that holds artifacts.create, creator or admin, which an admin sets; any other is forbidden. A delegated connection of a creator or admin also needs bricole:write.

- Body (JSON): `title`, `manifest?`, `content?`, `requestKey?`
- Answers: 201 created, or the same create retried with its requestKey: JSON with `ETag`, `Location`
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `csrf`, `invalid-request`, `missing-content`, `too-large`, `unavailable`

### discover

`GET /api/artifacts/{artifact}/operations` · MCP tool `inspect_artifact` · gate `artifact.read` · scope `bricole:read`

List what your credential may do on this artifact now: its platform operations, and where its head declares them, its own tools and its event stream. artifact.revision is the head; poll it to notice a publish. Ask again after your role changes. Over MCP and bricole call, operations lists only the callable tool names; the artifact's own tools retain their schemas. GET /a/{id} answers as HTTP does to a client that does not ask for HTML.

- Path: `artifact`
- Answers: 200 what this credential may do here: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### read

`GET /api/artifacts/{artifact}` · MCP tool `read_artifact` · gate `artifact.read` · scope `bricole:read`

Read the head revision: its fields and manifest, never its bytes. A head with a base also answers baseState: the base revision it serves now, and any move that has not completed. The ETag, such as "r4", names it; send it back as If-Match over HTTP, or its number as expectedRevision over MCP, to publish.

- Path: `artifact`
- Answers: 200 the head: JSON with `ETag`
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### readRevision

`GET /api/artifacts/{artifact}/revisions/{revision}` · MCP tool `read_revision` · gate `artifact.read` · scope `bricole:read`

Read one saved revision by number, in the same shape as read_artifact. Revisions never change. To roll back to one, publish its manifest unchanged: every byte it lists is already stored.

- Path: `artifact`, `revision`
- Answers: 200 that revision: JSON with `ETag`
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### uploadBlob

`PUT /api/artifacts/{artifact}/blobs/{digest}` · MCP tool `upload_file` · gate `artifact.publish` · scope `bricole:write`

Upload one file's bytes under its digest. The digest is sha256: and the SHA-256 of the bytes in lowercase hex. The host hashes what arrives and refuses a mismatch. Over HTTP the body is the raw bytes; over MCP, bytes is their base64. 201 means stored now and 200 already stored; either way a publish may then list the digest. A file is at most the host's publish.fileBytes, which GET /api answers under limits.

- Path: `artifact`, `digest`
- Body: the raw bytes over HTTP; `bytes`, their base64, over MCP
- Answers: 201 stored now: JSON; 200 already stored: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `too-large`

### uploadBlobPart

`PUT /api/artifacts/{artifact}/blobs/{digest}/parts` · gate `artifact.publish` · scope `bricole:write`

Upload one file larger than publish.fileBytes in parts, in order. The digest is the whole file's, size its whole length, and offset where these raw bytes start in it. Each part is at most publish.fileBytes and, but for the last, at least 1 MiB. The answer's received is where the next part starts: a part sent at any other offset is not stored, so a retry or an interrupted upload continues from received. The last part answers 201 once the host has hashed the whole file; a mismatch is refused and drops every part. An unfinished upload is deleted a day after it started. A file is at most publish.largeFileBytes, which GET /api answers under limits; 0 means this host takes no file in parts.

- Path: `artifact?`, `digest?`
- Query: `offset?`, `size?`
- Body: the raw bytes over HTTP; `bytes`, their base64, over MCP
- Answers: 201 stored now: JSON; 200 more to send, or already stored: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `too-large`

### readBlob

`GET /api/artifacts/{artifact}/blobs/{digest}` · MCP tool `read_file` · gate `artifact.publish` · scope `bricole:write`

Read the bytes of any file a revision of this artifact lists, by digest, with its media type. Over HTTP they always download: Content-Disposition: attachment, nosniff and a sandbox Content-Security-Policy, so an HTML or SVG file never runs on this origin. Over MCP they are one embedded resource, and structuredContent is {digest, size, type}. Needs the publish action, because server code and migrations are not public to viewers.

- Path: `artifact`, `digest`
- Answers: 200 the bytes: the bytes
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### readPreview

`GET /api/artifacts/{artifact}/preview` · MCP tool `read_preview` · gate `artifact.read` · scope `bricole:read`

Read the head's preview image, the PNG, JPEG or WebP file named as preview, to anyone the artifact is shared with. An instance on a base shows its own preview when its manifest names one, unless the base revision it serves ships a file at that path, since the base's file wins; otherwise it shows the base's cover, from creation on. Not found when there is none. Over HTTP, v is the image's digest, as the listing's preview URL carries it: while it matches the head's, the image may be cached for a year; otherwise it revalidates. Over MCP the image is one embedded resource.

- Path: `artifact`
- Query: `v?`
- Answers: 200 the image: the bytes with `Cache-Control`
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### publish

`PUT /api/artifacts/{artifact}` · MCP tool `publish_revision` · gate `artifact.publish` · scope `bricole:write`

Publish revision n+1 from a whole manifest, naming the head you read: If-Match: "r<n>" over HTTP, expectedRevision n over MCP. Without one the answer is 428 precondition-required; if someone published since, 409 stale-revision with currentRevision. Bytes the host lacks answer 422 missing-content with the digests: upload them, then send the same request again. Migrations apply in the listed order, and applied files never change: put a change in a new file after them. A manifest equal to an earlier revision's is a rollback, answered with rollbackOf, and no size limit judges its manifest. Otherwise the host's publish limits apply, which GET /api answers under limits: publish.filesPerRevision and publish.revisionBytes to the manifest, publish.fileBytes to each file whose bytes it does not hold yet and to each file in content, publish.inlineBytes to content, and publish.artifactBytes to the bytes the publish adds; past one, 413 too-large names it. A manifest with base, {"artifact": "art_…", "revision": n} to pin a released revision or {"artifact": "art_…", "channel": "<name>"} to follow a release channel, runs that artifact's app on this one's files and data: it needs the base action there, ships no entry, fallback, server, bindings, migrations, mcp, tools, listing or skill, and may not ship a path the base defines. The answer's base names the base revision resolved now. A retry after a lost answer replays 200.

- Path: `artifact`
- Body (JSON): `title?`, `manifest`, `content?`
- Precondition: `If-Match: "r<n>"` over HTTP, `expectedRevision` over MCP
- Answers: 200 published, or the same publish replayed: JSON with `ETag`
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `precondition-required`, `stale-revision`, `missing-content`, `migration-conflict`, `migration-failed`, `tools-invalid`, `too-large`

### mintPublishCredential

`POST /api/artifacts/{artifact}/publish-credentials` · MCP tool `mint_publish_credential` · gate `artifact.publish` · scope `bricole:write`

Mint a credential that publishes this artifact from disk: pipe this whole answer, as one JSON line, to bricole publish [<folder>] --artifact <id> --credential-stdin (or without --artifact, from the folder linked to this artifact). It is shown once and lives until expiresAt: lifetimes.publishCredentialSeconds, which GET /api answers under limits, or sooner if the session that minted it ends sooner. It may call only upload_file and publish_revision on this artifact, over /api; anything else answers 401. Each use checks again that you may still publish here and that the connection, token or session that minted it still stands; once it has expired or that has ended, it answers 401, so mint again with a credential that still works. revision is the head now, which the CLI publishes against, so mint again after any publish. Never put the credential in a command's arguments, an environment variable, a URL, a log or a project file. An agent that cannot pipe may write the answer to a temporary file made with mktemp (mode 0600, outside the project), run bricole publish … --credential-stdin < that file, and delete the file when the command ends, whether or not the publish succeeded.

- Path: `artifact`
- Answers: 201 minted: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### listPeople

`GET /api/artifacts/{artifact}/people` · MCP tool `list_artifact_members` · gate `people.list` · scope `bricole:read`

List who the artifact is shared with: owners first, then the others in the order they joined, each {id, label, kind, role}. label is the name the host knows them by, often a sign-in email; kind is person or agent. The act_ IDs are the same on every artifact of this host.

- Path: `artifact`
- Answers: 200 everyone with a grant: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### grant

`PUT /api/artifacts/{artifact}/grants/{actor}` · MCP tool `grant_access` · gate `grants.manage` · scope `bricole:share`

Give the actor act_… a role: viewer, contributor, editor or owner, replacing any role it had. The actor must exist: a person gets their act_ ID at their first sign-in, and an admin can look it up. An artifact keeps at least one owner. Their listing follows a moment later.

- Path: `artifact`, `actor`
- Body (JSON): `role`
- Answers: 200 the grant now held: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### removeGrant

`DELETE /api/artifacts/{artifact}/grants/{actor}` · MCP tool `revoke_access` · gate `grants.manage` · scope `bricole:share`

Remove the actor's grant. Their listing row goes first, then their access: their next request to the artifact answers not-found and their event streams close. An artifact keeps at least one owner: make someone else an owner first. unavailable means nothing was removed; try again.

- Path: `artifact`, `actor`
- Answers: 204 removed: no body
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### getWebsite

`GET /api/artifacts/{artifact}/website` · MCP tool `get_public_website` · gate `grants.manage` · scope `bricole:share`

Read the direct website URL, configured custom URLs, current artifact revision, and live website revision. A null liveRevision means the website is offline. A managed installation's operator can turn public websites off: liveRevision then keeps the released revision, but no address serves it. Requires an owner.

- Path: `artifact`
- Answers: 200 website settings: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `unavailable`, `invalid-request`

### setWebsite

`PUT /api/artifacts/{artifact}/website` · MCP tool `set_public_website` · gate `grants.manage` · scope `bricole:share`

Publish the named current artifact revision to its public website, or take the website offline. revision null takes it offline. Anyone can open the released web files and submit to its declared public POST paths without signing in. Later artifact revisions go live only when explicitly released. Where the operator has turned public websites off, a release answers forbidden and revision null still works. Requires an owner.

- Path: `artifact`
- Body (JSON): `revision`
- Answers: 200 website settings: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `unavailable`, `invalid-request`, `csrf`, `stale-revision`

### setRelease

`PUT /api/artifacts/{artifact}/releases/{channel}` · MCP tool `set_release` · gate `artifact.publish` · scope `bricole:write`

Point a release channel of this artifact at one of its revisions, creating the channel if needed, or remove the channel. revision null removes it. A channel is 1 to 32 lowercase letters, digits or -, starting with a letter; website is reserved. Any stored revision may be the target, the head or an older one, so moving a channel back withdraws a release; the empty bundle and a revision with a base cannot be. Releasing a revision is what lets others build on it: an artifact with no released revision cannot be a base. An instance that follows the channel notices a move within about a minute of a request to its app or tools, runs the new target's pending migrations on its own data and moves once they succeed, so release only code that keeps nothing about a caller or request in module scope. Removing a channel leaves its followers on what they serve. Requires the publish action.

- Path: `artifact`, `channel`
- Body (JSON): `revision`
- Answers: 200 moved, or removed with revision: null: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### listReleases

`GET /api/artifacts/{artifact}/releases` · MCP tool `list_releases` · gate `artifact.base` · scope `bricole:write`

List this artifact's release channels and the revision each points at. To run this app on your own files and data, create or publish an artifact whose manifest names it as base: {"artifact": "art_…", "channel": "<name>"} follows a channel, {"artifact": "art_…", "revision": n} pins a released revision. Requires the base action, which every viewer holds.

- Path: `artifact`
- Answers: 200 the channels: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### getWorkspaceAccess

`GET /api/artifacts/{artifact}/workspace-access` · MCP tool `get_workspace_access` · gate `grants.manage` · scope `bricole:share`

Read what everyone signed in to this workspace may do on the artifact without a grant: role is viewer, contributor, or null when only people with a grant can open it. Requires an owner.

- Path: `artifact`
- Answers: 200 the workspace's access: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `unavailable`

### setWorkspaceAccess

`PUT /api/artifacts/{artifact}/workspace-access` · MCP tool `set_workspace_access` · gate `grants.manage` · scope `bricole:share`

Let everyone signed in to this workspace open the artifact, people and agents alike, including those who join later. role viewer lets them view it, list its people and use its releases as a base; contributor also lets them comment and write app data; null leaves only people with a grant. A person's own grant still counts where it gives more. The artifact does not appear in their library: send them its address. Lowering it applies from each person's next request. Requires an owner.

- Path: `artifact`
- Body (JSON): `role`
- Answers: 200 the workspace's access: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `unavailable`, `csrf`, `invalid-request`

### getShareLink

`GET /api/artifacts/{artifact}/link` · MCP tool `get_share_link` · gate `grants.manage` · scope `bricole:share`

Read the artifact's share link: whether it is on, the link to copy while it is (its secret is after the #), when it expires, and whether it needs a password. Requires an owner.

- Path: `artifact`
- Answers: 200 the link: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `unavailable`

### setShareLink

`PUT /api/artifacts/{artifact}/link` · MCP tool `set_share_link` · gate `grants.manage` · scope `bricole:share`

Turn the share link on or off. While on, anyone with the link can view the artifact without signing in, read only, and its app sees them as an anonymous viewer. Turning it on again makes a new link; the old one never works again. expiresAt, at most lifetimes.maxLinkSeconds ahead, which GET /api answers under limits, ends the link and every visit through it; null keeps it open, and leaving it out keeps the current expiry of a link that is on; a link turned on anew, after it was off or expired, has none unless you send one. An expired link reads as off. Turning it off ends every visit. password, with enabled true, sets the password in the same change, so the link never opens without it; null removes it, and leaving it out keeps the current one. requirePassword true, with enabled true and no password, refuses the change unless the link already has one, so it never opens without. Requires an owner.

- Path: `artifact`
- Body (JSON): `enabled`, `expiresAt?`, `password?`, `requirePassword?`
- Answers: 200 the link: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `unavailable`, `csrf`, `invalid-request`

### resetShareLink

`POST /api/artifacts/{artifact}/link/reset` · MCP tool `reset_share_link` · gate `grants.manage` · scope `bricole:share`

Replace the share link with a new one. The old link stops working and everyone who opened it loses access. The link must be on. Requires an owner.

- Path: `artifact`
- Answers: 200 the link: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `unavailable`, `csrf`, `invalid-request`

### setLinkPassword

`PUT /api/artifacts/{artifact}/link/password` · MCP tool `set_link_password` · gate `grants.manage` · scope `bricole:share`

Require a password, 8 to 128 characters, as well as the share link, or send null to remove it. Setting, changing or removing it ends every visit, so everyone must open the link again. The password is never returned or recorded. The link must be on. Requires an owner.

- Path: `artifact`
- Body (JSON): `password`
- Answers: 200 the link: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `unavailable`, `csrf`, `invalid-request`

### comment

`POST /api/artifacts/{artifact}/comments` · MCP tool `add_comment` · gate `comments.write` · scope `bricole:write`

Comment on the revision you saw. A new thread sends target: {} for the whole artifact, or any of path (the app view, such as /week/2026-11-23), part ({element} for a region key or {entity} for an entity key the app declares), text ({exact, prefix, suffix}: the words, with up to 32 characters before and after, and optional UTF-16 start and end) and label (what the part was called; required with part). A reply sends inReplyTo instead of target. body is 1 to 10,000 characters. requestKey makes a retry answer the comment already stored; the same key with a different request is invalid-request. A comment never changes the artifact.

- Path: `artifact`
- Body (JSON): `revision`, `target?`, `inReplyTo?`, `body`, `requestKey`
- Answers: 201 posted, or the same post retried with its requestKey: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### listComments

`GET /api/artifacts/{artifact}/comments` · MCP tool `list_comments` · gate `comments.read` · scope `bricole:read`

List comment changes after a change number: posts, resolves and reopens, replies included, in changed order. Keep the next of the last unfiltered page you fully processed and list after it; an id seen again at a newer changed is an update, not a new comment. state filters by thread on its current state, so a filtered page's next is not a durable cursor: catch up on the unfiltered feed and filter yourself.

- Path: `artifact`
- Query: `after?`, `limit?`, `state?`
- Answers: 200 the changes after `after`: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### resolveComment

`PUT /api/artifacts/{artifact}/comments/{comment}/resolution` · MCP tool `resolve_comment` · gate `comments.resolve` · scope `bricole:write`

Resolve or reopen a thread, by its first comment. resolved true resolves it and false reopens it. expected is the thread's resolution version, 0 before any; a stale one answers 409 stale-resolution with the current state, so read it before deciding again. requestKey makes a retry answer the current state without changing it twice.

- Path: `artifact`, `comment`
- Body (JSON): `resolved`, `expected`, `requestKey`
- Answers: 200 the thread's first comment, as it now stands: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `stale-resolution`

### listEvents

`GET /api/artifacts/{artifact}/events` · MCP tool `list_events` · gate `artifact.read` · scope `bricole:read`

List what happened on the artifact after a sequence number, oldest first: publishes and rollbacks, grant changes, comments posted, resolved and reopened, the website released or taken offline, deletion, and calls to tools that do more than read. Each fact is {seq, at, type, actor, via?, credential, refs}: who acted, through which connection and credential, and the IDs of what changed, never its content. With artifact.publish you see the tok_ or con_ ID (never a secret) and via; without it, credential is its {kind} alone and via is left out. You see a comment fact only with comments.read, a grant fact with people.list and a tool fact with artifact.publish; one you cannot see still moves next, so list after next to catch up without gaps.

- Path: `artifact`
- Query: `after?`, `limit?`
- Answers: 200 the facts after `after`: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### publishEvent

`POST /api/artifacts/{artifact}/events` · MCP tool `publish_event` · gate `data.write` · scope `bricole:write` · requires `live`

Publish an event to everyone subscribed to the artifact's stream: {channel, event}, an app channel of up to 64 characters and at most 16 KiB of JSON. The answer is the envelope subscribers received, stamped with at. Only where the head declares live; otherwise 409 live-off. The platform's own channel, bricole, is refused. Delivery is at most once and nothing is replayed.

- Path: `artifact`
- Body (JSON): `channel`, `event`
- Answers: 200 accepted and delivered: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `live-off`

### listPresence

`GET /api/artifacts/{artifact}/presence` · MCP tool `list_presence` · gate `people.list` · scope `bricole:read` · requires `live`

List who has the artifact open now: each person or agent with an open event stream that has shared a presence state, once however many pages they hold, as {id, label, kind}, sorted by label. A page that never shares presence is not listed, and one is gone once its stream closes. Read it again to follow arrivals; nothing is stored. Only where the head declares live; otherwise 409 live-off.

- Path: `artifact`
- Answers: 200 who is here now: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `live-off`

### inspectStorage

`GET /api/artifacts/{artifact}/storage` · MCP tool `inspect_storage` · gate `artifact.publish` · scope `bricole:write`

List the tables of the artifact's own database, with their columns. Read-only, for whoever may publish it. An artifact without a database binding answers an empty list.

- Path: `artifact`
- Answers: 200 the tables: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### readRows

`GET /api/artifacts/{artifact}/storage/{table}` · MCP tool `read_rows` · gate `artifact.publish` · scope `bricole:write`

Page one table's rows in a stable order: limit 1 to 100, default 50, and cursor from nextCursor. Read-only, and no SQL is accepted. A BLOB reads as {"base64": "…"}. Writing rows goes through the artifact's own tools.

- Path: `artifact`, `table`
- Query: `cursor?`, `limit?`
- Answers: 200 one page: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### readLogs

`GET /api/artifacts/{artifact}/logs` · MCP tool `read_logs` · gate `artifact.publish` · scope `bricole:write`

Page what the artifact's code logged and its uncaught failures, newest first: {seq, at, level, message, tool?}, tool naming the call that made it. The newest retention.logEntries entries are kept, none older than retention.logAgeSeconds, both of which GET /api answers under limits. An entry with source "page" is an uncaught error a viewer's browser reported from the page, with the revision it was loaded from, and the newest retention.pageLogEntries of those are kept apart.

- Path: `artifact`
- Query: `cursor?`, `limit?`
- Answers: 200 one page: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`

### callTool

`POST /api/artifacts/{artifact}/tools/{name}` · MCP tool `call_artifact_tool` · gate `artifact.read` · scope `bricole:read`

Call one of the artifact's own tools as yourself: name is the tool and arguments its input, which over HTTP is the whole body, at most 1 MiB of JSON, or none for no arguments. First run inspect_artifact on the artifact: its tools.list names each tool you may call, with its description and inputSchema. Each call is decided as the artifact's own /a/{id}/mcp decides it, by the action the tool declares, your role, then your scopes: an unknown tool answers not-found and one your role does not allow forbidden. The answer is the tool's content and structuredContent, with the revision whose code ran it. A tool that answers an error is 422 tool-error with its text; code that fails is 502 app-error with the revision. The shell relays a call from another artifact's page with header Bricole-From-Artifact naming that artifact: such a call takes only a browser session, and a tool its artifact has not opted in with _meta["bricole/pages"]: true on a read tool answers forbidden.

- Path: `artifact`, `name`
- Answers: 200 the tool answered: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `not-found`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `too-large`, `tool-error`, `app-error`

### listActors

`GET /api/host/actors` · MCP tool `list_actors` · gate `host actors.manage`

List every actor on this host, oldest first: {id, label, canCreate, hostRole, accessLinked, createdAt, disabledAt}. This is how to find the act_ ID a first sign-in created. No token or digest is listed. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Answers: 200 every actor: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`

### createActor

`POST /api/host/actors` · MCP tool `create_actor` · gate `host actors.manage`

Create an actor with a label and a host role, member unless you name creator or admin. hostRole is member, creator or admin. It has no grants and no credentials: issue it a token for a service agent, or let a person sign in. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Body (JSON): `label`, `hostRole?`
- Answers: 201 created: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### setHostRole

`PUT /api/host/actors/{actor}/role` · MCP tool `set_host_role` · gate `host actors.manage`

Set the actor's host role: member, creator (may create artifacts) or admin (also manages actors, credentials and the host). It replaces the role the actor had and holds from its next request. Its grants on artifacts are untouched. Demoting the last enabled admin is forbidden; the operator token may. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`
- Body (JSON): `role`
- Answers: 200 the role now held: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### disableActor

`POST /api/host/actors/{actor}/disable` · MCP tool `disable_actor` · gate `host actors.manage`

Offboard the actor: from its next request on, none of its sessions, tokens, connections or publish credentials works, and no sign-in, consent or token issue starts anything for it. Its grants stay. Answers the revoked connection and token IDs; disabling again keeps the first time. Disabling the last enabled admin is forbidden; the operator token may. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`
- Answers: 200 disabled: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### enableActor

`POST /api/host/actors/{actor}/enable` · MCP tool `enable_actor` · gate `host actors.manage`

Let a disabled actor sign in again. Nothing the disable revoked comes back: its agents connect again through consent, and a service agent needs a new token. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`
- Answers: 200 enabled: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### issueToken

`POST /api/host/actors/{actor}/tokens` · MCP tool `issue_token` · gate `host credentials.manage`

Issue a pat_ service-agent token for the actor. The token is in this answer once and only its digest is kept: store it now. tokenId names it for listing and revoking, and is not a secret. A disabled actor is forbidden. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`
- Answers: 201 issued: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### listTokens

`GET /api/host/actors/{actor}/tokens` · MCP tool `list_tokens` · gate `host credentials.manage`

List the actor's tokens that still work, oldest first: {id, issuedAt}, never the secret. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`
- Answers: 200 the live tokens: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `not-found`

### revokeToken

`DELETE /api/host/actors/{actor}/tokens/{token}` · MCP tool `revoke_token` · gate `host credentials.manage`

Revoke one of the actor's tokens: its next request is refused. The actor's other tokens, grants and sessions are untouched. Revoking again is not-found, like an unknown ID. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`, `token`
- Answers: 200 revoked: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### listConnections

`GET /api/host/actors/{actor}/connections` · MCP tool `list_connections` · gate `host credentials.manage`

List every connection the actor's consents made, revoked ones included, oldest first. revokedBy is who revoked it, or null when the operator token or a disable did. Never a token or grant. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`
- Answers: 200 every connection: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `not-found`

### revokeConnection

`DELETE /api/host/actors/{actor}/connections/{connection}` · MCP tool `revoke_connection` · gate `host credentials.manage`

Revoke one of the actor's connections: its access and refresh tokens are refused from their next use, and revokedBy names you. One already revoked is answered as it stands, its first revocation kept. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`, `connection`
- Answers: 200 revoked: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### revokeConnections

`DELETE /api/host/actors/{actor}/connections` · MCP tool `revoke_connections` · gate `host credentials.manage`

Revoke every connection the actor still has, idle ones included, and answer those revoked now. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `actor`
- Answers: 200 the connections revoked now: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### backfillListing

`POST /api/host/listing/backfill` · MCP tool `backfill_listing` · gate `host host.maintain`

Ask each listed artifact to re-send its listing state, to recover one missing from people's lists. It takes up to 1,000 art_ IDs. Idempotent: running it again also retries any failed. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Body (JSON): `artifacts`
- Answers: 200 asked: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### listArtifactObjects

`GET /api/host/artifact-objects` · MCP tool `list_artifact_objects` · gate `host host.maintain`

List every artifact the host has known, deleted ones included and marked, in ID order: {artifact, objectId, title, deleted}. objectId is the ID the runtime stores the artifact under, which the provider's per-object analytics name it by. title is null for one deleted before it was listed. limit is 1 to 1,000, default 500; while nextCursor is not null, ask again with cursor set to it. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Query: `cursor?`, `limit?`
- Answers: 200 one page: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`

### readCloudflareUsage

`GET /api/host/usage` · MCP tool `read_cloudflare_usage` · gate `host host.maintain`

Read what the host used on Cloudflare over whole UTC days, priced at overage rates with no allowance subtracted. The figures are Cloudflare's own analytics at the time of the call. The answer holds requestsByDay (the host Worker's requests on each day that had any), prices (each product's quantities and $), then one row per artifact the host has known, deleted ones included, with its Durable Object's use (requests, cpuMs, duration in GB-s, rowsRead, rowsWritten, usd), zero when it did not run, most expensive first, the objects no artifact maps to (unmapped), and the host's own directory (host). Dynamic Workers are not included: Cloudflare counts them for the whole account. from and to are YYYY-MM-DD, both inclusive, at most 31 days, ending before today; the default is the last 7 closed days. configured is false when the operator has not set up the host's Cloudflare analytics. Cloudflare's figures are sampled estimates; only the invoice is exact. unavailable when Cloudflare refuses or times out: a partial answer is never given. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Query: `from?`, `to?`
- Answers: 200 read: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`

### listListingGrants

`GET /api/host/listing-grants` · MCP tool `list_listing_grants` · gate `host listing.grant`

List every host-wide grant that lets an artifact's page list the artifacts each viewer can open, oldest first. Each is {artifact, title, scope, grantedBy, grantedAt}. title is null for an artifact the caller holds no role on. scope holds the property filters the page lists within, [] for all of a viewer's artifacts. A viewer's own grant, made from the bar above the page, wins over this one and is not listed. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Answers: 200 every host-wide grant: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`

### setListingGrant

`PUT /api/host/listing-grants/{artifact}` · MCP tool `set_listing_grant` · gate `host listing.grant`

Let the artifact's page list, for each of its members on the host, the artifacts each can open within its head's scope. The scope is what the head asks for in listing.property as it serves, which for an instance on a base is the base revision's request: the artifacts matching every filter, or all of them for none. A head that asks for no listing is invalid-request, and so is any body but none or {}: the scope is always the head's. The scope is copied: once a publish or a base move asks for any other scope, the grant lists nothing until it is set again or the head asks for the copied scope again. It replaces any host-wide grant on the artifact; a viewer's own grant still wins. The page itself is never listed. The answer's title is null unless the caller holds a role on the artifact. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `artifact`
- Answers: 200 the grant now held: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### removeListingGrant

`DELETE /api/host/listing-grants/{artifact}` · MCP tool `remove_listing_grant` · gate `host listing.grant`

Remove the host-wide grant on the artifact's page, answering it: from the next listing it asks for, a viewer without their own grant is refused. Viewers' own grants stay. None is not-found. The answer's title is null unless the caller holds a role on the artifact. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `artifact`
- Answers: 200 removed: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

### getAdmission

`GET /api/host/admission` · MCP tool `get_admission` · gate `host actors.manage`

Read the host's email admission: mode (invite or open) and every entry, oldest first: {entry, addedBy, addedAt}. An entry is one address or an @domain; addedBy is null for the operator. People who have signed in by email before and CREATORS addresses get a code without an entry, so they are not listed. Admission decides who may ask for a sign-in code on a host whose sign-in provider is email; under Access or OIDC the identity provider decides and admission changes nothing. Under invite, the default, an address gets a code when any of these holds: it, or its @domain, is an entry here; it is on the host's CREATORS list; it has signed in on this host by email before; it signs in to accept an artifact invitation still pending for it; or the host has never had an admin, so its first admin can sign in to claim it. Under open, any address gets one. Sending an artifact invitation adds its address here. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Answers: 200 the admission: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`

### setAdmissionMode

`PUT /api/host/admission/mode` · MCP tool `set_admission_mode` · gate `host actors.manage`

Set the host's email admission mode: invite lets only admitted addresses ask for a sign-in code, open lets any address ask. It holds from the next code asked for; the entries are kept either way, and nobody already signed in is signed out. Admission decides who may ask for a sign-in code on a host whose sign-in provider is email; under Access or OIDC the identity provider decides and admission changes nothing. Under invite, the default, an address gets a code when any of these holds: it, or its @domain, is an entry here; it is on the host's CREATORS list; it has signed in on this host by email before; it signs in to accept an artifact invitation still pending for it; or the host has never had an admin, so its first admin can sign in to claim it. Under open, any address gets one. Sending an artifact invitation adds its address here. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Body (JSON): `mode`
- Answers: 200 the mode now held: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### admitEmail

`POST /api/host/admission/entries` · MCP tool `admit_email` · gate `host actors.manage`

Admit an address or every address at a domain, so it may ask for a sign-in code under invite. An address reads like "sam@example.com" and a domain like "@example.com", which admits that domain only, not its subdomains. The entry is trimmed and lowercased. An entry already admitted is answered unchanged, with its first addedBy and addedAt. It grants no host role and no artifact: the person signs in as a member. Admission decides who may ask for a sign-in code on a host whose sign-in provider is email; under Access or OIDC the identity provider decides and admission changes nothing. Under invite, the default, an address gets a code when any of these holds: it, or its @domain, is an entry here; it is on the host's CREATORS list; it has signed in on this host by email before; it signs in to accept an artifact invitation still pending for it; or the host has never had an admin, so its first admin can sign in to claim it. Under open, any address gets one. Sending an artifact invitation adds its address here. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Body (JSON): `entry`
- Answers: 201 added: JSON; 200 already admitted: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`

### removeAdmission

`DELETE /api/host/admission/entries/{entry}` · MCP tool `remove_admission` · gate `host actors.manage`

Remove an admission entry, answering it: from then on, under invite, an address it alone admitted is refused a code unless that person has signed in by email before. Removing disables nobody and ends no session: use disable_actor for that. An entry not listed is not-found. Admission decides who may ask for a sign-in code on a host whose sign-in provider is email; under Access or OIDC the identity provider decides and admission changes nothing. Under invite, the default, an address gets a code when any of these holds: it, or its @domain, is an entry here; it is on the host's CREATORS list; it has signed in on this host by email before; it signs in to accept an artifact invitation still pending for it; or the host has never had an admin, so its first admin can sign in to claim it. Under open, any address gets one. Sending an artifact invitation adds its address here. Needs the admin host role, through a pat_ token or this host's pages in a browser. Any other host role is forbidden, whatever the credential; an admin's delegated connection is insufficient_scope.

- Path: `entry`
- Answers: 200 removed: JSON
- Errors: `unauthenticated`, `insufficient_scope`, `forbidden`, `invalid-request`, `unavailable`, `csrf`, `not-found`

## Error codes

Every refusal is `{error, message}` and the code's recovery fields, the same body over HTTP and MCP.

| Code | Status | Recovery |
| --- | --- | --- |
| `unauthenticated` | 401 | WWW-Authenticate names the route's challenge. |
| `insufficient_scope` | 403 | WWW-Authenticate names every scope the call needs. |
| `not-found` | 404 | None: no grant reads as no artifact. |
| `forbidden` | 403 | The sentence names the caller's role. |
| `csrf` | 403 | A browser sends this host's Origin and the page's CSRF token; agents send a bearer token instead. |
| `invalid-request` | 400 | issues: [{path, message}] where a field failed. |
| `precondition-required` | 428 | Send If-Match: "r<n>" over HTTP, or expectedRevision over MCP. |
| `stale-revision` | 409 | currentRevision; and applied, when this attempt applied migrations before it lost. Read it, reapply the change and publish again. |
| `property-conflict` | 409 | Keep existing options and key kind; only widen cardinality. |
| `missing-content` | 422 | missing: [digest…]: upload these, then send the same request again. |
| `migration-conflict` | 409 | conflict {position, expected, found} and reason: differs (restore expected there, put changes in a new file), behind (list every applied file), in-progress (retry after the other publish), history-diverged (an owner repairs the history). And applied. |
| `migration-failed` | 422 | applied, the files this attempt applied, and failed {name, message}. List the applied files unchanged next time. |
| `too-large` | 413 | The sentence names the limit. |
| `tools-invalid` | 422 | issues: [{tool?, rule, message}], and applied. |
| `live-off` | 409 | None: the artifact's head does not declare live. The request is valid; poll instead. |
| `stale-resolution` | 409 | resolution, the thread's current state; the sentence says who changed it. Read again before deciding. |
| `tool-error` | 422 | message is the app's text; detail carries its structuredContent. |
| `app-error` | 502 | revision, the revision whose code failed. |
| `unavailable` | 503 | Retry later; Retry-After where known. |
