import { errorStatus, type ErrorCode, type Result } from "@bricole/protocol";

/**
 * Whether a request asked for a page rather than JSON: an explicit `text/html` media range with a
 * nonzero quality, at least that of any explicit `application/json`. Wildcards do not count, so
 * curl's and fetch's default `*\/*` gets JSON. Media types are matched without regard to case.
 */
export function acceptsHtml(accept: string | undefined): boolean {
  const quality = new Map<string, number>();
  for (const range of (accept ?? "").split(",")) {
    const [type = "", ...params] = range.split(";").map((part) => part.trim().toLowerCase());
    const q = params.find((param) => /^q\s*=/.test(param))?.replace(/^q\s*=\s*/, "");
    const value = q === undefined ? 1 : Number(q);
    // A malformed or out-of-range q is ignored rather than trusted.
    if (Number.isFinite(value) && value >= 0 && value <= 1) quality.set(type, value);
  }
  const html = quality.get("text/html") ?? 0;
  return html > 0 && html >= (quality.get("application/json") ?? 0);
}

/** Every 401, JSON or page, names the scheme that would succeed; MCP routes add their resource metadata. */
export const bearerChallenge = { "WWW-Authenticate": 'Bearer realm="bricole"' } as const;

/** `{"error", "message"}` and the recovery fields, with the status the error registry gives the code. */
export function errorResponse(
  code: ErrorCode,
  message: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { error: code, message, ...extra },
    {
      status: errorStatus(code),
      headers: code === "unauthenticated" ? { ...bearerChallenge, ...headers } : headers,
    },
  );
}

export function unauthenticated(): Response {
  return errorResponse(
    "unauthenticated",
    "Send Authorization: Bearer pat_… with an agent token the operator issued you, or sign in with a browser at /auth/sign-in.",
  );
}

export function malformedArtifactId(): Response {
  return invalidRequest("Artifact IDs are art_ followed by 26 lowercase letters and digits 2–7.");
}

export function invalidRequest(message: string): Response {
  return errorResponse("invalid-request", message);
}

type Issue = { readonly path: readonly PropertyKey[]; readonly message: string };

/** The shape of a protocol schema's safeParse, so the host needs no validator import of its own. */
type Schema<T> = {
  safeParse(
    input: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: readonly Issue[] } };
};

/** Request JSON parsed by a protocol schema, or the 400 that says what is wrong with it. */
export async function parseBody<T>(
  request: Request,
  schema: Schema<T>,
): Promise<Result<T, Response>> {
  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return { ok: false, error: invalidRequest("The request body must be JSON.") };
  }
  const parsed = schema.safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data };
  const issues = parsed.error.issues
    .map((issue) => `${issue.path.map(String).join(".") || "body"}: ${issue.message}`)
    .join("; ");
  return { ok: false, error: invalidRequest(`The request body is not valid. ${issues}.`) };
}
