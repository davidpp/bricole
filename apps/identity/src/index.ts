import { formatDuration, resolveLimits, type Limits } from "@bricole/protocol/limits";
import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins/email-otp";
import { genericOAuth } from "better-auth/plugins/generic-oauth";
import { WorkerEntrypoint } from "cloudflare:workers";

type Bindings = {
  DB: D1Database;
  // A host on another provider may give this Worker no sender; mailEnabled says so.
  EMAIL?: SendEmail;
  AUTH_SECRET: string;
  EMAIL_FROM?: string;
  // OIDC sign-in, on only when all four are set: the host's own origin, which the
  // IdP redirects back to, and the client registered at the IdP.
  HOST_ORIGIN?: string;
  OIDC_ISSUER?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  // The installation's code throttles, as compact JSON grouped like the host's LIMITS; the operator
  // writes only throttles.code*, and only for an email host. Absent, each is its default.
  LIMITS?: string;
};

const origin = "https://identity.internal";

/** DB and AUTH_SECRET are needed whatever this Worker signs people in with. */
function secret(env: Bindings): string {
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 32)
    throw new Error("The identity Worker has no AUTH_SECRET of at least 32 characters");
  return env.AUTH_SECRET;
}

/**
 * The effective limits for LIMITS, resolved by the host's own rules. An invalid value refuses to
 * run, as the host does, and never falls back to the defaults.
 */
function limitsOf(env: Bindings): Limits {
  let overrides: unknown = env.LIMITS;
  if (typeof overrides === "string")
    try {
      overrides = JSON.parse(overrides);
    } catch {
      throw new Error("The identity Worker's LIMITS is not JSON");
    }
  const resolved = resolveLimits(overrides);
  if (resolved.ok) return resolved.limits;
  const issues = resolved.issues.map(({ path, message }) =>
    [["LIMITS", ...path].join("."), message].join(" "),
  );
  throw new Error(`The identity Worker's limits are misconfigured: ${issues.join("; ")}`);
}

/** Email codes, only when EMAIL_FROM names a sender, under the installation's code throttles. */
function emailProvider(env: Bindings) {
  if (!env.EMAIL_FROM) throw new Error("Email sign-in is not configured");
  const { codeExpirySeconds, codeAttempts, codeRequests, codeWindowSeconds } =
    limitsOf(env).throttles;
  return betterAuth({
    database: env.DB,
    baseURL: origin,
    secret: secret(env),
    logger: { disabled: true },
    advanced: { ipAddress: { ipAddressHeaders: ["x-bricole-client-ip"] } },
    rateLimit: { enabled: true, storage: "database" },
    plugins: [
      emailOTP({
        storeOTP: "encrypted",
        resendStrategy: "reuse",
        expiresIn: codeExpirySeconds,
        allowedAttempts: codeAttempts,
        // Better Auth counts these by client address and step (asking, confirming), not by email.
        rateLimit: { window: codeWindowSeconds, max: codeRequests },
        async sendVerificationOTP({ email, otp }) {
          await send(env, {
            to: email,
            subject: "Your Bricole sign-in code",
            text: `Enter ${otp} in Bricole to sign in. Your code expires in ${formatDuration(codeExpirySeconds)}.`,
          });
        },
      }),
    ],
  });
}

type OidcConfig = {
  readonly hostOrigin: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
};

function oidcConfig(env: Bindings): OidcConfig | undefined {
  const { HOST_ORIGIN, OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET } = env;
  if (!HOST_ORIGIN || !OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET) return undefined;
  return {
    hostOrigin: new URL(HOST_ORIGIN).origin,
    issuer: OIDC_ISSUER,
    clientId: OIDC_CLIENT_ID,
    clientSecret: OIDC_CLIENT_SECRET,
  };
}

/** The provider ID in Better Auth's routes, so the IdP redirects to /auth/oidc/callback/oidc. */
const providerId = "oidc";
const basePath = "/auth/oidc";
/** Better Auth redirects here, with `error` on a failure; nothing serves it, the Worker reads it. */
const donePath = `${basePath}/done`;

/** The claims of a JWT the plugin has already verified; only read, never trusted unverified. */
function claimsOf(jwt: string): Record<string, unknown> {
  const payload = jwt.split(".")[1] ?? "";
  const bytes = Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/")), (char) =>
    char.charCodeAt(0),
  );
  return JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
}

