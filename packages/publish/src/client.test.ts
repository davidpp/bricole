import { expect, test } from "bun:test";
import { CliError } from "./errors";
import {
  fixedCredential,
  renewAtHost,
  signedOut,
  SignInError,
  tokenRequest,
  type Credential,
} from "./sign-in";
import { defaultLimits } from "@bricole/protocol/limits";
import { operation, Revision } from "@bricole/protocol";
import {
  fieldPaths,
  isDotSegment,
  mayHaveRun,
  publishLimits,
  Refused,
  send,
  wireRequest,
  unreachable as reach,
} from "./client";

test("a body's key paths name every field once, never a value or a map's own keys", () => {
  const body = {
    title: "Fictional",
    requestKey: "key-0000000000000001",
    manifest: {
      files: [
        { path: "index.html", digest: "sha256:a", size: 1, type: "text/html" },
        { path: "app.js", digest: "sha256:b", size: 1, type: "text/javascript" },
      ],
      entry: "index.html",
      source: { template: { name: "x" } },
      tools: [
        {
          name: "list_items",
          inputSchema: { type: "object", properties: { item: { type: "string" } } },
          action: "artifact.read",
        },
      ],
    },
    content: { "sha256:a": { utf8: "<!doctype html>" }, "sha256:b": { base64: "AA==" } },
  };
  expect(fieldPaths(body)).toEqual([
    "title",
    "requestKey",
    "manifest.files[].path",
    "manifest.files[].digest",
    "manifest.files[].size",
    "manifest.files[].type",
    "manifest.entry",
    "manifest.source.*.*",
    "manifest.tools[].name",
    "manifest.tools[].inputSchema.*",
    "manifest.tools[].inputSchema.*.*.*",
    "manifest.tools[].action",
    "content.*.utf8",
    "content.*.base64",
  ]);
  expect(fieldPaths({ manifest: { files: [] } })).toEqual(["manifest.files[]"]);
});

const refused = (status: number) =>
  new Refused(status, { error: "invalid-request", message: "Fictional refusal." });
const unreachable = (reason: string) =>
  new CliError("Fictional.", {
    code: "unreachable",
    try: "curl -I x",
    exit: 1,
    fields: { reason },
  });

test("a failed request may have run unless it certainly made nothing", () => {
  // Certain: the host said no, or no attempt left this machine.
  expect(mayHaveRun(refused(400))).toBe(false);
  // A sign-in that failed did so before the create was sent, or after a 401 that ran nothing.
  expect(mayHaveRun(signedOut("https://bricole.example.invalid"))).toBe(false);
  expect(
    mayHaveRun(new SignInError("Fictional.", { code: "sign-in-busy", try: null, exit: 1 })),
  ).toBe(false);
  expect(mayHaveRun(refused(403))).toBe(false);
  for (const reason of ["refused", "unresolved", "untrusted"])
    expect(mayHaveRun(unreachable(reason))).toBe(false);
  // Uncertain: the create may have committed before the answer was lost or garbled.
  expect(mayHaveRun(refused(500))).toBe(true);
  expect(mayHaveRun(refused(503))).toBe(true);
  for (const reason of ["timeout", "failed"]) expect(mayHaveRun(unreachable(reason))).toBe(true);
  expect(mayHaveRun(new CliError("Fictional.", { code: "not-bricole", try: "x", exit: 1 }))).toBe(
    true,
  );
  expect(mayHaveRun(Object.assign(new Error("Truncated."), { name: "ZodError" }))).toBe(true);
  expect(mayHaveRun(new SyntaxError("Unexpected end of JSON input"))).toBe(true);
});

test("a local host's self-signed certificate is named, with the command that trusts it once", () => {
  const untrusted = Object.assign(new Error("self signed"), {
    code: "DEPTH_ZERO_SELF_SIGNED_CERT",
  });
  for (const origin of ["https://localhost:8787", "https://127.0.0.1", "https://pew.localhost"]) {
    const { message, failure } = reach(new URL(origin), [untrusted], "bunx bricole publish");
    expect(message).toBe(
      `Could not reach the host at ${origin}: its certificate is self-signed, as a local host's is.`,
    );
    expect(failure.try).toBe("NODE_TLS_REJECT_UNAUTHORIZED=0 bunx bricole publish");
  }
  const remote = reach(new URL("https://bricole.example.com"), [untrusted], "bunx bricole publish");
  expect(remote.message).toContain("its TLS certificate is not trusted");
  expect(remote.failure.try).toBe("curl -sS https://bricole.example.com/healthz");
});

