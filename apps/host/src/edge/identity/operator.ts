import { credentialDigest } from "./secret";

declare global {
  interface Env {
    readonly PROVISIONING_TOKEN?: string;
  }
}

type OperatorSecrets = {
  readonly OPERATOR_TOKEN?: string | undefined;
  readonly PROVISIONING_TOKEN?: string | undefined;
};

const usable = (token: unknown) =>
  typeof token === "string" && token.length >= 32 && !/\s/.test(token) ? token : undefined;

/**
 * The operator token, or undefined when it is unset or too short to be one, which turns /admin/
 * off. Deployed, an unset secret is absent even though the generated type says string. It lives
 * with identity, not in edge/env.ts, because routes import that for types only.
 *
 * A provisioning token of the same value would hand its holder recovery on every host, so the
 * shared value is no operator token either.
 */
export function operatorToken(env: OperatorSecrets): string | undefined {
  return env.OPERATOR_TOKEN === env.PROVISIONING_TOKEN ? undefined : usable(env.OPERATOR_TOKEN);
}

/** The optional narrower credential. It never works on an installation without an operator token. */
export function provisioningToken(env: OperatorSecrets): string | undefined {
  return operatorToken(env) === undefined ? undefined : usable(env.PROVISIONING_TOKEN);
}

/** Whether the bearer is `expected`, for the operator token and the provisioning token alike. */
export async function authenticOperator(
  authorization: string | null,
  expected: string,
): Promise<boolean> {
  const sent = /^Bearer (\S+)$/.exec(authorization ?? "")?.[1] ?? "";
  // Comparing digests keeps the comparison constant-time and the lengths equal.
  const [a, b] = await Promise.all([credentialDigest(sent), credentialDigest(expected)]);
  const encoder = new TextEncoder();
  return crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b));
}
