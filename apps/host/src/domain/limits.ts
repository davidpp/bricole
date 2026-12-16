import { resolveLimits, type Limits } from "@bricole/protocol/limits";

// The installation's policy limits: its overrides in the LIMITS var, resolved over the defaults.
// Both Durable Objects and the edge read the same var, so they judge by the same numbers.

declare global {
  interface Env {
    /**
     * The installation's overrides as compact JSON grouped like `policy`, such as
     * {"publish":{"fileBytes":1048576}}. Absent, every limit is its default; set, even
     * empty, it must be valid.
     */
    readonly LIMITS?: string;
  }
}

export type HostLimits =
  | { readonly ok: true; readonly limits: Limits }
  | { readonly ok: false; readonly message: string };

// The var does not change within an isolate, so it is resolved once; keyed by the raw value so
// that a test with another value never reads a stale answer.
let resolved: { readonly raw: unknown; readonly answer: HostLimits } | undefined;

/**
 * The effective limits for the LIMITS var, or the sentence naming each key it gets wrong. An
 * invalid value never falls back to the defaults and is never clamped: the host refuses to run on
 * it. An object is taken as already parsed, as Wrangler hands a JSON var to the Worker.
 */
export function hostLimits(raw: unknown): HostLimits {
  if (resolved !== undefined && resolved.raw === raw) return resolved.answer;
  const answer = resolve(raw);
  resolved = { raw, answer };
  return answer;
}

function resolve(raw: unknown): HostLimits {
  let overrides: unknown = raw;
  if (typeof raw === "string")
    try {
      overrides = JSON.parse(raw);
    } catch {
      return { ok: false, message: misconfigured("LIMITS is not JSON") };
    }
  const result = resolveLimits(overrides);
  if (result.ok) return result;
  const issues = result.issues.map(
    ({ path, message }) => `${["LIMITS", ...path].join(".")} ${message}`,
  );
  return { ok: false, message: misconfigured(issues.join("; ")) };
}

const misconfigured = (why: string) =>
  `This host's limits are misconfigured, so it answers nothing until its operator corrects them: ${why}.`;

/** The effective limits, for code behind the edge, which already refused every request on an invalid value. */
export function limitsOf(env: { readonly LIMITS?: string }): Limits {
  const answer = hostLimits(env.LIMITS);
  if (!answer.ok) throw new Error(answer.message);
  return answer.limits;
}
