import { credentialDigest } from "./secret";

/**
 * The operator token, or undefined when it is unset or too short to be one, which turns /admin/
 * off. Deployed, an unset secret is absent even though the generated type says string. It lives
 * with identity, not in edge/env.ts, because routes import that for types only.
 */
export function operatorToken(env: Env): string | undefined {
  const token = env.OPERATOR_TOKEN ?? "";
  return token.length >= 32 ? token : undefined;
}

/** The same platform credential protects provisioning and break-glass recovery. */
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
