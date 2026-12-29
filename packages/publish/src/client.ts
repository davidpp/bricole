import {
  ApiError,
  Discovery,
  ArtifactRevision,
  BlobProgress,
  operation as definitionOf,
  PublishAnswer,
  revisionEtag,
  type ActorId,
  type ArtifactId,
  type CreateArtifactRequest,
  type Digest,
  type Operation,
  type OperationInput,
  type OperationName,
  type PublishRequest,
  type Revision,
  type SplitArguments,
} from "@bricole/protocol";
import { defaultLimits, resolveLimits, type Limits } from "@bricole/protocol/limits";
import { CliError, redacted, program } from "./errors";
import { quietFetch } from "./quiet-fetch";
import { SignInError, type Credential } from "./sign-in";

// The public HTTP operations this CLI speaks, with an agent token, a minted publish credential or
// a sign-in's access token. Each goes only in the Authorization header: never in a URL, an
// argument or anything this CLI prints. The one credential that ever rides a URL is `login`'s
// authorization code, on its way back to this computer, as OAuth requires.

/** A refusal the host answered, with its code, sentence and recovery fields. */
export class Refused extends Error {
  readonly status: number;
  readonly body: ApiError;
  /** An earlier attempt of the same request lost its answer, so it may have run all the same. */
  readonly afterLostAnswer: boolean;

  constructor(status: number, body: ApiError, afterLostAnswer = false) {
    super(`${status} ${body.error}: ${body.message}`);
    this.status = status;
    this.body = body;
    this.afterLostAnswer = afterLostAnswer;
  }
}

/** Why an attempt got no answer, and whether it failed before any request was sent. */
function why(error: unknown): { reason: string; text: string; unsent: boolean } {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === "ECONNREFUSED" || code === "ConnectionRefused")
    return { reason: "refused", text: "nothing answered there", unsent: true };
  if (code === "ENOTFOUND")
    return { reason: "unresolved", text: "that name does not resolve", unsent: true };
  if (typeof code === "string" && /CERT|SSL|TLS/i.test(code))
    return { reason: "untrusted", text: "its TLS certificate is not trusted", unsent: true };
  if (code === "ETIMEDOUT" || code === "TimeoutError")
    return { reason: "timeout", text: "the connection timed out", unsent: false };
  return { reason: "failed", text: "the connection failed", unsent: false };
}

/** A host on this machine, whose certificate is self-signed (`bun run dev`). */
const isLocal = ({ hostname }: URL) =>
  hostname === "localhost" || hostname === "127.0.0.1" || hostname.endsWith(".localhost");

/**
 * A request that got no answer, in words, never a system error name. When one attempt may have
 * reached the host and its retry was refused, the first attempt decides: `unsent` holds only when
 * no attempt can have reached it. `again` is the reader's command, for a local host's certificate.
 */
export function unreachable(base: URL, errors: readonly unknown[], again: string): CliError {
  const attempts = errors.map(why);
  const decisive = attempts.find((attempt) => !attempt.unsent) ?? attempts.at(-1) ?? why(undefined);
  const fields = { reason: decisive.reason };
  if (decisive.reason === "untrusted" && isLocal(base))
    return new CliError(
      `Could not reach the host at ${base.origin}: its certificate is self-signed, as a local host's is.`,
      { code: "unreachable", try: `NODE_TLS_REJECT_UNAUTHORIZED=0 ${again}`, exit: 1, fields },
    );
  return new CliError(
    `Could not reach the host at ${base.origin}: ${decisive.text}. Check BRICOLE_URL and that the host is up.`,
    { code: "unreachable", try: `curl -sS ${base.origin}/healthz`, exit: 1, fields },
  );
}

/**
 * What `send` knows of a failure whatever its class: it came before any attempt was sent, so
 * nothing ran, or after an attempt that may have reached the host and lost its answer, so the
 * request may have run whatever failed next.
 */
const unsentFailures = new WeakSet<object>();
const afterLostAnswer = new WeakSet<object>();

const marked = (set: WeakSet<object>, error: unknown) => {
  if (typeof error === "object" && error !== null) set.add(error);
};

