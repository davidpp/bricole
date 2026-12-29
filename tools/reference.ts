// `bun tools/reference.ts` writes wiki/http-operations.md from the operation definitions and the
// error registry in @bricole/protocol; `--check` fails when the committed page is stale.
// The page is generated: edit the definitions, never the page.
import {
  Action,
  errorRegistry,
  ErrorCode,
  gateText,
  HostAction,
  HostRole,
  mcpTool,
  operations,
  Role,
  scopeFor,
  type Operation,
} from "@bricole/protocol";
import {
  ceilings,
  derived,
  fixed,
  formatLimit,
  inlineByteCost,
  manifestEntryBytes,
  policy,
  type DerivedName,
  type FixedName,
  type CeilingName,
  type PolicyLimit,
} from "@bricole/protocol/limits";

const page = new URL("../wiki/http-operations.md", import.meta.url);

const code = (text: string) => `\`${text}\``;
const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");

const part = (label: string, names: readonly string[], required: ReadonlySet<string>) =>
  names.length === 0
    ? []
    : [`${label}: ${names.map((name) => code(required.has(name) ? name : `${name}?`)).join(", ")}`];

const keys = (object: { readonly shape: object } | undefined) => Object.keys(object?.shape ?? {});

function inputs(definition: Operation): string[] {
  const { input } = definition;
  const schema =
    definition.tool === null
      ? undefined
      : mcpTool({ ...definition, tool: definition.tool }).inputSchema;
  const required = new Set(schema?.required ?? []);
  return [
    ...part("Path", "path" in input ? keys(input.path) : [], required),
    ...part("Query", "query" in input ? keys(input.query) : [], required),
    ...("body" in input
      ? input.body === "bytes"
        ? ["Body: the raw bytes over HTTP; `bytes`, their base64, over MCP"]
        : part("Body (JSON)", keys(input.body), required)
      : []),
    ...("precondition" in input
      ? ['Precondition: `If-Match: "r<n>"` over HTTP, `expectedRevision` over MCP']
      : []),
  ];
}

function successes(definition: Operation): string {
  return definition.responses
    .map((success) => {
      const headers = "headers" in success ? ` with ${success.headers.map(code).join(", ")}` : "";
      const body =
        success.body.kind === "empty"
          ? "no body"
          : success.body.kind === "bytes"
            ? "the bytes"
            : "JSON";
      return `${success.status} ${success.when}: ${body}${headers}`;
    })
    .join("; ");
}

function section(definition: Operation): string {
  return [
    `### ${definition.name}`,
    "",
    `${code(`${definition.http.method} ${definition.http.path}`)}${definition.tool === null ? "" : ` · MCP tool ${code(definition.tool)}`} · gate ${code(gateText(definition.gate))}${definition.scope === null ? "" : ` · scope ${code(definition.scope)}`}${"requires" in definition ? ` · requires ${code(definition.requires)}` : ""}`,
    "",
    definition.description,
    "",
    ...inputs(definition).map((line) => `- ${line}`),
    `- Answers: ${successes(definition)}`,
    `- Errors: ${definition.errors.map(code).join(", ")}`,
  ].join("\n");
}

/** A policy limit's bound by name, with its value when that is fixed. */
function bound(max: NonNullable<PolicyLimit["max"]>, unit: PolicyLimit["unit"]): string {
  const [group, key] = max.split(".") as [string, string];
  const value =
    group === "ceilings"
      ? ceilings[key as CeilingName].value
      : group === "derived"
        ? derived[key as DerivedName].value
        : group === "fixed"
          ? fixed[key as FixedName].value
          : undefined;
  return value === undefined ? code(max) : `${code(max)}, ${formatLimit(value, unit)}`;
}

function limitRows(): string[] {
  return Object.entries(policy).flatMap(([group, members]) =>
    Object.entries(members as Record<string, PolicyLimit>).map(
      ([key, limit]) =>
        `| ${code(`${group}.${key}`)} | ${formatLimit(limit.default, limit.unit)} | ${limit.unit} | ${limit.min ?? 1} | ${limit.max === undefined ? "none" : bound(limit.max, limit.unit)} |`,
    ),
  );
}

function ceilingRows(): string[] {
  return Object.entries(ceilings).map(
    ([name, ceiling]) =>
      `| ${code(name)} | ${formatLimit(ceiling.value, ceiling.unit)} | ${code(ceiling.plan)} | ${ceiling.status} | ${ceiling.checked} | ${ceiling.source} |`,
  );
}