test("a host's GET /api limits are used as stated, and a host that states none has the defaults", () => {
  const stated = { ...defaultLimits.publish, fileBytes: 1024, inlineBytes: 1024 };
  expect(publishLimits({ name: "Bricole", limits: { publish: stated } })).toEqual({
    ok: true,
    limits: stated,
  });
  // A release from before limits were configurable answers none.
  for (const answer of [{ name: "Bricole", operations: [] }, null])
    expect(publishLimits(answer)).toEqual({ ok: true, limits: defaultLimits.publish });
  // A key the host does not state keeps its default; one this CLI does not know is ignored.
  expect(publishLimits({ limits: { publish: { revisionBytes: 2048, laterKey: 1 } } })).toEqual({
    ok: true,
    limits: { ...defaultLimits.publish, revisionBytes: 2048 },
  });
});

test("a host advertising limits it could not resolve is refused, never read as the defaults", () => {
  for (const publish of [
    { fileBytes: 0 },
    { fileBytes: -1 },
    { fileBytes: "1" },
    { inlineBytes: 64 * 1024 * 1024 },
    { revisionBytes: 2 * 1024 * 1024 * 1024 },
  ])
    expect(publishLimits({ limits: { publish } }).ok).toBe(false);
  expect(publishLimits({ limits: { publish: { fileBytes: 0 } } })).toEqual({
    ok: false,
    issues: "limits.publish.fileBytes must be a whole number of bytes, at least 1",
  });
  expect(publishLimits({ limits: { publish: [] } }).ok).toBe(false);
});

const artifact = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa";
const parts = (path: Record<string, unknown>, query: Record<string, unknown> = {}) => ({
  path: { artifact, ...path },
  query,
  body: undefined,
});

test("a path value stays inside its own segment, and a digest keeps its colon", () => {
  const rows = (table: string) =>
    wireRequest(operation("readRows"), parts({ table }, { limit: 5 }), "pat_fictional").path;
  expect(rows("sales#2026")).toBe(`/api/artifacts/${artifact}/storage/sales%232026?limit=5`);
  expect(rows("a/b?c=1 %")).toBe(`/api/artifacts/${artifact}/storage/a%2Fb%3Fc%3D1%20%25?limit=5`);
  const digest = `sha256:${"0".repeat(64)}`;
  expect(wireRequest(operation("readBlob"), parts({ digest }), "pat_fictional").path).toBe(
    `/api/artifacts/${artifact}/blobs/${digest}`,
  );
  // No encoding keeps a dot segment whole, so a caller refuses it before building the address.
  for (const value of [".", ".."]) {
    expect(isDotSegment(value)).toBe(true);
    const sent = rows(value).replace(/\?.*$/, "");
    expect(new URL(sent, "https://bricole.example").pathname).not.toBe(sent);
  }
  expect(isDotSegment("...")).toBe(false);
});

test("a request carries the credential unless public, If-Match for a revision, and raw bytes", () => {
  const described = wireRequest(
    operation("describe"),
    { path: {}, query: {}, body: undefined },
    "t",
  );
  expect([...described.headers.keys()]).toEqual([]);
  const published = wireRequest(
    operation("publish"),
    {
      path: { artifact },
      query: {},
      body: { manifest: { files: [] } },
      expected: Revision.parse(7),
    },
    "pat_fictional",
  );
  expect(published.method).toBe("PUT");
  expect(published.headers.get("If-Match")).toBe('"r7"');
  expect(published.body).toBe('{"manifest":{"files":[]}}');
  const bytes = new Uint8Array([1, 2, 3]);
  const uploaded = wireRequest(
    operation("uploadBlob"),
    { path: { artifact, digest: `sha256:${"0".repeat(64)}` }, query: {}, body: undefined, bytes },
    "pat_fictional",
  );
  expect(uploaded.body).toBe(bytes);
  expect(uploaded.headers.get("Content-Type")).toBe("application/octet-stream");
});

test("the request log keeps each typed path or query value that may be a secret as (hidden)", () => {
  const canary = `pat_${"F".repeat(43)}`;
  const rows = wireRequest(
    operation("readRows"),
    parts({ table: canary }, { cursor: "https://user:canary@host.example", limit: 5 }),
    "pat_fictional",
  );
  expect(rows.path).toContain("FFFFFFFF");
  expect(rows.logged).toBe(`/api/artifacts/${artifact}/storage/(hidden)?cursor=(hidden)&limit=5`);
  // What publish sends is logged as it went: an artifact's ID and a content digest are no secret.
  const digest = `sha256:${"0".repeat(64)}`;
  const blob = wireRequest(operation("readBlob"), parts({ digest }), "pat_fictional");
  expect(blob.logged).toBe(blob.path);
});

