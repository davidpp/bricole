/**
 * The operator token, or undefined when it is unset or too short to be one, which turns /admin/
 * off. Deployed, an unset secret is absent even though the generated type says string. It lives
 * with identity, not in edge/env.ts, because routes import that for types only.
 */
export function operatorToken(env: Env): string | undefined {
  const token = env.OPERATOR_TOKEN ?? "";
  return token.length >= 32 ? token : undefined;
}
