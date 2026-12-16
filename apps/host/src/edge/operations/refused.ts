import type { Denied } from "../../object/rpc";
import { refusal } from "./refusal";

/**
 * The gate's refusal for an operation that requires no binding, so its definition lists no
 * live-off. A gate without `requires` never answers it (domain/gate.ts), so one here is a bug.
 */
export function refusedUnlessLive(denied: Denied) {
  const answer = refusal(denied);
  const { error } = answer;
  if (error.error === "live-off") throw new Error("a gate without requires answered live-off");
  return answer.headers === undefined
    ? ({ ok: false, error } as const)
    : ({ ok: false, error, headers: answer.headers } as const);
}