/**
 * Whether a failed request may have run at the host, so a request key it carried must be kept and
 * named: the one outcome `call` and `publish` both read. It may have run after a 5xx, a timeout, a
 * dropped connection, a redirect, an answer that is not a Bricole host's JSON, or anything that
 * failed after an attempt lost its answer. It did not when nothing was sent (whatever failed
 * first, the sign-in, its lock or its store included), when no attempt left this machine, or when
 * the host refused it with a 4xx and no earlier attempt had lost its answer.
 */
export function mayHaveRun(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    if (unsentFailures.has(error)) return false;
    if (afterLostAnswer.has(error)) return true;
  }
  if (error instanceof SignInError) return false;
  if (error instanceof Refused)
    return error.status < 400 || error.status >= 500 || error.afterLostAnswer;
  if (!(error instanceof CliError) || error.failure.code !== "unreachable") return true;
  return !["refused", "unresolved", "untrusted"].includes(String(error.failure.fields?.["reason"]));
}

/**
 * An answer whose status arrived and whose body did not: the connection dropped while it was read.
 * Its code is unreachable's, with reason `interrupted`, so a caller treats it as the lost answer it
 * is and keeps a request key.
 */
const interrupted = (base: URL, status: number) =>
  new CliError(
    `${base.origin} answered ${status}, then the connection dropped before the rest of the answer arrived.`,
    {
      code: "unreachable",
      try: `curl -sS ${base.origin}/healthz`,
      exit: 1,
      fields: { reason: "interrupted" },
    },
  );

/**
 * A redirect, which a request carrying a credential never follows, since it would carry the
 * credential to another address. A Bricole host answers its operations where they are asked.
 */
const redirected = (base: URL, status: number, signed: boolean) =>
  new CliError(
    `${base.origin} answered ${status}, a redirect bricole does not follow${signed ? " with a credential" : ""}, so BRICOLE_URL may not be your Bricole host's own address.`,
    { code: "not-bricole", try: `curl -sSI ${base.origin}/api`, exit: 1 },
  );

/** An answer that is not a Bricole host's: BRICOLE_URL most likely names another server. */
const notBricole = (base: URL, status: number) =>
  new CliError(
    `${base.origin} answered ${status} with something other than a Bricole host's JSON. Check that BRICOLE_URL is your Bricole host.`,
    { code: "not-bricole", try: "export BRICOLE_URL=https://your-host.example.com", exit: 1 },
  );

/**
 * The publish limits a GET /api answer states, over the compiled defaults, or why they are not
 * limits a host may enforce. A host from before limits were configurable answers none, and a key
 * it does not state is at its default; a key this CLI does not know, from a later host, is ignored.
 * A stated value is checked as an operator's would be, by resolveLimits: a host that advertises
 * one it could not have resolved is broken, and its limits are not guessed.
 */
export function publishLimits(
  answer: unknown,
):
  | { readonly ok: true; readonly limits: Limits["publish"] }
  | { readonly ok: false; readonly issues: string } {
  const stated = (answer as { limits?: { publish?: unknown } } | null)?.limits?.publish;
  if (stated === undefined) return { ok: true, limits: defaultLimits.publish };
  const known =
    typeof stated === "object" && stated !== null && !Array.isArray(stated)
      ? Object.fromEntries(
          Object.entries(stated).filter(([key]) => Object.hasOwn(defaultLimits.publish, key)),
        )
      : stated;
  const resolved = resolveLimits({ publish: known });
  return resolved.ok
    ? { ok: true, limits: resolved.limits.publish }
    : {
        ok: false,
        issues: resolved.issues
          .map((issue) => `${["limits", ...issue.path].join(".")} ${issue.message}`)
          .join("; "),
      };
}

export type Host = {
  /** The publish limits this host enforces, from GET /api, which needs no credential. */
  readonly limits: () => Promise<Limits["publish"]>;
  readonly create: (request: CreateArtifactRequest) => Promise<ArtifactRevision>;
  readonly read: (artifact: ArtifactId) => Promise<ArtifactRevision>;
  readonly readRevision: (artifact: ArtifactId, revision: number) => Promise<ArtifactRevision>;
  /** True when the host stored the bytes now, false when it already held them. */
  readonly upload: (artifact: ArtifactId, digest: Digest, bytes: Uint8Array) => Promise<boolean>;
  readonly publish: (
    artifact: ArtifactId,
    expected: Revision,
    request: PublishRequest,
  ) => Promise<PublishAnswer>;
  /** The actor this credential acts as, from the artifact's discovery. */
  readonly actor: (artifact: ArtifactId) => Promise<ActorId>;
};