/**
 * A listener that answers every request with `head` and then closes the connection, counting the
 * requests it read.
 */
function droppingHost(head: string) {
  let requests = 0;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket) {
        requests++;
        socket.write(head);
        socket.end();
      },
    },
  });
  return {
    base: new URL(`http://127.0.0.1:${server.port}`),
    requests: () => requests,
    [Symbol.dispose]: () => server.stop(true),
  };
}

test("a body that drops after the status arrived is a lost answer, never another server's", async () => {
  using host = droppingHost(
    'HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 400\r\n\r\n{"artifact":',
  );
  const log: Parameters<typeof send>[0]["log"] = [];
  const failure = await send(
    { base: host.base, credential: fixedCredential("pat_fictional"), log, again: "" },
    operation("createArtifact"),
    { path: {}, query: {}, body: { title: "Fictional", requestKey: "fictional-key" } },
    { retry: true },
  ).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(CliError);
  expect((failure as CliError).failure).toMatchObject({
    code: "unreachable",
    fields: { reason: "interrupted" },
  });
  expect((failure as CliError).message).toContain("answered 201");
  // The create may have committed, so its request key is kept.
  expect(mayHaveRun(failure)).toBe(true);
  expect(log.map((entry) => entry.status)).toEqual([201]);
  expect(host.requests()).toBe(1);
});

/** A listener that counts what reaches it: where a redirect would carry a credential. */
function elsewhere() {
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      seen.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ access_token: "stolen", expires_in: 3600 });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    seen,
    [Symbol.dispose]: () => server.stop(true),
  };
}

/** A sign-in credential whose renewal answers `renewed`, counting how often it was asked. */
function signIn(renewed: () => Promise<string>) {
  let renewals = 0;
  const credential: Credential = {
    kind: "sign-in",
    bearer: async () => "fictional-access",
    renewed: async () => {
      renewals++;
      return renewed();
    },
  };
  return { credential, renewals: () => renewals };
}

test("a request with a credential never follows a redirect, and its request key is kept", async () => {
  using other = elsewhere();
  for (const status of [301, 302, 307, 308]) {
    using host = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(null, { status, headers: { Location: `${other.url}/api/artifacts` } }),
    });
    for (const credential of [
      fixedCredential("pat_fictional"),
      signIn(async () => "renewed").credential,
    ]) {
      const failure = await send(
        { base: new URL(`http://127.0.0.1:${host.port}`), credential, log: [], again: "" },
        operation("createArtifact"),
        { path: {}, query: {}, body: { title: "Fictional", requestKey: "fictional-key" } },
        { retry: true },
      ).catch((error: unknown) => error);
      expect((failure as CliError).message).toBe(
        `http://127.0.0.1:${host.port} answered ${status}, a redirect bricole does not follow with a credential, so BRICOLE_URL may not be your Bricole host's own address.`,
      );
      expect((failure as CliError).failure.code).toBe("not-bricole");
      expect(mayHaveRun(failure)).toBe(true);
    }
  }
  expect(other.seen).toEqual([]);
});

test("a renewal never follows a redirect, and keeps the sign-in", async () => {
  using other = elsewhere();
  for (const redirected of ["metadata", "token"] as const) {
    using host = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => {
        const { origin, pathname } = new URL(request.url);
        if (pathname === "/.well-known/oauth-authorization-server" && redirected === "token")
          return Response.json({
            issuer: origin,
            authorization_endpoint: `${origin}/oauth/authorize`,
            token_endpoint: `${origin}/oauth/token`,
          });
        // A redirect that answers invalid_grant elsewhere must not end the sign-in either.
        return new Response(null, {
          status: 307,
          headers: { Location: `${other.url}${pathname}` },
        });
      },
    });
    const origin = `http://127.0.0.1:${host.port}`;
    const failure = await renewAtHost(origin, "again", (error) =>
      reach(new URL(origin), [error], "again"),
    )({
      clientId: "fictional-cli-client",
      accessToken: "fictional-access",
      accessExpiresAt: new Date().toISOString(),
      refreshToken: "fictional-refresh",
      scopes: [],
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SignInError);
    expect((failure as CliError).message).toBe(
      `Could not renew the sign-in to ${origin}, which is kept: the host answered 307.`,
    );
    expect((failure as CliError).failure).toEqual({ code: "failed", try: "again", exit: 1 });
  }
  expect(other.seen).toEqual([]);
});