const noTokens = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
};

/** What one OIDC callback proved, captured while Better Auth handles it. */
type Captured = {
  subject?: string;
  email?: string | undefined;
  emailVerified?: boolean;
  hostedDomain?: string;
  sessionToken?: string;
};

/**
 * Better Auth on the host's origin under /auth/oidc, with the IdP as its one generic OAuth
 * provider. It is built per call, so `captured` belongs to that call alone.
 */
function oidcProvider(env: Bindings, config: OidcConfig, captured: Captured) {
  return betterAuth({
    database: env.DB,
    baseURL: config.hostOrigin,
    basePath,
    secret: secret(env),
    logger: { disabled: true },
    advanced: { ipAddress: { ipAddressHeaders: ["x-bricole-client-ip"] } },
    rateLimit: { enabled: true, storage: "database" },
    // The library's session and the IdP's tokens never outlive this call: the session's token is
    // noted before its row is written, so finishOidc can delete it however the call ends, and
    // the account row is written without the provider's tokens.
    account: { updateAccountOnSignIn: false },
    databaseHooks: {
      session: {
        create: {
          async before(session) {
            captured.sessionToken = session.token;
          },
        },
      },
      account: {
        create: { before: async (account) => ({ data: { ...account, ...noTokens } }) },
        update: { before: async (account) => ({ data: { ...account, ...noTokens } }) },
      },
    },
    plugins: [
      genericOAuth({
        config: [
          {
            providerId,
            discoveryUrl: `${config.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
            clientId: config.clientId,
            clientSecret: config.clientSecret,
            scopes: ["openid", "email"],
            requireIdTokenVerification: true,
            responseMode: "query",
            // Runs once the plugin has verified the ID token (signature against the IdP's keys,
            // issuer, audience, expiry and the flow's nonce), before Better Auth links its own
            // rows. Without an ID token the plugin would fall back to unverified userinfo, so that
            // is refused here.
            accountSubject({ tokens }) {
              if (!tokens.idToken) throw new Error("The IdP answered without an ID token");
              const claims = claimsOf(tokens.idToken);
              if (claims["iss"] !== config.issuer || typeof claims["sub"] !== "string")
                throw new Error("The ID token names another issuer or no subject");
              // The email and whether it is verified come only from this verified ID token, and
              // only the boolean true verifies it. An address that only userinfo gives is not
              // passed on at all: it would label the actor with an address nobody vouched for.
              // Better Auth's stored user.emailVerified is never read; it keeps a returning user's
              // first value.
              captured.subject = claims["sub"];
              const email = claims["email"];
              captured.email = typeof email === "string" && email !== "" ? email : undefined;
              captured.emailVerified =
                captured.email !== undefined && claims["email_verified"] === true;
              const domain = claims["hd"];
              if (typeof domain === "string" && domain !== "") captured.hostedDomain = domain;
              return claims["sub"];
            },
          },
        ],
      }),
    ],
  });
}

/** The sender, when this Worker has one: a non-empty EMAIL_FROM and the EMAIL binding. */
function sender(env: Bindings): { readonly email: SendEmail; readonly from: string } | undefined {
  return typeof env.EMAIL_FROM === "string" && env.EMAIL_FROM !== "" && env.EMAIL !== undefined
    ? { email: env.EMAIL, from: env.EMAIL_FROM }
    : undefined;
}

function send(env: Bindings, message: { to: string; subject: string; text: string }) {
  const mail = sender(env);
  if (!mail) throw new Error("This identity Worker has no sender (EMAIL_FROM and EMAIL)");
  return mail.email.send({ from: mail.from, ...message });
}

/** One state cookie, nothing else: the host relays it from a browser-held cookie. */
const statePair = /^(__Secure-)?better-auth\.state=[^;\s]+$/;

/** The `name=value` of Better Auth's state cookie in a Set-Cookie list, whatever its prefix. */
function stateCookie(setCookies: readonly string[]): string | undefined {
  return setCookies.map((value) => value.split(";")[0] ?? "").find((pair) => statePair.test(pair));
}

/** Authentication is available through the host's service binding. */
export default class Identity extends WorkerEntrypoint<Bindings> {
  // Cloudflare requires a registered event handler even for an RPC-only deployment.
  override fetch(): Response {
    return new Response(null, { status: 404 });
  }

  #call(path: string, body: Record<string, string>, ip: string) {
    return emailProvider(this.env).handler(
      new Request(`${origin}/api/auth/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin, "x-bricole-client-ip": ip },
        body: JSON.stringify(body),
      }),
    );
  }

  async requestCode(email: string, ip: string): Promise<number> {
    const response = await this.#call(
      "email-otp/send-verification-otp",
      { email, type: "sign-in" },
      ip,
    );
    return response.status;
  }

  async confirmCode(email: string, otp: string, ip: string) {
    const response = await this.#call("sign-in/email-otp", { email, otp }, ip);
    if (!response.ok) return { status: response.status } as const;
    const result = await response.json<{
      user: { id: string; email: string; emailVerified: boolean };
      token: string;
    }>();
    // End the library's internal session before releasing the verified identity. No provider
    // credential reaches the browser or the Bricole host's session store.
    await this.env.DB.prepare("DELETE FROM session WHERE token = ? AND userId = ?")
      .bind(result.token, result.user.id)
      .run();
    if (result.user.emailVerified !== true || result.user.email !== email)
      return { status: 403 } as const;
    return { status: 200, subject: result.user.id, email: result.user.email } as const;
  }

  /**
   * Starts an OIDC sign-in with Better Auth's own start call, in process: the IdP's authorization
   * URL, and the state cookie (`name=value`) the host keeps for the callback. 503 when OIDC is not
   * configured or the IdP's discovery failed.
   */
  async startOidc(
    ip: string,
  ): Promise<{ status: 200; url: string; state: string } | { status: number }> {
    const config = oidcConfig(this.env);
    if (!config) return { status: 503 };
    const response = await oidcProvider(this.env, config, {}).handler(
      new Request(`${config.hostOrigin}${basePath}/sign-in/social`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: config.hostOrigin,
          "x-bricole-client-ip": ip,
        },
        body: JSON.stringify({
          provider: providerId,
          callbackURL: `${config.hostOrigin}${donePath}`,
          errorCallbackURL: `${config.hostOrigin}${donePath}`,
          disableRedirect: true,
        }),
      }),
    );
    if (!response.ok) return { status: response.status === 429 ? 429 : 503 };
    const { url } = await response.json<{ url?: string }>();
    const state = stateCookie(response.headers.getSetCookie());
    if (!url || !state) return { status: 503 };
    return { status: 200, url, state };
  }

  /**
   * Finishes an OIDC sign-in from the IdP's callback query and the state cookie `startOidc` gave,
   * as the host relays them. Better Auth checks the state, exchanges the code and verifies the ID
   * token; its own session ends here, and the IdP's tokens are not kept. A failure answers
   * Better Auth's error code.
   */
  async finishOidc(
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
  > {
    const config = oidcConfig(this.env);
    if (!config) return { status: 503, error: "oidc_unconfigured" };
    if (!statePair.test(state)) return { status: 400, error: "state_not_found" };
    const captured: Captured = {};
    let response: Response;
    try {
      response = await oidcProvider(this.env, config, captured).handler(
        new Request(`${config.hostOrigin}${basePath}/callback/${providerId}${query}`, {
          headers: { cookie: state, "x-bricole-client-ip": ip },
        }),
      );
    } finally {
      // Ends the library's session whether the callback completed, was refused or threw.
      if (captured.sessionToken !== undefined)
        await this.env.DB.prepare("DELETE FROM session WHERE token = ?")
          .bind(captured.sessionToken)
          .run();
    }
    const location = response.headers.get("location");
    const landed = location ? new URL(location, config.hostOrigin) : undefined;
    const error = landed?.searchParams.get("error");
    if (
      landed?.pathname !== donePath ||
      error ||
      captured.sessionToken === undefined ||
      captured.subject === undefined
    )
      return { status: 400, error: error || `callback_${response.status}` };
    return {
      status: 200,
      issuer: config.issuer,
      subject: captured.subject,
      email: captured.email,
      emailVerified: captured.emailVerified === true,
      ...(captured.hostedDomain && { hostedDomain: captured.hostedDomain }),
    };
  }

  /** Whether this Worker can send mail. Missing configuration answers false and never throws. */
  mailEnabled(): boolean {
    return sender(this.env) !== undefined;
  }

  /** Refuses, with an error, when mailEnabled() is false. */
  async sendMessage(to: string, subject: string, text: string) {
    await send(this.env, { to, subject, text });
  }
}
