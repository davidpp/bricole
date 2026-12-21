import { authenticOperator, operatorToken } from "../edge/identity/operator";
import { readBounded } from "../edge/oauth/bounded-body";
import { errorResponse, invalidRequest } from "../edge/respond";
import { registry } from "./registry";
import { provisionInput } from "./registry-store";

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
  const expected = operatorToken(env);
  if (expected === undefined) return notFound();
  if (!(await authenticOperator(request.headers.get("Authorization"), expected)))
    return errorResponse(
      "unauthenticated",
      "Operator routes need Authorization: Bearer <OPERATOR_TOKEN>.",
    );

  const hosts = registry(env);
  if (!hosts) return errorResponse("unavailable", "The host registry is not configured.");
  const path = new URL(request.url).pathname;
  if (request.method === "POST" && path === "/operator/hosts") {
    const bytes = await readBounded(request, 8192);
    if (!bytes.ok) return invalidRequest("The request exceeds 8192 bytes.");
    let body: unknown;
    try {
      body = JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.value),
      );
    } catch {
      return invalidRequest("The request body must be JSON.");
    }
    const input = provisionInput.safeParse(body);
    if (!input.success) return invalidProvision();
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
      return Response.json(
        { error: "conflict", message: "The external ID or slug is already reserved." },
        { status: 409 },
      );
    }
    return Response.json(result.value.host, { status: result.value.created ? 201 : 200 });
  }

  const [, id, action] =
    /^\/operator\/hosts\/([a-f0-9]{24})(?:\/(suspend|resume))?$/.exec(path) ?? [];
  if (!id) return notFound();
  if (action === undefined && request.method === "GET") {
    const found = await hosts.lookup({ id });
    return found ? Response.json(found) : notFound();
  }
  if (action && request.method === "POST") {
    if (!(await readBounded(request, 0)).ok) return invalidRequest("Send no request body.");
    const updated = await hosts.setStatus(id, action === "suspend" ? "suspended" : "active");
    return updated ? Response.json(updated) : notFound();
  }
  return notFound();
}

function invalidProvision(): Response {
  return invalidRequest(
    "Send only externalId, slug and ownerSubject. Use a lowercase DNS label other than control and nonempty IDs.",
  );
}
