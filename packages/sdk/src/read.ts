import { BricoleError, failureOf } from "./errors";

/**
 * How long a read of the host waits for its whole answer, body included. A host that accepts the
 * connection and never answers, as a paused or wedged runtime does, would otherwise hold the live
 * stream's reconnect forever. 8 s is the fourth step of the reconnect backoff (1, 2, 4, 8 s): far
 * above a context read's normal time, and no longer than the backoff already waits by then.
 */
export const readDeadline = 8_000;

/**
 * A JSON GET to this page's own origin, with the artifact cookie the host set at entry. Running out
 * of time is `unavailable`, transient like a 5xx, never a refusal: a stalled 404 is not "no host".
 */
export async function read(path: string, deadline: number = readDeadline): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deadline);
  const late = () =>
    new BricoleError(
      "unavailable",
      `The host didn't answer within ${deadline / 1000} s. Check the connection, then try again.`,
    );
  try {
    let response: Response;
    try {
      response = await fetch(path, {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
        signal: controller.signal,
      });
    } catch {
      if (controller.signal.aborted) throw late();
      throw new BricoleError(
        "unavailable",
        "The host didn't answer. Check the connection, then try again.",
      );
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (controller.signal.aborted) throw late();
    if (response.ok && body !== undefined) return body;
    throw response.ok
      ? new BricoleError(
          "unavailable",
          "The host's answer couldn't be read. Try again in a moment.",
        )
      : failureOf(response.status, body);
  } finally {
    clearTimeout(timer);
  }
}
