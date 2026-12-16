import { z } from "zod";
import { Resolution } from "./comment";
import { Revision } from "./ids";
import { AppliedMigration, FileRef } from "./manifest";
import { Issue } from "./primitives";
import { ToolIssue } from "./tools";

export const ErrorCode = z.enum([
  "unauthenticated",
  "insufficient_scope",
  "not-found",
  "forbidden",
  "csrf",
  "invalid-request",
  "precondition-required",
  "stale-revision",
  "property-conflict",
  "missing-content",
  "migration-conflict",
  "migration-failed",
  "too-large",
  "tools-invalid",
  "live-off",
  "stale-resolution",
  "tool-error",
  "app-error",
  "unavailable",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

type ErrorDefinition = {
  readonly status: number;
  /** The fields an answer carries beside `error` and `message`, so a client can recover. */
  readonly fields: z.ZodObject;
  /** What those fields, or the headers, tell a client to do. */
  readonly recovery: string;
};

const none = z.object({});

/**
 * The one registry of error codes. Every answer is `{error, message}` plus the code's
 * recovery fields, the same body over HTTP and as an MCP tool result's structuredContent.
 * `not-found` also answers a caller with no grant, so an ungranted caller learns nothing.
 */
export const errorRegistry = {
  unauthenticated: {
    status: 401,
    fields: none,
    recovery: "WWW-Authenticate names the route's challenge.",
  },
  insufficient_scope: {
    status: 403,
    fields: none,
    recovery: "WWW-Authenticate names every scope the call needs.",
  },
  "not-found": {
    status: 404,
    fields: none,
    recovery: "None: no grant reads as no artifact.",
  },
  forbidden: {
    status: 403,
    fields: none,
    recovery: "The sentence names the caller's role.",
  },
  csrf: {
    status: 403,
    fields: none,
    recovery:
      "A browser sends this host's Origin and the page's CSRF token; agents send a bearer token instead.",
  },
  "invalid-request": {
    status: 400,
    fields: z.object({ issues: z.array(Issue).optional() }),
    recovery: "issues: [{path, message}] where a field failed.",
  },
  "precondition-required": {
    status: 428,
    fields: none,
    recovery: 'Send If-Match: "r<n>" over HTTP, or expectedRevision over MCP.',
  },
  "property-conflict": {
    status: 409,
    fields: none,
    recovery: "Keep existing options and key kind; only widen cardinality.",
  },
  "stale-revision": {
    status: 409,
    fields: z.object({ currentRevision: Revision, applied: z.array(AppliedMigration).optional() }),
    recovery:
      "currentRevision; and applied, when this attempt applied migrations before it lost. Read it, reapply the change and publish again.",
  },
  "missing-content": {
    status: 422,
    fields: z.object({ missing: z.array(z.string()) }),
    recovery: "missing: [digest…]: upload these, then send the same request again.",
  },
  "migration-conflict": {
    status: 409,
    fields: z.object({
      conflict: z.object({
        position: z.number().int().nonnegative(),
        expected: FileRef.nullable(),
        found: FileRef.nullable(),
      }),
      reason: z.enum(["differs", "behind", "in-progress", "history-diverged"]),
      applied: z.array(AppliedMigration),
    }),
    recovery:
      "conflict {position, expected, found} and reason: differs (restore expected there, put changes in a new file), behind (list every applied file), in-progress (retry after the other publish), history-diverged (an owner repairs the history). And applied.",
  },
  "migration-failed": {
    status: 422,
    fields: z.object({
      applied: z.array(AppliedMigration),
      failed: z.object({ name: z.string(), message: z.string() }),
    }),
    recovery:
      "applied, the files this attempt applied, and failed {name, message}. List the applied files unchanged next time.",
  },
  "too-large": {
    status: 413,
    fields: none,
    recovery: "The sentence names the limit.",
  },
  "tools-invalid": {
    status: 422,
    fields: z.object({ issues: z.array(ToolIssue), applied: z.array(AppliedMigration) }),
    recovery: "issues: [{tool?, rule, message}], and applied.",
  },
  "live-off": {
    status: 409,
    fields: none,
    recovery:
      "None: the artifact's head does not declare live. The request is valid; poll instead.",
  },
  "stale-resolution": {
    status: 409,
    fields: z.object({ resolution: Resolution }),
    recovery:
      "resolution, the thread's current state; the sentence says who changed it. Read again before deciding.",
  },
  "tool-error": {
    status: 422,
    fields: z.object({ detail: z.unknown().optional() }),
    recovery: "message is the app's text; detail carries its structuredContent.",
  },
  "app-error": {
    status: 502,
    fields: z.object({ revision: Revision }),
    recovery: "revision, the revision whose code failed.",
  },
  unavailable: {
    status: 503,
    fields: none,
    recovery: "Retry later; Retry-After where known.",
  },
} as const satisfies Record<ErrorCode, ErrorDefinition>;

/** The HTTP status a code answers with, on every route. */
export function errorStatus(code: ErrorCode): number {
  return errorRegistry[code].status;
}

/** Every refusal: a code and a sentence a person can act on, then the code's recovery fields. */
export const ApiError = z.looseObject({ error: ErrorCode, message: z.string().min(1) });
export type ApiError = z.infer<typeof ApiError>;

/** One code's answer body, typed with its recovery fields. */
export type ErrorBody<C extends ErrorCode = ErrorCode> = {
  [K in C]: { readonly error: K; readonly message: string } & Fields<
    z.infer<(typeof errorRegistry)[K]["fields"]>
  >;
}[C];

// A code without recovery fields infers `Record<string, never>`, which no body could satisfy.
type Fields<F> = string extends keyof F ? unknown : F;