/**
 * One request as `--json` reports it: which operation, where, its answer's status, the names of
 * the headers sent and the key paths of the body, never a value. Array items read `[]`, and the
 * keys of an open map, such as content's digests or a tool's schema, read `*`.
 */
export type LoggedRequest = {
  readonly operation: OperationName;
  readonly method: string;
  readonly path: string;
  readonly status: number | null;
  readonly headers: readonly string[];
  readonly fields: readonly string[];
};

/** Maps keyed by data: content's digests. Their values are protocol shapes again. */
const keyedByData = new Set(["content"]);
/** Open JSON the app writes: every key below is the app's own. */
const opaque = new Set([
  "manifest.source",
  "manifest.tools[].inputSchema",
  "manifest.tools[].outputSchema",
]);

/** The key paths of a JSON body, each once, in the order they first appear. */
export function fieldPaths(value: unknown, path = "", inOpaque = false): string[] {
  const join = (key: string) => (path === "" ? key : `${path}.${key}`);
  let paths: string[];
  if (Array.isArray(value))
    paths =
      value.length === 0
        ? [`${path}[]`]
        : value.flatMap((item) => fieldPaths(item, `${path}[]`, inOpaque));
  else if (typeof value === "object" && value !== null && Object.keys(value).length > 0) {
    const hidden = inOpaque || opaque.has(path);
    const keyed = hidden || keyedByData.has(path);
    paths = Object.entries(value).flatMap(([key, member]) =>
      fieldPaths(member, join(keyed ? "*" : key), hidden),
    );
  } else paths = [path];
  return [...new Set(paths)];
}

/**
 * Who sends a request: the host, the credential, the log each request is added to, and the reader's
 * command, which a Try line repeats when only a setting must change.
 */
export type Caller = {
  readonly base: URL;
  /** Undefined only for a public operation, which carries none. */
  readonly credential: Credential | undefined;
  readonly log: LoggedRequest[];
  readonly again: string;
};

/**
 * One request's parts as `splitArguments` splits a tool's arguments, with its bytes decoded and its
 * expected revision parsed.
 */
export type RequestParts = Omit<SplitArguments, "bytes" | "expected"> & {
  readonly bytes?: Uint8Array | undefined;
  readonly expected?: Revision | undefined;
};

/**
 * One path value as an address carries it: encoded, so `#`, `?`, `/`, `%` or a space stays inside
 * its own segment, with a digest's `:` kept as it is.
 */
export const pathSegment = (value: string) => encodeURIComponent(value).replaceAll("%3A", ":");

/**
 * True for `.` and `..`, which no encoding keeps whole: a URL parser reads either, `%2e` included,
 * as a step up the path, so the request would reach another route.
 */
export const isDotSegment = (value: string) => value === "." || value === "..";

/** How URLSearchParams writes the stand-in, put back so a logged query reads (hidden). */
const hiddenInQuery = new URLSearchParams({ x: "(hidden)" }).toString().slice(2);

/** What goes over the wire for one operation, before anything is sent. */
export type WireRequest = {
  readonly method: string;
  /** The path and query, each value in its place. */
  readonly path: string;
  /** `path` as the request log keeps it: each value that may be a secret replaced by (hidden). */
  readonly logged: string;
  readonly headers: Headers;
  readonly body: string | Uint8Array | undefined;
  /** The JSON body as sent, for the request log; undefined for none or raw bytes. */
  readonly json: unknown;
};

/**
 * One operation's request where its definition puts each part: the path's parameters encoded, the
 * query in its keys' order, a JSON or raw body, and If-Match for a revision precondition. A public
 * operation carries no credential.
 */
