import { maxEmailChars } from "@bricole/protocol/constants";
import { Hono } from "hono";
import { generateCookie, getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { formatDuration } from "@bricole/protocol/limits";
import { limitsOf } from "../../domain/limits";
import type { HostEnv } from "../env";
import { parseArtifactId, type ArtifactId } from "@bricole/protocol";
import { artifactObject } from "../dispatch";
import { emailService } from "../identity/email";
import { organizationHost } from "../identity/organization-policy";
import { signInProvider } from "../identity/provider";
import { completeSignIn, listedCreator, type VerifiedIdentity } from "../identity/sign-in";
import { directory } from "../identity/store";
import { errorResponse } from "../respond";
import { emailSignInPage } from "../shell/email-sign-in";
import { safeNext } from "./session";

const betterAuthIssuer = "urn:bricole:better-auth";

/** The artifact whose invitation page a sign-in returns to, if `next` is one. */
function invitationOf(next: string): ArtifactId | undefined {
  const match = /^\/a\/([^/?#]+)\/invitation$/.exec(next);
  const id = match ? parseArtifactId(match[1]!) : undefined;
  return id?.ok ? id.value : undefined;
}

/**
 * Whether the host lets `email` ask for a code: it is on CREATORS, the directory admits it (the
 * host is open, the address or its @domain is admitted, it signed in by email before, or the host
 * has never had an admin), or the sign-in returns to an artifact's invitation page and that artifact
 * holds a pending invitation for it, which covers invitations sent before admission existed.
 */
async function admitted(env: Env, email: string, next: string): Promise<boolean> {
  if (listedCreator(env.CREATORS, email)) return true;
  if (await directory(env).admitsEmail(betterAuthIssuer, email)) return true;
  const invited = invitationOf(next);
  return invited !== undefined && artifactObject(env, invited).invitationPending(email);
}

const notInvited = "This address isn’t invited to this host. Ask its admin for an invitation.";

/**
 * The identity an emailed code proves: Better Auth's user ID under the host's fixed issuer for it,
 * and the address whose inbox received the code.
 */
export function betterAuthIdentity(subject: string, email: string): VerifiedIdentity {
  return {
    issuer: betterAuthIssuer,
    subject,
    email,
    emailVerified: true,
    expiresAt: undefined,
  };
}

/** How long an emailed code lasts, throttles.codeExpirySeconds, as the code step says it. */
const codeExpiry = (env: Env) => formatDuration(limitsOf(env).throttles.codeExpirySeconds);

export const emailRoutes = new Hono<HostEnv>();
emailRoutes.use("*", async (c, next) => {
  if (organizationHost(c.env) || signInProvider(c.env) !== "email")
    return errorResponse("not-found", "There is nothing here.");
  if (!emailService(c.env)) return errorResponse("unavailable", "Email sign-in is unavailable.");
  if (
    c.req.method === "POST" &&
    (c.req.header("Origin") !== new URL(c.req.url).origin ||
      c.req.header("Content-Type")?.split(";")[0] !== "application/x-www-form-urlencoded")
  )
    return errorResponse("forbidden", "Submit the form from this Bricole host.");
  c.header(
    "Content-Security-Policy",
    "frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
  );
  // Native form POSTs need their same-origin Origin header for the check above.
  c.header("Referrer-Policy", "strict-origin");
  return next();
});
emailRoutes.get("/", (c) => c.html(emailSignInPage(safeNext(c.req.query("next"), "/"))));
// Display state for the redirected code form only. Authentication always checks the emailed code.
const formCookie = "__Secure-bricole_email_form";
const formCookieOptions = {
  path: "/auth/email",
  secure: true,
  httpOnly: true,
  sameSite: "Strict",
} as const;
emailRoutes.get("/code", (c) => {
  const next = safeNext(c.req.query("next"), "/");
  const flow = c.req.query("flow");
  const saved = getCookie(c, formCookie);
  if (!flow || flow.length !== 36 || !saved?.startsWith(flow + " "))
    return c.html(emailSignInPage(next, { error: "Request a code to continue signing in." }));
  return c.html(
    emailSignInPage(next, {
      expiry: codeExpiry(c.env),
      step: "code",
      email: saved.slice(37),
      resent: c.req.query("resent") === "1",
    }),
  );
});
emailRoutes.use("*", bodyLimit({ maxSize: 4096 }));
emailRoutes.post("/:step?", async (c) => {
  const step = c.req.param("step");
  if (step !== undefined && step !== "confirm")
    return errorResponse("not-found", "There is nothing here.");
  const service = emailService(c.env);
  if (!service) return errorResponse("unavailable", "Email sign-in is unavailable.");
  const next = safeNext(c.req.query("next"), "/");
  const form = await c.req.parseBody();
  const email = typeof form["email"] === "string" ? form["email"].trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > maxEmailChars)
    return c.html(
      emailSignInPage(next, { email, error: "Enter a valid email address.", invalid: true }),
      400,
    );
  const resend = form["resend"] === "1";
  const currentStep = step === "confirm" || resend ? "code" : "address";
  const ip = c.req.header("CF-Connecting-IP") ?? "127.0.0.1";
  // A code of the wrong shape is refused before admission is asked, so this answer is the same for
  // an admitted address and a refused one.
  const otp = typeof form["otp"] === "string" ? form["otp"] : "";
  if (step === "confirm" && !/^[0-9]{6}$/.test(otp))
    return c.html(
      emailSignInPage(next, {
        expiry: codeExpiry(c.env),
        email,
        step: "code",
        invalid: true,
        error: "Enter the six digits from your email.",
      }),
      400,
    );
  try {
    // Checked before the identity Worker is asked for anything, so a refused address gets no mail,
    // and again on confirm, in case an admin removed the address while its code was out.
    if (!(await admitted(c.env, email, next)))
      return c.html(emailSignInPage(next, { email, error: notInvited, invalid: true }), 403);
    if (step === undefined) {
      const status = await service.requestCode(email, ip);
      if (status === 429)
        return c.html(
          emailSignInPage(next, {
            expiry: codeExpiry(c.env),
            email,
            step: currentStep,
            error: "Too many requests. Try again in a minute.",
          }),
          429,
        );
      if (status !== 200)
        return c.html(
          emailSignInPage(next, {
            expiry: codeExpiry(c.env),
            email,
            step: currentStep,
            error: "We couldn’t send a code. Try again shortly.",
          }),
          503,
        );
      const flow = crypto.randomUUID();
      setCookie(c, formCookie, flow + " " + email, {
        ...formCookieOptions,
        maxAge: limitsOf(c.env).throttles.codeExpirySeconds,
      });
      const query = new URLSearchParams({ flow, next });
      if (resend) query.set("resent", "1");
      return c.redirect(`/auth/email/code?${query}`, 303);
    }
    const proof = await service.confirmCode(email, otp, ip);
    if (proof.status === 429)
      return c.html(
        emailSignInPage(next, {
          expiry: codeExpiry(c.env),
          email,
          step: "code",
          error: "Too many attempts. Try again in a minute.",
        }),
        429,
      );
    if (proof.status !== 200 || !proof.subject || proof.email !== email)
      return c.html(
        emailSignInPage(next, {
          expiry: codeExpiry(c.env),
          email,
          step: "code",
          invalid: true,
          error: "That code didn’t work. Check the digits or resend the code.",
        }),
        400,
      );
    const done = await completeSignIn(c, betterAuthIdentity(proof.subject, email), next);
    // Signed in or refused for good: the code form is done. A directory call that throws keeps
    // it, so the person can try again from the same form.
    done.headers.append(
      "Set-Cookie",
      generateCookie(formCookie, "", { ...formCookieOptions, maxAge: 0 }),
    );
    return done;
  } catch {
    return c.html(
      emailSignInPage(next, {
        expiry: codeExpiry(c.env),
        email,
        step: currentStep,
        error: "Email sign-in is temporarily unavailable. Try again shortly.",
      }),
      503,
    );
  }
});
