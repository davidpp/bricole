import { operatorToken } from "../edge/identity/operator";
import { readBounded } from "../edge/oauth/bounded-body";
import { errorResponse, invalidRequest } from "../edge/respond";
import { monthlyQuota } from "../domain/quota";
import { directory } from "./scope";
import { auditQuery, type AuditOutcome } from "./audit";
import { audited } from "./audited";
import { inventoryQuery } from "./inventory";
import { pageQuery } from "./page";
import { claim, invitation, type CompanyResult } from "./company";
import { notFound, provisionerOnly, readJson, unverified } from "./control-request";
import { controlGrant, controlPrincipal } from "./principal";
import { originalId } from "./promotion";
import { registry } from "./registry";
import type { HostRegistry } from "./registry-object";
import { defaultRoleChange } from "./registry-store";
import { reservation } from "./reservations";

/** Only the exact control origin reaches this handler. No response may be reused. */
export async function control(request: Request, env: Env): Promise<Response> {
  const response = await dispatch(request, env).catch(() =>
    errorResponse("unavailable", "The host registry is unavailable."),
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

async function dispatch(request: Request, env: Env): Promise<Response> {
  if (operatorToken(env) === undefined) return notFound();
  const principal = await controlPrincipal(request.headers.get("Authorization"), env);
  if (principal === undefined)
    return errorResponse(
      "unauthenticated",
      "Operator routes need Authorization: Bearer <OPERATOR_TOKEN>.",
    );
  const url = new URL(request.url);
  const grant = controlGrant(principal, request.method, url.pathname);
  if (!grant) return provisionerOnly();
  const hosts = registry(env);
  if (!hosts) return errorResponse("unavailable", "The host registry is not configured.");
  return grant === "administer"
    ? administer(request, env, hosts, url)
    : reservation(request, env, hosts, principal, grant);
}

type Registry = DurableObjectStub<HostRegistry>;

async function administer(
  request: Request,
  env: Env,
  hosts: Registry,
  url: URL,
): Promise<Response> {
  const path = url.pathname;
  if (request.method === "GET" && path === "/operator/hosts") {
    const query = pageQuery(url, inventoryQuery);
    return query ? Response.json(await hosts.inventory(query)) : invalidPage();
  }
  if (request.method === "GET" && path === "/operator/audit") {
    const query = pageQuery(url, auditQuery);
    return query ? Response.json(await hosts.audit(query)) : invalidPage();
  }
  if (request.method === "POST") {
    if (path === "/operator/domains/challenge") return domain(request, hosts, "challenge");
    if (path === "/operator/domains/verify") return domain(request, hosts, "verify");
  }

  const [, id, action] =
    /^\/operator\/hosts\/([a-f0-9]{24})(?:\/(suspend|resume|invitations|quota|default-role))?$/.exec(
      path,
    ) ?? [];
  const reservedOnly = action === "invitations" || action === "default-role";
  if (!id || (id === originalId && (!env.MANAGED_APPS_DOMAIN || reservedOnly))) return notFound();
  if (action === undefined && request.method === "GET") {
    const found = await hosts.lookup({ id });
    return found ? Response.json(found) : notFound();
  }
  if (action === "quota") return quota(request, env, hosts, id);
  if (action === "invitations") return invitations(request, hosts, id);
  if (action === "default-role") return changeDefaultRole(request, hosts, id);
  if (request.method === "POST" && (action === "suspend" || action === "resume"))
    return changeStatus(request, hosts, id, action);
  return notFound();
}

async function changeStatus(
  request: Request,
  hosts: Registry,
  id: string,
  action: "suspend" | "resume",
): Promise<Response> {
  if (!(await readBounded(request, 0)).ok) return invalidRequest("Send no request body.");
  const suspend = action === "suspend";
  const updated = await audited(
    hosts,
    { role: "operator", action: suspend ? "host.suspend" : "host.resume", host: id },
    async () => hosts.setStatus(id, suspend ? "suspended" : "active"),
    (host) => answered(host !== undefined),
  );
  return updated ? Response.json(updated) : notFound();
}

async function changeDefaultRole(request: Request, hosts: Registry, id: string): Promise<Response> {
  if (request.method !== "PUT") return notFound();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const input = defaultRoleChange.safeParse(body);
  if (!input.success) return invalidRequest("Send only defaultRole, either member or creator.");
  const updated = await audited(
    hosts,
    { role: "operator", action: "host.default-role", host: id },
    async () => hosts.setDefaultRole(id, input.data.defaultRole),
    (host) => answered(host !== undefined),
  );
  return updated ? Response.json(updated) : notFound();
}

// Omission preserves the existing cap. Only an explicit null removes it.
const quotaUpdate = monthlyQuota.extend({
  appRuns: monthlyQuota.shape.appRuns.removeDefault().optional(),
});

async function readQuotaChange(request: Request) {
  if (request.method === "DELETE") {
    if (!(await readBounded(request, 0)).ok) return invalidRequest("Send no request body.");
    return null;
  }
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const input = quotaUpdate.safeParse(body);
  if (!input.success)
    return invalidRequest(
      "Send creates, publishes and uploadBytes, and optionally appRuns, each a nonnegative safe integer or null for unlimited.",
    );
  return input.data;
}

async function quota(request: Request, env: Env, hosts: Registry, id: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "PUT" && request.method !== "DELETE")
    return notFound();
  const host = await hosts.lookup({ id });
  if (host?.id !== id) return notFound();
  const tenant = directory({ ...env, MANAGED_HOST_ID: id });
  if (request.method === "GET") return Response.json(await tenant.workspaceQuota());

  const change = await readQuotaChange(request);
  if (change instanceof Response) return change;
  const updated = await audited(
    hosts,
    { role: "operator", action: change === null ? "quota.reset" : "quota.replace", host: id },
    async () => tenant.workspaceQuota(change),
    () => answered(true),
  );
  return Response.json(updated);
}

async function domain(
  request: Request,
  hosts: Registry,
  kind: "challenge" | "verify",
): Promise<Response> {
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const input = claim.safeParse(body);
  if (!input.success) return invalidRequest("Send only externalId and a DNS domain.");
  const result = await audited(
    hosts,
    { role: "operator", action: kind === "verify" ? "domain.verify" : "domain.challenge" },
    async () => hosts.company({ ...input.data, kind }),
    companyOutcome,
  );
  return companyResponse(result);
}

async function invitations(request: Request, hosts: Registry, id: string): Promise<Response> {
  if (request.method === "GET") return companyResponse(await hosts.company({ kind: "list", id }));
  if (request.method !== "POST" && request.method !== "DELETE") return notFound();
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const input = invitation.safeParse(body);
  if (!input.success) return invalidRequest("Send one email address in the email field.");
  const add = request.method === "POST";
  const result = await audited(
    hosts,
    { role: "operator", action: add ? "invitation.add" : "invitation.remove", host: id },
    async () => hosts.company({ ...input.data, kind: add ? "invite" : "revoke", id }),
    companyOutcome,
  );
  return companyResponse(result);
}

const answered = (ok: boolean): AuditOutcome => ({ result: ok ? "succeeded" : "refused" });

// An outage is not a decision about the request, so it is not recorded as a refusal.
const companyOutcome = (answer: CompanyResult): AuditOutcome =>
  !answer.ok && answer.error === "unavailable" ? { result: "failed" } : answered(answer.ok);

const invalidPage = () =>
  invalidRequest(
    "Send only an optional limit from 1 to 100 and the nextCursor of the previous page.",
  );

function companyResponse(result: CompanyResult): Response {
  if (result.ok) return Response.json(result.value);
  switch (result.error) {
    case "unavailable":
      return errorResponse("unavailable", "DNS verification is unavailable.");
    case "not-found":
      return notFound();
    case "invalid-request":
      return invalidRequest("Invalid domain or invitation.");
    case "unverified":
      return unverified();
    case "conflict":
      return Response.json(
        { error: "conflict", message: "The external ID or domain is already reserved." },
        { status: 409 },
      );
  }
}
