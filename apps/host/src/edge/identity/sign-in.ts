import { hour, maxLabelChars, second } from "@bricole/protocol/constants";
import type { Context } from "hono";
import { limitsOf } from "../../domain/limits";
import {
  googleClaims,
  googleReady,
  routedSlug,
  type GoogleProof,
  type Workspace,
} from "../../hosting/google";
import { isOriginal } from "../../hosting/promotion";
import type { HostEnv } from "../env";
import { acceptsHtml, errorResponse } from "../respond";
import { renderConsentErrorPage } from "../shell/consent";
import { organizationHost } from "./organization-policy";
import { startSession, type SessionStart } from "./session";
import { directory } from "./store";

/**
 * What a sign-in provider hands the host once it has verified a person. Issuer and
 * subject link the actor; the email is a label, and an address the host trusts only when
 * `emailVerified` says the provider proved it on this sign-in.
 */
export type VerifiedIdentity = {
  readonly issuer: string; // stable for the provider on this installation
  readonly subject: string; // the provider's immutable ID for the person
  readonly email: string | undefined;
  readonly emailVerified: boolean; // the provider vouches for the address on this sign-in
  readonly expiresAt: Date | undefined; // the provider's own session bound, if it has one
};

/**
 * The label a first sign-in gives its actor: the email, else the subject, cut to 200 UTF-16
 * units. A label must store as UTF-8 and read back unchanged, so a lone surrogate in the claim
 * becomes U+FFFD here and a cut between the halves of a pair drops the orphaned high half.
 */
export function signInLabel(identity: Pick<VerifiedIdentity, "email" | "subject">): string {
  const label = (identity.email ?? identity.subject).toWellFormed().slice(0, maxLabelChars);
  return label.isWellFormed() ? label : label.slice(0, -1);
}

/**
 * Whether `email` is in `creators`, the CREATORS secret: comma-separated emails, compared trimmed
 * and case-insensitively. Unset, empty or without an email, nobody is (interim).
 */
export function listedCreator(creators: string | undefined, email: string | undefined): boolean {
  const wanted = email?.trim().toLowerCase();
  if (!wanted) return false;
  return (creators ?? "").split(",").some((listed) => listed.trim().toLowerCase() === wanted);
}

/** What the directory is asked for a verified identity: the link, and the session it starts. */
export type SignInPlan = {
  readonly issuer: string;
  readonly subject: string;
  readonly label: string;
  readonly creator: boolean | "initial";
  readonly expiresAt: Date;
  readonly verifiedEmail: string | undefined;
};

/**
 * The rules every provider shares. Only a verified email can match CREATORS or be stored on the
 * session for an invitation claim, and the session ends no later than the provider's own bound
 * and never more than `sessionSeconds`, lifetimes.sessionSeconds, after `now`. The end is stamped
 * on the session, so a lifetime lowered later leaves it as it is.
 */
export function planSignIn(
  identity: VerifiedIdentity,
  creators: string | undefined,
  now: number,
  sessionSeconds: number,
): SignInPlan {
  const verifiedEmail = identity.emailVerified ? identity.email : undefined;
  return {
    issuer: identity.issuer,
    subject: identity.subject,
    label: signInLabel(identity),
    creator: listedCreator(creators, verifiedEmail),
    expiresAt: new Date(
      Math.min(identity.expiresAt?.getTime() ?? Infinity, now + sessionSeconds * second),
    ),
    verifiedEmail,
  };
}

/**
 * Standalone providers and managed Access hosts: link the verified identity to its actor,
 * start the session and return to `next`, which the route has already passed through `safeNext`.
 */
