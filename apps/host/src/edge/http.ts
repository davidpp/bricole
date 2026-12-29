import { largerFiles } from "../domain/manifest";
import {
  ArtifactId,
  fromArtifactHeader,
  operations,
  parseRevisionEtag,
  type OperationDefinition,
  type OperationName,
  type Revision,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import { formatBytes } from "@bricole/protocol/limits";
import { limitsOf } from "../domain/limits";
import { readBytes } from "./body";
import type { HostEnv } from "./env";
import { bearerPublishCredential } from "./identity/agent-token";
import { authenticateOperation, type Authenticated } from "./identity/authenticate";
import { csrfRefusal, csrfTokenRefusal } from "./identity/csrf";
import { organizationHost } from "./identity/organization-policy";
import { invoke, type Answer, type RawInput } from "./operations";
import { errorResponse, invalidRequest } from "./respond";

// One Hono route per operation definition. Each authenticates as /api allows (a
// session, a pat_ token, an OAuth access token for /api, and for uploadBlob, uploadBlobPart and
// publish a minted publish credential), reads its inputs, and calls the same handler /mcp calls.

export const http = new Hono<HostEnv>();

const unauthenticatedMessage = (origin: string) =>
  `Send Authorization: Bearer pat_… with an agent token an admin or the operator issued you, or Bearer with an access token for ${origin}/api, which bricole login gets, or sign in with a browser at /auth/sign-in.`;

const organizationMessage =
  "Send Authorization: Bearer pat_… with a short-lived token your organization's provider admitted you for, or sign in with a browser at /auth/sign-in.";

const publishCredentialMessage =
  "A publish credential works only for upload_file and publish_revision on the artifact it was minted for, for up to lifetimes.publishCredentialSeconds, which GET /api answers under limits, while the issuing credential is active and you may still publish there. Mint another with mint_publish_credential.";

/**
 * How /api delivers a stored file's bytes: as a download, never as a page of the host origin.
 * The manifest's media type stays for the client, but a browser that follows the link to an
 * active type (HTML, SVG) saves it rather than running it with the signed-in caller's authority
 * here; sniffing cannot promote it, and were it rendered anyway the sandbox gives it an opaque
 * origin and no fetches. Files meant to run are served by the artifact origin instead.
 */
const byteHeaders = {
  "Content-Disposition": "attachment",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
} as const;

/** An answer as HTTP carries it: the status, named headers, and JSON, bytes or nothing. */
export function answerResponse(answer: Answer): Response {
  if (!answer.ok) {
    const { error, message, ...fields } = answer.error;
    return errorResponse(error, message, fields, { ...answer.headers });
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(answer.headers ?? {}))
    if (value !== undefined) headers.set(name, value);
  if ("json" in answer) {
    return Response.json(answer.json, { status: answer.status, headers });
  }
  if ("bytes" in answer) {
    for (const [name, value] of Object.entries(byteHeaders)) headers.set(name, value);
    headers.set("Content-Type", answer.info.type);
    headers.set("Content-Length", String(answer.bytes.byteLength));
    return new Response(answer.bytes, { status: answer.status, headers });
  }
  return new Response(null, { status: answer.status });
}

/** The body as the definition takes it: raw bytes, parsed JSON, or the refusal that it was not JSON. */
async function readBody(
  c: Context<HostEnv>,
  definition: OperationDefinition,
): Promise<{ ok: true; value: unknown } | { ok: false; error: Response }> {
  const { body } = definition.input;
  if (body === undefined) return { ok: true, value: undefined };
  if (body === "bytes") {
    const { fileBytes } = limitsOf(c.env).publish;
    const read = await readBytes(c.req.raw, fileBytes);
    if (read.ok) return read;
    return {
      ok: false,
      error:
        read.error === "too-large"
          ? errorResponse(
              "too-large",
              `A file is at most ${formatBytes(fileBytes)}${largerFiles(limitsOf(c.env).publish)}`,
            )
          : invalidRequest(
              read.error === "length-required"
                ? "Send the file's bytes with Content-Length."
                : "The body's length differs from its Content-Length. Send the file's bytes whole.",
            ),
    };
  }
  if (definition.input.bodyBytes !== undefined)
    return readBoundedJson(c.req.raw, definition.input.bodyBytes);
  try {
    return { ok: true, value: await c.req.json() };
  } catch {
    return { ok: false, error: invalidRequest("The request body must be JSON.") };
  }
}

/**
 * A JSON body read against its bound, refused before a byte past it is read; no body at all is
 * undefined, which the definition's schema takes as no fields.
 */
export async function readBoundedJson(
  request: Request,
  limit: number,
): Promise<{ ok: true; value: unknown } | { ok: false; error: Response }> {
  if (request.headers.get("Content-Length") === "0" || request.body === null)
    return { ok: true, value: undefined };
  const read = await readBytes(request, limit);
  if (!read.ok)
    return {
      ok: false,
      error:
        read.error === "too-large"
          ? errorResponse("too-large", `This body is at most ${limit / 1024 / 1024} MiB of JSON.`)
          : invalidRequest("Send the body as JSON, with Content-Length."),
    };
  if (read.value.byteLength === 0) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(new TextDecoder().decode(read.value)) };
  } catch {
    return { ok: false, error: invalidRequest("The request body must be JSON.") };
  }
}

