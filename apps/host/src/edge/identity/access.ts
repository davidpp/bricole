import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { VerifiedIdentity } from "./sign-in";

export type AccessConfig = { readonly teamDomain: string; readonly audience: string };

/** The verified Access identity. Issuer and subject link it to an actor; see accessSignIn for the email. */
export type AccessIdentity = {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string | undefined;
  readonly expiresAt: Date;
};

/**
 * The identity Access hands the host's sign-in completion. A verified assertion proves Access
 * admitted the person, not that they own its email claim, so the email counts as verified only
 * when the operator sets ACCESS_EMAIL_VERIFIED to "true", stating that every login method on the
 * Access application proves the address.
 */
export function accessSignIn(identity: AccessIdentity, env: Env): VerifiedIdentity {
  return {
    issuer: identity.issuer,
    subject: identity.subject,
    email: identity.email,
    // Deployed, an unset variable is absent even though the generated type says string.
    emailVerified: env.ACCESS_EMAIL_VERIFIED === "true",
    expiresAt: identity.expiresAt,
  };
}

/** The Access settings, or undefined when they are missing or not a Cloudflare Access team domain. */
export function accessConfig(env: Env): AccessConfig | undefined {
  // Deployed, an unset variable is absent even though the generated type says string.
  const teamDomain = env.ACCESS_TEAM_DOMAIN ?? "";
  const audience = env.ACCESS_AUD ?? "";
  return /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(teamDomain) && audience !== ""
    ? { teamDomain, audience }
    : undefined;
}

// Only configured team domains enter this cache: public keys, never a request's credentials.
const keySets = new Map<string, JWTVerifyGetKey>();

/** The team's signing keys, fetched from its certs endpoint and cached by jose. */
export function accessKeys(config: AccessConfig): JWTVerifyGetKey {
  let keys = keySets.get(config.teamDomain);
  if (keys === undefined) {
    keys = createRemoteJWKSet(new URL(`${config.teamDomain}/cdn-cgi/access/certs`));
    keySets.set(config.teamDomain, keys);
  }
  return keys;
}

/**
 * Why an assertion gave no identity. `rejected`: the assertion itself does not verify, which is the
 * caller's problem. `unavailable`: the team's signing keys could not be fetched or read, so the
 * assertion was never judged; `detail` names the failure for the operator's log and never holds
 * the assertion.
 */
export type AccessFailure =
  | { readonly reason: "rejected" }
  | { readonly reason: "unavailable"; readonly detail: string };

/** The verified identity, or why there is none. */
export type AccessVerification =
  | { readonly ok: true; readonly value: AccessIdentity }
  | { readonly ok: false; readonly error: AccessFailure };

const rejected = { ok: false, error: { reason: "rejected" } } as const;

// Thrown by the key lookup when the failure is the key service's, not the assertion's.
class KeysUnavailable extends Error {}

// A key the assertion names that is not in the set, or that the set cannot serve for its
// algorithm, is a property of the assertion. Every other key lookup failure (network, timeout,
// a non-200 answer, a malformed key set) means the keys are unavailable.
const assertionKeyErrors = [
  errors.JWKSNoMatchingKey,
  errors.JWKSMultipleMatchingKeys,
  errors.JOSENotSupported,
];

/**
 * Verifies a `Cf-Access-Jwt-Assertion` against the team's keys, issuer and the application's
 * audience. The rejection reason is not logged, since it would sit next to the assertion.
 */
export async function verifyAccessAssertion(
  assertion: string,
  config: AccessConfig,
  keys: JWTVerifyGetKey,
): Promise<AccessVerification> {
  if (assertion.length > 16_384) return rejected;
  const guardedKeys: JWTVerifyGetKey = async (header, token) => {
    try {
      return await keys(header, token);
    } catch (error) {
      if (assertionKeyErrors.some((type) => error instanceof type)) throw error;
      const detail =
        error instanceof Error ? `${error.name}: ${error.message}` : "an unknown failure";
      throw new KeysUnavailable(detail, { cause: error });
    }
  };
  try {
    const { payload } = await jwtVerify(assertion, guardedKeys, {
      algorithms: ["RS256"],
      issuer: config.teamDomain,
      audience: config.audience,
      requiredClaims: ["exp", "sub", "iss"],
    });
    if (typeof payload.sub !== "string" || payload.sub === "") return rejected;
    if (typeof payload.exp !== "number" || !Number.isSafeInteger(payload.exp)) return rejected;
    return {
      ok: true,
      value: {
        issuer: config.teamDomain,
        subject: payload.sub,
        email: typeof payload["email"] === "string" ? payload["email"] : undefined,
        expiresAt: new Date(payload.exp * 1000),
      },
    };
  } catch (error) {
    return error instanceof KeysUnavailable
      ? { ok: false, error: { reason: "unavailable", detail: error.message } }
      : rejected;
  }
}
