/** What an SDK call can fail with. */
export type ErrorCode =
  /** The session ended; the shell or host offers sign-in. */
  | "unauthenticated"
  /** No such thing, or no grant: indistinguishable by design. */
  | "not-found"
  /** The role does not allow this action. */
  | "forbidden"
  | "invalid-request"
  /** Retry later. */
  | "unavailable"
  /** The artifact did not declare `live`. */
  | "live-off"
  /** Not running behind a Bricole host. */
  | "disconnected"
  /** Another artifact's tool answered an error of its own. */
  | "tool-error"
  /** Another artifact's code failed the call. */
  | "app-error";

/** Every SDK failure: a code, and a sentence a person can act on. */
export class BricoleError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "BricoleError";
    this.code = code;
  }
}

const passed: readonly string[] = [
  "unauthenticated",
  "not-found",
  "forbidden",
  "invalid-request",
  "unavailable",
  "live-off",
];

/**
 * The host's refusal `{error, message}` as an SDK error. A code the SDK does not name reads as
 * `forbidden` when it is a scope refusal and `unavailable` otherwise, with the host's sentence.
 */
export function refusalOf(status: number, body: unknown): BricoleError {
  const error = typeof body === "object" && body !== null && "error" in body ? body.error : "";
  const message =
    typeof body === "object" && body !== null && "message" in body ? body.message : undefined;
  const sentence =
    typeof message === "string" && message !== ""
      ? message
      : `The host answered ${status} without saying why. Try again in a moment.`;
  if (typeof error === "string" && passed.includes(error))
    return new BricoleError(error as ErrorCode, sentence);
  if (error === "insufficient_scope") return new BricoleError("forbidden", sentence);
  if (status === 401) return new BricoleError("unauthenticated", sentence);
  return new BricoleError("unavailable", sentence);
}

/**
 * A failed answer from the host as an SDK error. A refusal with JSON says its own code; without
 * JSON, a 404 means nothing Bricole answered here, and anything else, such as a 503 page while the
 * host restarts, is transient.
 */
export function failureOf(status: number, body: unknown): BricoleError {
  if (body !== undefined) return refusalOf(status, body);
  if (status === 404)
    return new BricoleError(
      "disconnected",
      "This page isn't running behind a Bricole host, so it has no viewer or comments.",
    );
  return new BricoleError(
    "unavailable",
    `The host answered ${status} without saying why. Try again in a moment.`,
  );
}
