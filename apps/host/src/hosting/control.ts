import { operatorToken } from "../edge/identity/operator";
import { readBounded } from "../edge/oauth/bounded-body";
import { errorResponse, invalidRequest } from "../edge/respond";
import { monthlyQuota } from "../domain/quota";
import { directory } from "./scope";
import { claim, invitation, type CompanyResult } from "./company";
import { controlPrincipal, mayRequest, visibleHost } from "./principal";
import { originalId } from "./promotion";
import { registry } from "./registry";
import { externalLookup, provisionInput } from "./registry-store";

/** Only the exact control origin reaches this handler. No response may be reused. */
export async function control(request: Request, env: Env): Promise<Response> {
  const response = await dispatch(request, env).catch(() =>
    errorResponse("unavailable", "The host registry is unavailable."),
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

const notFound = () => errorResponse("not-found", "No such host or operator route.");

async function dispatch(request: Request, env: Env): Promise<Response> {
  if (operatorToken(env) === undefined) return notFound();
  const principal = await controlPrincipal(request.headers.get("Authorization"), env);
  if (principal === undefined)
    return errorResponse(
      "unauthenticated",
      "Operator routes need Authorization: Bearer <OPERATOR_TOKEN>.",
    );
  const path = new URL(request.url).pathname;
  if (!mayRequest(principal, request.method, path)) return provisionerOnly();

  const hosts = registry(env);
  if (!hosts) return errorResponse("unavailable", "The host registry is not configured.");
  if (request.method === "POST" && path === "/operator/hosts/lookup") {
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const input = externalLookup.safeParse(body);
    if (!input.success) return invalidRequest("Send only a nonempty externalId.");
    const host = await hosts.lookup(input.data);
    const visible =
      host && "externalId" in host && host.externalId === input.data.externalId
        ? visibleHost(principal, host, env)
        : undefined;
    return visible ? Response.json(visible) : notFound();
  }
  if (request.method === "POST" && path === "/operator/hosts") {
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const input = provisionInput.safeParse(body);
    if (!input.success) return invalidProvision();
    if (principal === "provisioner" && !input.data.organization) return provisionerOnly();
    const name = input.data.slug + "." + env.MANAGED_DOMAIN;
    if (
      name.length > 253 ||
      !URL.canParse("https://" + name) ||
      new URL("https://" + name).hostname !== name
    )
      return invalidProvision();
    const result = await hosts.provision(input.data);
    if (!result.ok) {
      if (result.error === "invalid-request") return invalidProvision();
      if (result.error === "unverified") return unverified();
      return Response.json(
        { error: "conflict", message: "The external ID or slug is already reserved." },
        { status: 409 },
      );
    }
    const visible = visibleHost(principal, result.value.host, env);
    return visible
      ? Response.json(visible, { status: result.value.created ? 201 : 200 })
      : notFound();
  }

  if (
    request.method === "POST" &&
    (path === "/operator/domains/challenge" || path === "/operator/domains/verify")
  ) {
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const input = claim.safeParse(body);
    if (!input.success) return invalidRequest("Send only externalId and a DNS domain.");
    return companyResponse(
      await hosts.company({
        ...input.data,
        kind: path.endsWith("/verify") ? "verify" : "challenge",
      }),
    );
  }

  const [, id, action] =
    /^\/operator\/hosts\/([a-f0-9]{24})(?:\/(suspend|resume|invitations|quota))?$/.exec(path) ?? [];
  if (!id || (id === originalId && (!env.MANAGED_APPS_DOMAIN || action === "invitations")))
    return notFound();
  if (action === undefined && request.method === "GET") {
    const found = await hosts.lookup({ id });
    return found ? Response.json(found) : notFound();
  }
  if (action === "quota") {
    if (request.method !== "GET" && request.method !== "PUT" && request.method !== "DELETE")
      return notFound();
    const host = await hosts.lookup({ id });
    if (host?.id !== id) return notFound();
    const tenant = directory({ ...env, MANAGED_HOST_ID: id });
    if (request.method === "GET") return Response.json(await tenant.workspaceQuota());
    if (request.method === "DELETE") {
      if (!(await readBounded(request, 0)).ok) return invalidRequest("Send no request body.");
      return Response.json(await tenant.workspaceQuota(null));
    }
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const input = monthlyQuota
      .extend({ appRuns: monthlyQuota.shape.appRuns.removeDefault().optional() })
      .safeParse(body);
    if (!input.success)
      return invalidRequest(
        "Send creates, publishes and uploadBytes, and optionally appRuns, each a nonnegative safe integer or null for unlimited.",
      );
    return Response.json(await tenant.workspaceQuota(input.data));
  }
  if (action === "invitations") {
    if (request.method === "GET") return companyResponse(await hosts.company({ kind: "list", id }));
    if (request.method !== "POST" && request.method !== "DELETE") return notFound();
    const body = await readJson(request);
    if (body instanceof Response) return body;
    const input = invitation.safeParse(body);
    if (!input.success) return invalidRequest("Send one email address in the email field.");
    return companyResponse(
      await hosts.company({
        ...input.data,
        kind: request.method === "POST" ? "invite" : "revoke",
        id,
      }),
    );
  }
  if (action && request.method === "POST") {
    if (!(await readBounded(request, 0)).ok) return invalidRequest("Send no request body.");
    const updated = await hosts.setStatus(id, action === "suspend" ? "suspended" : "active");
    return updated ? Response.json(updated) : notFound();
  }
  return notFound();
}

const provisionerOnly = () =>
  errorResponse(
    "forbidden",
    "This token can only reserve organization workspaces and look them up by external ID.",
  );

function invalidProvision(): Response {
  return invalidRequest(
    "Send externalId, slug and either ownerSubject, optionally with google, or organization with its configured issuer and no ownerSubject. Use a routed lowercase DNS label other than control or auth and nonempty IDs.",
  );
}

async function readJson(request: Request): Promise<unknown> {
  const bytes = await readBounded(request, 8192);
  if (!bytes.ok) return invalidRequest("The request exceeds 8192 bytes.");
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.value),
    );
  } catch {
    return invalidRequest("The request body must be JSON.");
  }
}

const unverified = () =>
  Response.json(
    {
      error: "unverified",
      message: "Publish the current TXT record and verify the domain before provisioning.",
    },
    { status: 409 },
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