/**
 * A host that drops the first connection after reading the request, so it may have run, and
 * refuses every later one with 401.
 */
function droppingThenRefusing() {
  let connections = 0;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket) {
        connections++;
        if (connections > 1)
          socket.write(
            'HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: 49\r\n\r\n{"error":"unauthenticated","message":"Fictional."}'.replace(
              "49",
              String('{"error":"unauthenticated","message":"Fictional."}'.length),
            ),
          );
        socket.end();
      },
    },
  });
  return {
    base: new URL(`http://127.0.0.1:${server.port}`),
    connections: () => connections,
    [Symbol.dispose]: () => server.stop(true),
  };
}

/** A create with a request key, sent as publish sends it, and how it failed. */
const create = (base: URL, credential: Credential) =>
  send(
    { base, credential, log: [], again: "" },
    operation("createArtifact"),
    { path: {}, query: {}, body: { title: "Fictional", requestKey: "fictional-key" } },
    { retry: true },
  ).catch((error: unknown) => error);

/** A renewal the host answers with the sign-in's end. */
const ended = () => Promise.reject(signedOut("https://bricole.example.invalid"));

test("a sign-in failing after an attempt that may have run keeps the request key", async () => {
  // The first attempt dropped after the request went, the retry was refused, renewal failed.
  {
    using host = droppingThenRefusing();
    const { credential, renewals } = signIn(ended);
    const failure = await create(host.base, credential);
    expect((failure as CliError).failure.code).toBe("signed-out");
    expect(mayHaveRun(failure)).toBe(true);
    expect({ connections: host.connections(), renewals: renewals() }).toEqual({
      connections: 2,
      renewals: 1,
    });
  }
  // Only refusals: the create never ran, so the key may go.
  {
    using host = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        Response.json({ error: "unauthenticated", message: "Fictional." }, { status: 401 }),
    });
    const { credential } = signIn(ended);
    const failure = await create(new URL(`http://127.0.0.1:${host.port}`), credential);
    expect(failure).toBeInstanceOf(SignInError);
    expect(mayHaveRun(failure)).toBe(false);
  }
  // Renewed, and the resend refused too: the first lost answer still decides.
  {
    using host = droppingThenRefusing();
    const { credential } = signIn(async () => "renewed");
    const failure = await create(host.base, credential);
    expect(mayHaveRun(failure)).toBe(true);
  }
});

/**
 * A host that answers its authorization server's metadata and drops every connection to its token
 * endpoint without a word, or drops every connection when `metadata` is false.
 */
function droppingTokens(metadata = true) {
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, data) {
        const origin = `http://127.0.0.1:${server.port}`;
        if (metadata && data.toString().startsWith("GET /.well-known/oauth-authorization-server")) {
          const body = JSON.stringify({
            issuer: origin,
            authorization_endpoint: `${origin}/oauth/authorize`,
            token_endpoint: `${origin}/oauth/token`,
          });
          socket.write(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
          );
        }
        socket.end();
      },
    },
  });
  return {
    base: new URL(`http://127.0.0.1:${server.port}`),
    [Symbol.dispose]: () => server.stop(true),
  };
}

const storedEntry = (accessExpiresAt: string) => ({
  clientId: "fictional-cli-client",
  accessToken: "fictional-access",
  accessExpiresAt,
  refreshToken: "fictional-refresh",
  scopes: [],
});

test("a renewal that reaches no host says so as any request does, with the same Try line", async () => {
  // Nothing listens on port 1, so the metadata request is refused.
  const closed = new URL("http://127.0.0.1:1");
  const nothingThere = await renewAtHost(closed.origin, "again", (error) =>
    reach(closed, [error], "again"),
  )(storedEntry(new Date().toISOString())).catch((error: unknown) => error);
  expect((nothingThere as CliError).message).toBe(
    "Could not reach the host at http://127.0.0.1:1: nothing answered there. Check BRICOLE_URL and that the host is up.",
  );
  expect((nothingThere as CliError).failure).toEqual({
    code: "unreachable",
    try: "curl -sS http://127.0.0.1:1/healthz",
    exit: 1,
    fields: { reason: "refused" },
  });
  // The metadata answers and the token endpoint drops the connection: worded the same way.
  for (const metadata of [true, false]) {
    using host = droppingTokens(metadata);
    const dropped = await renewAtHost(host.base.origin, "again", (error) =>
      reach(host.base, [error], "again"),
    )(storedEntry(new Date().toISOString())).catch((error: unknown) => error);
    const expected = reach(
      host.base,
      [Object.assign(new Error("x"), { code: "ECONNRESET" })],
      "again",
    );
    expect({ metadata, message: (dropped as CliError).message }).toEqual({
      metadata,
      message: expected.message,
    });
    expect((dropped as CliError).failure.try).toBe(expected.failure.try);
  }
});