/** The revision If-Match names, undefined without one, or the refusal for a malformed one. */
function readPrecondition(
  c: Context<HostEnv>,
  definition: OperationDefinition,
): { ok: true; value: Revision | undefined } | { ok: false; error: Response } {
  const header = c.req.header("If-Match");
  if (definition.input.precondition !== "revision" || header === undefined)
    return { ok: true, value: undefined };
  const parsed = parseRevisionEtag(header);
  return parsed.ok
    ? parsed
    : {
        ok: false,
        error: invalidRequest('If-Match must name one revision as its ETag, such as "r3".'),
      };
}

/**
 * The caller to dispatch with once the body has arrived. A minted publish credential is resolved
 * again here (Codex review of d27b3f6), so a slow upload or publish cannot land after the
 * credential expired or its connection was revoked; its refusal is the same 401. Every other
 * credential was decided once, before the body, unless `every` says the host's credentials end too
 * soon for that, as an organization's do.
 */
export async function recheckAfterBody(
  auth: Authenticated | undefined,
  again: () => Promise<Authenticated | undefined>,
  every = false,
): Promise<Authenticated | undefined | Response> {
  if (auth === undefined || (auth.presented !== "publish-credential" && !every)) return auth;
  return (
    (await again()) ??
    errorResponse(
      "unauthenticated",
      auth.presented === "publish-credential"
        ? publishCredentialMessage
        : "The credential you sent ended while the request was arriving. Nothing changed.",
    )
  );
}

/**
 * Answers one call of `name` over HTTP. A mutation authenticated by the session cookie must come
 * from this host's own page, with its Origin and the page's CSRF token, and so must a read the
 * shell relays for a page, with the token; a bearer token cannot be sent by another site, so it
 * needs neither.
 */
export async function serveOperation(
  c: Context<HostEnv>,
  name: OperationName,
  path: Readonly<Record<string, unknown>> = c.req.param(),
): Promise<Response> {
  const definition = operations.find((candidate) => candidate.name === name);
  if (definition === undefined) throw new Error(`no operation ${name}`);
  const auth =
    definition.gate.kind === "public" ? undefined : await authenticateOperation(c, name, path);
  if (definition.gate.kind !== "public") {
    if (auth === undefined)
      return errorResponse(
        "unauthenticated",
        bearerPublishCredential(c.req.header("Authorization") ?? "") === undefined
          ? organizationHost(c.env)
            ? organizationMessage
            : unauthenticatedMessage(new URL(c.req.url).origin)
          : publishCredentialMessage,
      );
    // A read the shell relays for a page carries the shell page's token as well, so
    // an open page cannot read with a session someone else started later in the same browser.
    const relayedRead =
      definition.http.method === "GET" && c.req.header(fromArtifactHeader) !== undefined;
    if (relayedRead && auth.presented === "session" && (await csrfTokenRefusal(c)) !== undefined)
      return errorResponse(
        "csrf",
        "A read relayed from an artifact's page needs X-Bricole-CSRF with the token of the page that opened it. Reload the page if you signed in again since.",
      );
    if (definition.http.method !== "GET" && auth.presented === "session") {
      const refusal = await csrfRefusal(c);
      if (refusal === "origin")
        return errorResponse(
          "csrf",
          "A browser can change an artifact only from this site's own pages: the Origin header must be this host's. Agents send Authorization: Bearer pat_… instead.",
        );
      if (refusal === "token")
        return errorResponse(
          "csrf",
          'Send X-Bricole-CSRF with the token in the page\'s <meta name="bricole-csrf">. Reload the page if you signed in again since. Agents send Authorization: Bearer pat_… instead.',
        );
    }
  }
  const body = await readBody(c, definition);
  if (!body.ok) return body.error;
  const expected = readPrecondition(c, definition);
  if (!expected.ok) return expected.error;
  const caller = await recheckAfterBody(
    auth,
    () => authenticateOperation(c, name, path),
    organizationHost(c.env),
  );
  if (caller instanceof Response) return caller;
  const relayed = c.req.header(fromArtifactHeader);
  const from = relayed === undefined ? undefined : ArtifactId.safeParse(relayed);
  if (from !== undefined && !from.success)
    return invalidRequest(`${fromArtifactHeader} must name one artifact, as art_….`);
  const input: OperationDefinition["input"] = definition.input;
  const query: Record<string, unknown> = c.req.query();
  for (const [key, schema] of Object.entries(input.query?.shape ?? {})) {
    if (schema.toJSONSchema({ io: "input" }).type === "array" && c.req.queries(key))
      query[key] = c.req.queries(key);
  }
  const raw: RawInput = {
    path,
    query,
    body: body.value,
    expected: expected.value,
  };
  const answer = await invoke(
    name,
    {
      env: c.env,
      auth: caller,
      url: new URL(c.req.url),
      waitUntil: (promise) => c.executionCtx.waitUntil(promise),
      ...(from === undefined ? {} : { fromArtifact: from.data }),
    },
    raw,
  );
  return answerResponse(answer);
}

for (const definition of operations) {
  const route = definition.http.path.replace(/\{([a-z]+)\}/g, ":$1");
  http.on(definition.http.method, route, (c) => serveOperation(c, definition.name));
}
