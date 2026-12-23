import { invalidRequest } from "../edge/respond";
import { audited } from "./audited";
import { notFound, provisionerOnly, readJson, unverified } from "./control-request";
import { canLookup, type ControlPrincipal } from "./principal";
import type { HostRegistry } from "./registry-object";
import { externalLookup, hostSummary, provisionInput, type Host } from "./registry-store";

type Reservations = Pick<
  DurableObjectStub<HostRegistry>,
  "provision" | "lookup" | "beginAudit" | "finishAudit"
>;

export async function reservation(
  request: Request,
  env: Env,
  hosts: Reservations,
  role: ControlPrincipal,
  grant: "reserve" | "lookup",
): Promise<Response> {
  const body = await readJson(request);
  if (body instanceof Response) return body;
  if (grant === "lookup") {
    const input = externalLookup.safeParse(body);
    if (!input.success) return invalidRequest("Send only a nonempty externalId.");
    const host = await hosts.lookup(input.data);
    if (!host || !("externalId" in host) || host.externalId !== input.data.externalId)
      return notFound();
    if (!canLookup(role, host, env)) return notFound();
    return reservationResponse(role, host);
  }

  const input = provisionInput.safeParse(body);
  if (!input.success) return invalidProvision();
  if (role === "provisioner" && !input.data.organization) return provisionerOnly();
  const name = input.data.slug + "." + env.MANAGED_DOMAIN;
  if (
    name.length > 253 ||
    !URL.canParse("https://" + name) ||
    new URL("https://" + name).hostname !== name
  )
    return invalidProvision();
  const result = await audited(
    hosts,
    { role, action: "host.provision" },
    async () => hosts.provision(input.data),
    (made) => (made.ok ? { result: "succeeded", host: made.value.host.id } : { result: "refused" }),
  );
  if (!result.ok) {
    if (result.error === "invalid-request") return invalidProvision();
    if (result.error === "unverified") return unverified();
    return Response.json(
      { error: "conflict", message: "The external ID or slug is already reserved." },
      { status: 409 },
    );
  }
  // The registry checks the configured issuer on both creation and retry.
  return reservationResponse(role, result.value.host, result.value.created);
}

function reservationResponse(role: ControlPrincipal, host: Host, created = false): Response {
  return Response.json(role === "operator" ? host : hostSummary.parse(host), {
    status: created ? 201 : 200,
  });
}

function invalidProvision(): Response {
  return invalidRequest(
    "Send externalId, slug and either ownerSubject, optionally with google, or organization with its configured issuer and no ownerSubject. Use a routed lowercase DNS label other than control or auth and nonempty IDs.",
  );
}