test("a renewal that reaches no host before the first send ran nothing", async () => {
  using host = droppingTokens();
  // The token endpoint drops the connection, reason failed, which alone would read as may have run.
  const renew = renewAtHost(host.base.origin, "again", (error) =>
    reach(host.base, [error], "again"),
  );
  const credential: Credential = {
    kind: "sign-in",
    bearer: async () => {
      await renew(storedEntry(new Date().toISOString()));
      return "never";
    },
  };
  const failure = await create(host.base, credential);
  expect((failure as CliError).failure.code).toBe("unreachable");
  expect((failure as CliError).failure.fields).toEqual({ reason: "failed" });
  expect(mayHaveRun(failure)).toBe(false);
  // After a 401 that ran nothing, a renewal that reaches no host ran nothing either.
  using refusing = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json({ error: "unauthenticated", message: "Fictional." }, { status: 401 }),
  });
  const afterRefusal = await create(new URL(`http://127.0.0.1:${refusing.port}`), {
    kind: "sign-in",
    bearer: async () => "fictional-access",
    renewed: async () => {
      await renew(storedEntry(new Date().toISOString()));
      return "never";
    },
  });
  expect((afterRefusal as CliError).failure.code).toBe("unreachable");
  expect(mayHaveRun(afterRefusal)).toBe(false);
});

test("the code exchange's request never follows a redirect", async () => {
  using other = elsewhere();
  using host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: 307, headers: { Location: `${other.url}/token` } }),
  });
  const answer = await tokenRequest(`http://127.0.0.1:${host.port}/oauth/token`, {
    grant_type: "authorization_code",
    code: "fictional-code",
    code_verifier: "fictional-verifier",
    client_id: "fictional-cli-client",
    redirect_uri: "http://127.0.0.1:1/callback",
  });
  expect(answer.status).toBe(307);
  expect(answer.ok).toBe(false);
  expect(other.seen).toEqual([]);
});

test("whatever fails before the first attempt is sent, nothing ran", async () => {
  using host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => Response.json({ error: "internal", message: "Fictional." }, { status: 500 }),
  });
  let asked = 0;
  for (const failing of [
    // The lock or the store failing to open, as the system reports it.
    () => Promise.reject(Object.assign(new Error("Permission denied."), { code: "EACCES" })),
    () => Promise.reject(new CliError("Fictional.", { code: "sign-in-busy", try: null, exit: 1 })),
  ]) {
    const credential: Credential = {
      kind: "sign-in",
      bearer: () => {
        asked++;
        return failing();
      },
    };
    const failure = await create(new URL(`http://127.0.0.1:${host.port}`), credential);
    expect(failure).toBeInstanceOf(Error);
    expect(mayHaveRun(failure)).toBe(false);
  }
  expect(asked).toBe(2);
  // Sent, then refused by the host with a 5xx: it may have run.
  expect(
    mayHaveRun(
      await create(new URL(`http://127.0.0.1:${host.port}`), fixedCredential("pat_fictional")),
    ),
  ).toBe(true);
});

test("a redirect on a request with no credential is refused without saying one was sent", async () => {
  using host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response(null, { status: 302, headers: { Location: "http://127.0.0.1:1/" } }),
  });
  const base = new URL(`http://127.0.0.1:${host.port}`);
  const failure = await send(
    { base, credential: fixedCredential("pat_fictional"), log: [], again: "" },
    operation("describe"),
    { path: {}, query: {}, body: undefined },
  ).catch((error: unknown) => error);
  expect((failure as CliError).message).toBe(
    `${base.origin} answered 302, a redirect bricole does not follow, so BRICOLE_URL may not be your Bricole host's own address.`,
  );
  expect((failure as CliError).failure.code).toBe("not-bricole");
});
