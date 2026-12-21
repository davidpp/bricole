import { emailService } from "./email";
import { organizationHost } from "./organization-policy";

const providers = ["email", "access", "oidc"] as const;

/** A sign-in provider this host can offer; each owns the routes under /auth/<provider>. */
export type SignInProvider = (typeof providers)[number];

/**
 * The one provider the deployment names in SIGN_IN_PROVIDER. Unset or unknown is
 * undefined: nothing defaults, so a host nobody configured offers no sign-in.
 */
export function signInProvider(env: Pick<Env, "SIGN_IN_PROVIDER">): SignInProvider | undefined {
  // Deployed, an unset variable is absent even though the generated type says string.
  const named: string | undefined = env.SIGN_IN_PROVIDER;
  return providers.find((provider) => provider === named);
}

/**
 * Whether this host can send mail, which invitations need whatever the sign-in provider is. The
 * identity Worker answers for its own sender; no binding, or a call that fails, means no. An
 * organization's workspace invites no one by email, since an address never admits anyone there.
 */
export async function canSendEmail(env: Env): Promise<boolean> {
  if (organizationHost(env)) return false;
  const service = emailService(env);
  if (!service) return false;
  try {
    return (await service.mailEnabled()) === true;
  } catch (error) {
    console.error("the identity Worker did not say whether it can send mail", error);
    return false;
  }
}
