import { maxLabelChars } from "@bricole/protocol/constants";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { clientKey } from "../../domain/share-link";
import { secretPattern } from "../../domain/secret";
import { organizationReady, type OrganizationTarget } from "../../hosting/organization";
import { registry, lookupHost } from "../../hosting/registry";
import type { HostEnv } from "../env";
import { bearerCredential, newAgentToken } from "../identity/agent-token";
import { credentialDigest, randomSecret } from "../identity/secret";
import { organizationCredentialMs } from "../identity/organization-policy";
import { setSessionCookie } from "../identity/session";
import { directory } from "../identity/store";
import { formFields, readBounded } from "../oauth/bounded-body";
import { safeNext } from "./session";

const claims = z.strictObject({
  issuer: z.string(),
  audience: z.string(),
  externalId: z.string(),
  subject: z.string().regex(/^[!-~]{1,255}$/),
  label: z
    .string()
    .trim()
    .min(1)
    .max(maxLabelChars)
    .refine((value) => value.isWellFormed() && !value.includes("\0")),
  role: z.enum(["member", "creator"]),
  expiresAt: z.int().positive(),
});
const startResponse = z.strictObject({ url: z.string().max(8192) });
const flowCookie = "__Host-bricole_organization";
const flowOptions = { path: "/", secure: true, httpOnly: true, sameSite: "None" } as const;
const callbackPath = "/auth/organization/callback";
const denied = (c: Context<HostEnv>) => c.body(null, 403);
const unavailable = (c: Context<HostEnv>) => c.body(null, 503);

type Exchange =
  | { kind: "agent"; code: string }
  | { kind: "session"; code: string; state: string; next: string };

async function readExchange(c: Context<HostEnv>, issuer: string): Promise<Exchange | undefined> {
  if (new URL(c.req.url).search) return;
  if (c.req.path !== callbackPath) {
    if (c.req.header("Origin") !== undefined || !(await readBounded(c.req.raw, 0)).ok) return;
    const code = bearerCredential(c.req.header("Authorization") ?? "");
    return code ? { kind: "agent", code } : undefined;
  }
  if (
    c.req.header("Origin") !== new URL(issuer).origin ||
    c.req.header("Authorization") !== undefined
  )
    return;
  const flow = new URLSearchParams(getCookie(c, flowCookie) ?? "");
  deleteCookie(c, flowCookie, flowOptions);
  const body = await readBounded(c.req.raw, 8192);
  if (!body.ok) return;
  const form = await formFields(c.req.raw, body.value);
  if (!form || Array.from(form.keys()).length !== 2) return;
  const state = form.get("state");
  const code = form.get("code");
  if (
    typeof state !== "string" ||
    !secretPattern.test(state) ||
    state !== flow.get("state") ||
    typeof code !== "string"
  )
    return;
  return { kind: "session", code, state, next: safeNext(flow.get("next") ?? undefined, "/") };
}

async function authenticate(c: Context<HostEnv>) {
  const env = c.env;
  const {
    MANAGED_HOST_ID: id,
    MANAGED_ORGANIZATION_ID: externalId,
    MANAGED_ORGANIZATION_ISSUER: issuer,
    ORGANIZATION_IDENTITY: adapter,
  } = env;
  const audience = "https://" + env.HOST_DOMAIN;
  const url = new URL(c.req.url);
  const authority = registry(env);
  if (
    !authority ||
    !id ||
    !issuer ||
    !externalId ||
    !adapter ||
    !organizationReady(env) ||
    url.origin !== audience ||
    url.username ||
    url.password ||
    (c.req.header("Host") ?? url.host).toLowerCase() !== env.HOST_DOMAIN
  )
    return denied(c);
  const ip = c.req.header("CF-Connecting-IP") ?? "";
  const target: OrganizationTarget = { issuer, audience, externalId, ip };
  const start = c.req.method === "GET";
  if (start && c.req.header("Authorization") !== undefined) return denied(c);
  const exchange = start ? undefined : await readExchange(c, issuer);
  if (!start && (!exchange || !/^[!-~]{1,4096}$/.test(exchange.code))) return denied(c);
  const client = await credentialDigest((exchange?.kind ?? "start") + ":" + clientKey(ip));
  if (!(await authority.allowStart(client, id, true)))
    return c.body(null, 429, { "Retry-After": "60" });
  if (!exchange) {
    const state = randomSecret();
    const response = startResponse.safeParse(
      await adapter.start({ ...target, state, callback: audience + callbackPath }),
    );
    if (!response.success) return unavailable(c);
    const redirect = URL.parse(response.data.url);
    if (
      !redirect ||
      redirect.origin !== new URL(issuer).origin ||
      redirect.protocol !== "https:" ||
      redirect.username ||
      redirect.password
    )
      return unavailable(c);
    const next = safeNext(c.req.query("next"), "/");
    const flow = new URLSearchParams({ state, next });
    if (encodeURIComponent(flow.toString()).length > 3600) flow.set("next", "/");
    setCookie(c, flowCookie, flow.toString(), { ...flowOptions, maxAge: 300 });
    return c.redirect(redirect.href, 302);
  }
  const { kind, code } = exchange;
  const deadline = Date.now() + organizationCredentialMs;
  const proof = claims.safeParse(
    await adapter.exchange({
      ...target,
      kind,
      code,
      ...(exchange.kind === "session" && { state: exchange.state }),
    }),
  );
  if (
    !proof.success ||
    proof.data.issuer !== issuer ||
    proof.data.audience !== audience ||
    proof.data.externalId !== externalId ||
    proof.data.expiresAt <= Date.now()
  )
    return denied(c);
  // A suspension while the provider was answering must not authorize another credential.
  const current = await lookupHost(env, { id });
  if (
    !current ||
    !("slug" in current) ||
    current.id !== id ||
    current.status !== "active" ||
    current.organizationId !== externalId ||
    current.slug + "." + env.MANAGED_DOMAIN !== env.HOST_DOMAIN
  )
    return denied(c);
  const { subject, label, role } = proof.data;
  const expiresAt = new Date(Math.min(deadline, proof.data.expiresAt));
  const secret = kind === "agent" ? newAgentToken() : randomSecret();
  const digest = await credentialDigest(secret);
  if (
    !(await directory(env).startOrganizationCredential({
      issuer,
      subject,
      label,
      role,
      expiresAt,
      digest,
      kind,
    }))
  )
    return denied(c);
  if (exchange.kind === "agent") return c.json({ token: secret, expiresAt: expiresAt.getTime() });
  setSessionCookie(c, secret, expiresAt);
  return c.redirect(exchange.next, 303);
}

export const organizationRoutes = new Hono<HostEnv>();
organizationRoutes.on(
  ["GET", "POST"],
  ["/auth/oidc", callbackPath, "/auth/organization/exchange"],
  async (c, next) => {
    if (!c.env.MANAGED_ORGANIZATION_ID) return next();
    if ((c.req.path === "/auth/oidc") !== (c.req.method === "GET")) return denied(c);
    c.header("Referrer-Policy", "no-referrer");
    try {
      return await authenticate(c);
    } catch {
      return unavailable(c);
    }
  },
);