export function wireRequest(
  definition: Operation,
  parts: RequestParts,
  bearer: string,
): WireRequest {
  const input: OperationInput = definition.input;
  const address = (value: (text: string) => string) => {
    const query = new URLSearchParams();
    for (const [key, given] of Object.entries(parts.query))
      for (const item of Array.isArray(given) ? given : [given])
        if (item !== undefined) query.append(key, value(String(item)));
    return (
      definition.http.path.replace(/\{(\w+)\}/g, (_, name: string) =>
        pathSegment(value(String(parts.path[name]))),
      ) + (query.size === 0 ? "" : `?${query.toString().replaceAll(hiddenInQuery, "(hidden)")}`)
    );
  };
  const path = address((text) => text);
  const logged = address((text) => (redacted(text) === text ? text : "(hidden)"));
  const json = input.body === undefined || input.body === "bytes" ? undefined : parts.body;
  const headers = new Headers(
    definition.gate.kind === "public" ? {} : { Authorization: `Bearer ${bearer}` },
  );
  let body: string | Uint8Array | undefined;
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  } else if (input.body === "bytes" && parts.bytes !== undefined) {
    headers.set("Content-Type", "application/octet-stream");
    body = parts.bytes;
  }
  if (input.precondition === "revision" && parts.expected !== undefined)
    headers.set("If-Match", revisionEtag(parts.expected));
  return { method: definition.http.method, path, logged, headers, body, json };
}

/** A success as the definition names its body: JSON, raw bytes with their type, or nothing. */
export type Answer =
  | { readonly status: number; readonly kind: "json"; readonly body: unknown }
  | {
      readonly status: number;
      readonly kind: "bytes";
      readonly bytes: Uint8Array;
      readonly type: string;
    }
  | { readonly status: number; readonly kind: "empty" };

/**
 * Sends one operation's request. Answers a success as the definition's response for that status
 * names it; a refusal throws Refused, and no answer throws unreachable's error. A dropped connection
 * is tried once more only with retry: true, which the caller sets for a request a replay cannot
 * make wrong.
 */
export async function send(
  caller: Caller,
  definition: Operation,
  parts: RequestParts,
  options: { readonly retry?: boolean } = {},
): Promise<Answer> {
  const { base, credential, log, again } = caller;
  const signed = definition.gate.kind !== "public" && credential !== undefined;
  /** Every attempt that got no answer, across the resend after a renewal too. */
  const failed: unknown[] = [];
  /** Whether an attempt may have reached the host and lost its answer, so may have run. */
  const lostAnswer = () => failed.some((attempt) => !why(attempt).unsent);
  /** Set as the first attempt starts: before it, nothing was sent. */
  let attempted = false;
  /** One request with `bearer`, tried once more after a dropped connection when retry is set. */
  const sent = async (bearer: string) => {
    const { method, path, logged, headers, body, json } = wireRequest(definition, parts, bearer);
    const attempt = () => {
      attempted = true;
      return quietFetch(new URL(path, base), {
        method,
        headers,
        redirect: "manual",
        ...(body ? { body } : {}),
      });
    };
    // The log keeps each typed value masked, so no printer of it has to remember to.
    const entry = {
      operation: definition.name,
      method,
      path: logged,
      headers: ["Authorization", "Content-Type", "If-Match"].filter((name) => headers.has(name)),
      fields: json === undefined ? [] : fieldPaths(json),
    };
    let response: Response;
    try {
      try {
        response = await attempt();
      } catch (error) {
        failed.push(error);
        if (options.retry !== true) throw error;
        response = await attempt();
      }
    } catch (error) {
      if (failed.at(-1) !== error) failed.push(error);
      log.push({ ...entry, status: null });
      throw unreachable(base, failed, again);
    }
    log.push({ ...entry, status: response.status });
    return response;
  };
  let bearer: string;
  let response: Response;
  try {
    bearer = signed ? await credential.bearer() : "";
    response = await sent(bearer);
  } catch (error) {
    // Whatever failed before the first attempt left this machine, the sign-in's lock or store
    // included, nothing was sent.
    if (!attempted) marked(unsentFailures, error);
    throw error;
  }
  // The host decides the credential before it reads the body, so a 401 ran nothing: a sign-in is
  // renewed and the request sent once more. An earlier attempt whose answer was lost may still
  // have run, so whatever fails from here keeps that.
  if (response.status === 401 && signed && credential.renewed !== undefined) {
    await response.body?.cancel();
    let renewed: string;
    try {
      renewed = await credential.renewed(bearer);
    } catch (error) {
      marked(lostAnswer() ? afterLostAnswer : unsentFailures, error);
      throw error;
    }
    response = await sent(renewed);
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw redirected(base, response.status, signed);
  }
  const kind = response.ok
    ? definition.responses.find((success) => success.status === response.status)?.body.kind
    : undefined;
  if (kind === "empty") return { status: response.status, kind };
  // A body that stops arriving after the status did is a lost answer, as no answer at all is: the
  // request reached the host and may have taken effect.
  const received = <T>(read: Promise<T>) =>
    read.catch(() => {
      throw interrupted(base, response.status);
    });
  if (kind === "bytes")
    return {
      status: response.status,
      kind,
      bytes: new Uint8Array(await received(response.arrayBuffer())),
      type: response.headers.get("Content-Type") ?? "application/octet-stream",
    };
  const text = await received(response.text());
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw notBricole(base, response.status);
  }
  if (!response.ok) {
    const error = ApiError.safeParse(parsed);
    throw error.success
      ? new Refused(response.status, error.data, lostAnswer())
      : notBricole(base, response.status);
  }
  return { status: response.status, kind: "json", body: parsed };
}

