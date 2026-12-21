import { organizationHost } from "./organization-policy";
import type { SignedIn } from "./session";
import { directory } from "./store";

export type EmailService = {
  requestCode(email: string, ip: string): Promise<number>;
  confirmCode(
    email: string,
    otp: string,
    ip: string,
  ): Promise<{ status: number; subject?: string; email?: string }>;
  /** Starts an OIDC sign-in: the IdP's authorization URL and the state cookie to keep. */
  startOidc(ip: string): Promise<{ status: number; url?: string; state?: string }>;
  /** Finishes it from the IdP's callback query and that state cookie. */
  finishOidc(
    query: string,
    state: string,
    ip: string,
  ): Promise<
    | {
        status: 200;
        issuer: string;
        subject: string;
        email: string | undefined;
        emailVerified: boolean;
        hostedDomain?: string;
      }
    | { status: 400 | 503; error: string }
  >;
  /** Whether the Worker has a sender: EMAIL_FROM set and the EMAIL binding present. */
  mailEnabled(): Promise<boolean>;
  sendMessage(to: string, subject: string, text: string): Promise<void>;
};

/**
 * The optional private identity Worker: it runs email or OIDC sign-in on a host that chose one,
 * and sends mail on any host that gave it a sender.
 */
export function emailService(env: Env): EmailService | undefined {
  return (env as Env & { IDENTITY?: EmailService }).IDENTITY;
}

export async function sendHostEmail(
  env: Env,
  to: string,
  subject: string,
  text: string,
): Promise<void> {
  const service = emailService(env);
  if (!service) throw new Error("Email delivery is unavailable");
  await service.sendMessage(to, subject, text);
}

export async function verifiedSessionEmail(
  env: Env,
  signed: SignedIn,
): Promise<string | undefined> {
  // An organization names people by issuer and subject: an address there claims nothing.
  if (organizationHost(env)) return undefined;
  return directory(env).verifiedSessionEmail(signed.actor.id, signed.session);
}
