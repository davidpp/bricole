import { readBounded } from "../edge/oauth/bounded-body";
import { errorResponse, invalidRequest } from "../edge/respond";

export const notFound = () => errorResponse("not-found", "No such host or operator route.");

export const provisionerOnly = () =>
  errorResponse(
    "forbidden",
    "This token can only reserve organization workspaces and look them up by external ID.",
  );

export async function readJson(request: Request): Promise<unknown> {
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

export const unverified = () =>
  Response.json(
    {
      error: "unverified",
      message: "Publish the current TXT record and verify the domain before provisioning.",
    },
    { status: 409 },
  );