export async function completeSignIn(
  c: Context<HostEnv>,
  identity: VerifiedIdentity,
  next: string,
): Promise<Response> {
  const { MANAGED_DOMAIN, MANAGED_HOST_ID, MANAGED_OWNER_SUBJECT } = c.env;
  if (organizationHost(c.env))
    return errorResponse("forbidden", "Use your organization to sign in to this site.");
  if (c.env.MANAGED_GOOGLE_HOST === true)
    return errorResponse("forbidden", "Use Google to sign in to this site.");
  const managed =
    !isOriginal(c.env) &&
    (c.env.HOST_REGISTRY !== undefined ||
      MANAGED_DOMAIN !== undefined ||
      MANAGED_HOST_ID !== undefined ||
      MANAGED_OWNER_SUBJECT !== undefined);
  if (
    managed &&
    (!MANAGED_DOMAIN ||
      !MANAGED_HOST_ID ||
      !MANAGED_OWNER_SUBJECT ||
      c.env.SIGN_IN_PROVIDER !== "access" ||
      identity.issuer !== c.env.ACCESS_TEAM_DOMAIN ||
      identity.subject !== MANAGED_OWNER_SUBJECT)
  ) {
    const message = "Only the owner of this site can sign in.";
    if (!acceptsHtml(c.req.header("Accept"))) return errorResponse("forbidden", message);
    return c.html(
      renderConsentErrorPage({
        title: message,
        body: ["Sign in to Cloudflare Access with the account you used to create this site."],
      }),
      403,
    );
  }
  const plan = planSignIn(
    identity,
    managed ? undefined : c.env.CREATORS,
    Date.now(),
    limitsOf(c.env).lifetimes.sessionSeconds,
  );
  return linkAndSignIn(c, plan, managed, next);
}

/**
 * Only a freshly admitted workspace from the broker may start a managed Google session.
 * The host binding and its reserved subject must independently agree with the admission;
 * the first employee through the door must not claim the owner's role.
 */
export async function completeGoogleSignIn(
  c: Context<HostEnv>,
  proof: GoogleProof,
  workspace: Workspace,
  next: string,
): Promise<Response> {
  const env = c.env;
  const identity = googleClaims.safeParse(proof);
  if (
    organizationHost(env) ||
    env.MANAGED_GOOGLE_HOST !== true ||
    env.SIGN_IN_PROVIDER !== "oidc" ||
    !googleReady(env) ||
    !env.HOST_REGISTRY ||
    !env.MANAGED_OWNER_SUBJECT ||
    !env.MANAGED_HOST_ID ||
    workspace.id !== env.MANAGED_HOST_ID ||
    env.HOST_DOMAIN !== workspace.slug + "." + env.MANAGED_DOMAIN ||
    new URL(c.req.url).origin !== "https://" + env.HOST_DOMAIN ||
    !routedSlug(env, workspace.slug) ||
    !identity.success ||
    workspace.owner !== (identity.data.subject === env.MANAGED_OWNER_SUBJECT)
  )
    return errorResponse("forbidden", "This account can’t sign in to this site.");

  const plan = planSignIn(
    { ...identity.data, expiresAt: undefined },
    undefined,
    Date.now(),
    Math.min(limitsOf(env).lifetimes.sessionSeconds, (8 * hour) / second),
  );
  return linkAndSignIn(
    c,
    { ...plan, creator: workspace.creator === true ? "initial" : false },
    workspace.owner,
    next,
  );
}

async function linkAndSignIn(
  c: Context<HostEnv>,
  plan: SignInPlan,
  managedOwner: boolean,
  next: string,
): Promise<Response> {
  const actor = await directory(c.env).linkAccess(
    plan.issuer,
    plan.subject,
    plan.label,
    plan.creator,
    plan.verifiedEmail,
  );
  return signIn(
    c,
    () => startSession(c, actor.id, plan.expiresAt, plan.verifiedEmail, managedOwner),
    next,
    () => {
      throw new Error("a just-linked actor has no directory row");
    },
  );
}

const disabledMessage =
  "Access to this host is turned off for this account, so no session was started. Ask the host's operator.";

/**
 * Answers a sign-in once the directory has been asked to start its session: back to `next`, or,
 * for an actor the operator disabled, a 403 that says so instead of the signed-out
 * page, since signing in again cannot help. `missing` answers an actor the directory does not
 * have, which each route words differently.
 */
export async function signIn(
  c: Context<HostEnv>,
  start: () => Promise<SessionStart>,
  next: string,
  missing: () => Response,
): Promise<Response> {
  const started = await start();
  if (started.ok) return c.redirect(next, 303);
  if (started.error.error === "not-found") return missing();
  if (!acceptsHtml(c.req.header("Accept"))) return errorResponse("forbidden", disabledMessage);
  return c.html(
    renderConsentErrorPage({
      title: "Access to this site is turned off",
      body: [
        "Your account can’t sign in here any more, so you weren’t signed in.",
        "Ask the person who runs this site if you think this is a mistake.",
      ],
    }),
    403,
  );
}