export function render(): string {
  const table = operations.map(
    (definition) =>
      `| [${code(definition.name)}](#${definition.name.toLowerCase()}) | ${definition.tool === null ? "none" : code(definition.tool)} | ${code(`${definition.http.method} ${definition.http.path}`)} | ${cell(gateText(definition.gate))} | ${definition.scope === null ? "none" : code(definition.scope)} |`,
  );
  const errors = ErrorCode.options.map((name) => {
    const entry = errorRegistry[name];
    return `| ${code(name)} | ${entry.status} | ${cell(entry.recovery)} |`;
  });
  const scopes = Action.options.map((action) => `| ${code(action)} | ${code(scopeFor(action))} |`);
  return `# HTTP operations

**Generated** from the operation definitions in \`packages/protocol/src/operations/\` and the error registry in \`packages/protocol/src/errors.ts\` by \`bun tools/reference.ts\`. \`bun run reference:check\` fails when this page is stale, so change the definitions, never this page.

## Calling them

- **Over HTTP** each operation is its route below. \`GET /api\` lists them all with their body schemas, and needs no credential.
- **Over MCP** the authoring server is \`POST /mcp\`. Each operation with a tool takes its path, query and body fields, and \`expectedRevision\` for a precondition, as one flat arguments object. Unknown top-level arguments are rejected before execution. Over MCP and the CLI, \`inspect_artifact\` returns only callable tool names in \`operations\` and preserves the artifact's own schemas under \`tools.list\`. A success is \`structuredContent\` with the same JSON as text, its status in \`_meta["bricole/status"]\` and named headers in \`_meta["bricole/headers"]\`; bytes are one embedded resource; an empty \`204\` is \`{}\` and "Done.". A refusal is \`isError\` with the same body as over HTTP.
- **From a shell** \`bricole call <tool>\` runs an operation by its MCP tool name, each argument a flag (\`--<argument> <value>\`), or the whole arguments object, the same one an MCP client sends, from a file with \`--input <file>\` or from stdin with \`--input -\`. An argument whose schema says \`writeOnly\`, such as a share link's \`password\`, is a secret: it is never taken as a flag and travels only in the \`--input\` document.
- **Credentials.** \`/api\` takes a browser session, \`Authorization: Bearer pat_…\`, an OAuth access token issued for exactly \`<origin>/api\`, which \`bricole login\` gets, or a publish credential \`Bearer ppc_…\` from \`mintPublishCredential\`, which works only for \`uploadBlob\`, \`uploadBlobPart\` and \`publish\` on the artifact it was minted for. \`/mcp\` and an artifact's \`/a/{id}/mcp\` take a \`pat_\` token or a connected agent's OAuth access token issued for exactly that server, never a session; a token issued for one of the three resources is refused at the other two. An artifact's \`POST /a/{id}/tools/{name}\` and \`GET /a/{id}/events\` take a \`pat_\` token only: a session, a \`ppc_\` credential or an OAuth token there answers \`401\`. A request with an \`Authorization\` header is judged by that header alone, never by a cookie. A disabled actor's credentials of every kind answer \`401\`, as an unknown one does. A browser mutation also sends this host's \`Origin\` and \`X-Bricole-CSRF\`. A \`401\` names its challenge in \`WWW-Authenticate\`, and on an MCP server its resource metadata.
- **An artifact's tools over HTTP**: \`POST /a/{id}/tools/{name}\` calls one tool, the body its arguments as a JSON object of at most 1 MiB, or none. It answers \`200\` with \`{content, structuredContent?}\` and the \`Bricole-Revision\` header, and a tool that answers an error \`422 tool-error\`. \`discover\` names this route as \`tools.http\` when the artifact has tools and \`discover\` is asked with a \`pat_\` token. The same tools answer through \`callTool\` and \`/a/{id}/mcp\`, with the credentials those take.
- **An artifact's events**: \`GET /a/{id}/events\` opens its event stream as a WebSocket (\`Upgrade: websocket\`); without the upgrade it answers \`400 invalid-request\`, and on an artifact whose head does not declare live \`409 live-off\`. \`discover\` names it as \`events\` only where the head declares live. Delivery is at most once and nothing is replayed.
- **One artifact's operations** for one credential: \`GET /api/artifacts/{artifact}/operations\`, or \`GET /a/{artifact}\` without asking for HTML.

## Identifiers

| Thing | Shape |
| --- | --- |
| Artifact | \`art_\` and 26 lowercase base32 characters, stable for the artifact's life; its address is \`/a/{id}\` |
| Actor | \`act_\` and 26 lowercase base32 characters, the same on every artifact of the host |
| Revision | a positive integer; its strong ETag is \`"r<n>"\` |
| Comment, connection, token | \`cmt_\`, \`con_\` and \`tok_\`, each with 26 lowercase base32 characters |
| Digest | \`sha256:\` and 64 lowercase hex digits, the SHA-256 of a file's bytes |
| Service-agent token | \`pat_\` and 43 base64url characters: a bearer secret, never in a URL, log, document or commit |
| Publish credential | \`ppc_\` and 43 base64url characters: a bearer secret from \`mintPublishCredential\`, good for up to \`lifetimes.publishCredentialSeconds\`, and only while the connection, token or session that minted it stands, for \`uploadBlob\`, \`uploadBlobPart\` and \`publish\` on the one artifact it was minted for; never in a URL, log, document or commit |

## Operator routes

These break-glass bootstrap routes take \`Authorization: Bearer <OPERATOR_TOKEN>\` and run the host operations below as the operator, who names no actor, so nothing they revoke names who revoked it. \`bun run admin\` wraps them: \`GET\` and \`POST /admin/actors\` (\`{label, canCreate?}\`, or \`{label, hostRole}\`), \`PUT /admin/actors/{actor}/role\` (\`{role}\`; the first admin claims the host at \`/setup\` instead, and an admin named here closes that claim), \`POST\` and \`GET /admin/actors/{actor}/tokens\`, \`DELETE /admin/actors/{actor}/tokens/{token}\`, \`GET\` and \`DELETE /admin/actors/{actor}/connections\` (every connection; \`DELETE\` revokes all it still has), \`DELETE /admin/actors/{actor}/connections/{connection}\`, \`POST /admin/actors/{actor}/disable\` and \`POST /admin/actors/{actor}/enable\`, and \`POST /admin/listing/backfill\` (\`{artifacts}\`).

A person disconnects their own agents with \`POST /connections/disconnect\`, a form from their browser session only: \`csrf\`, and \`connection\` (one \`con_\` ID, or absent for all). Otherwise only an admin revokes a connection, with \`revokeConnection\` or \`revokeConnections\`, which name the admin as \`revokedBy\`.

## Roles

${Role.options.map(code).join(" < ")}: each role holds every action of the one before it. [The action definitions](../apps/host/src/domain/actions.ts) gives each role's actions. A delegated token needs the scope of each action it uses:

| Action | Scope |
| --- | --- |
${scopes.join("\n")}

## Host roles

${HostRole.options.map(code).join(" < ")}, one per actor: every signed-in actor is a member, a creator holds ${code("artifacts.create")}, and an admin also holds ${HostAction.options
    .filter((action) => action !== "artifacts.create")
    .map(code)
    .join(
      ", ",
    )}. A host gate decides the host role first, then the scope: ${code("artifacts.create")} needs ${code("bricole:write")} of a delegated token, and no delegated connection may take the other host actions, which answer \`insufficient_scope\` to it.

## Limits

**Policy limits** are an installation's to set, each within its bounds; an operator sets them in its operator file, and a host with an invalid value answers every request \`503 unavailable\` naming the key. \`GET /api\` answers the values a host enforces under \`limits\`, and the operations below name these keys rather than numbers. Lowering one refuses new writes only: a publish whose manifest equals a stored revision's is a rollback, which no size limit judges; \`publish.fileBytes\` applies to bytes that arrive, at upload or inline, never to a file the manifest lists that the artifact already holds; \`publish.artifactBytes\` refuses only a publish that adds bytes; and a based instance's move to a new base revision is not judged.

| Key | Default | Unit | At least | At most |
| --- | --- | --- | --- | --- |
${limitRows().join("\n")}

One publish request crosses to the artifact's object in one RPC message, so \`publish.filesPerRevision\` × ${formatLimit(manifestEntryBytes, "bytes")} per manifest entry plus \`publish.inlineBytes\` × ${inlineByteCost}, inline text serialized as UTF-16, may not pass \`derived.rpcPayloadBytes\`.

**Cloudflare's ceilings** bound them and no setting changes them. A ceiling's status says how it is known: \`documented\` on its source page, \`inferred\` from a documented neighbour, or \`undocumented\` but enforced. \`derived.rpcPayloadBytes\`, one RPC message less a ${formatLimit(ceilings.rpcMessageBytes.value - derived.rpcPayloadBytes.value, "bytes")} allowance for its other arguments and framing, is ${formatLimit(derived.rpcPayloadBytes.value, "bytes")}.

| Ceiling | Value | Plan | Status | Checked | Source |
| --- | --- | --- | --- | --- | --- |
${ceilingRows().join("\n")}

## Operations

| Operation | MCP tool | HTTP | Gate | Scope |
| --- | --- | --- | --- | --- |
${table.join("\n")}

${operations.map(section).join("\n\n")}

## Error codes

Every refusal is \`{error, message}\` and the code's recovery fields, the same body over HTTP and MCP.

| Code | Status | Recovery |
| --- | --- | --- |
${errors.join("\n")}
`;
}

if (import.meta.main) {
  const fresh = render();
  if (process.argv.includes("--check")) {
    const committed = await Bun.file(page)
      .text()
      .catch(() => "");
    if (committed !== fresh) {
      console.error(
        "wiki/http-operations.md is stale. Run `bun tools/reference.ts` and commit it.",
      );
      process.exit(1);
    }
    console.log("reference: wiki/http-operations.md matches the definitions.");
  } else {
    await Bun.write(page, fresh);
    console.log("reference: wrote wiki/http-operations.md");
  }
}