/** Files up to this size are sent whole without asking the host's limits first. */
const smallBytes = 1024 * 1024;

/** `again` is the reader's command, which a Try line repeats when only a setting must change. */
export function host(
  base: URL,
  credential: Credential,
  log: LoggedRequest[] = [],
  again = "",
): Host {
  const caller: Caller = { base, credential, log, again };
  /**
   * `name`'s request, with no part it leaves out, and its JSON answer. It is tried once more after
   * a dropped connection: create carries its requestKey, an upload is by digest, a publish retried
   * after a lost answer replays, and reads change nothing.
   */
  const call = async (name: OperationName, parts: Partial<RequestParts> = {}) => {
    const answer = await send(
      caller,
      definitionOf(name),
      { path: {}, query: {}, body: undefined, ...parts },
      { retry: true },
    );
    return { status: answer.status, body: answer.kind === "json" ? answer.body : undefined };
  };
  /** The host's publish limits, asked once a run however many files need them. */
  let asked: Promise<Limits["publish"]> | undefined;
  const readLimits = async (): Promise<Limits["publish"]> => {
    const read = publishLimits((await call("describe")).body);
    if (read.ok) return read.limits;
    throw new CliError(
      `${base.origin} advertises publish limits it could not enforce, so its answers cannot be trusted: ${read.issues}. Its operator must correct them.`,
      { code: "invalid-host-limits", try: `curl -sS ${base.origin}/api`, exit: 1 },
    );
  };
  /** A file over the host's fileBytes, in parts, each sent from where the host says it stopped. */
  const uploadParts = async (
    artifact: ArtifactId,
    digest: Digest,
    bytes: Uint8Array,
    partBytes: number,
  ): Promise<boolean> => {
    const size = bytes.byteLength;
    for (let offset = 0; ;) {
      const { status, body } = await call("uploadBlobPart", {
        path: { artifact, digest },
        query: { offset, size },
        bytes: bytes.subarray(offset, offset + partBytes),
      });
      const { received } = BlobProgress.parse(body);
      if (received === size) return status === 201;
      if (received === offset)
        throw new CliError(`The host stopped taking ${digest} at byte ${offset} of ${size}.`, {
          code: "upload-stalled",
          try: `${program} publish --help`,
          exit: 1,
        });
      offset = received;
    }
  };
  const self: Host = {
    limits: () => (asked ??= readLimits()),
    create: async (request) =>
      ArtifactRevision.parse((await call("createArtifact", { body: request })).body),
    read: async (artifact) =>
      ArtifactRevision.parse((await call("read", { path: { artifact } })).body),
    readRevision: async (artifact, revision) =>
      ArtifactRevision.parse((await call("readRevision", { path: { artifact, revision } })).body),
    upload: async (artifact, digest, bytes) => {
      // Only a file some host could refuse whole is worth asking the limits for, and once.
      if (bytes.byteLength > smallBytes) {
        const { fileBytes, largeFileBytes } = await self.limits();
        if (bytes.byteLength > fileBytes && bytes.byteLength <= largeFileBytes)
          return uploadParts(artifact, digest, bytes, fileBytes);
      }
      return (await call("uploadBlob", { path: { artifact, digest }, bytes })).status === 201;
    },
    publish: async (artifact, expected, request) =>
      PublishAnswer.parse(
        (await call("publish", { path: { artifact }, body: request, expected })).body,
      ),
    actor: async (artifact) =>
      Discovery.parse((await call("discover", { path: { artifact } })).body).actor,
  };
  return self;
}
