import { CreateActorRequest, type OperationName } from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { HostEnv } from "../env";
import { answerResponse } from "../http";
import { operatorToken } from "../identity/operator";
import { credentialDigest } from "../identity/secret";
import { invoke } from "../operations";
import { errorResponse, invalidRequest } from "../respond";

/**
 * Operator routes behind `Authorization: Bearer <OPERATOR_TOKEN>`, the break-glass bootstrap.
 * Each calls the same host operation /api and /mcp serve, as the principal
 * `operator`, which names no actor. `bun run admin` wraps them.
 */
export const admin = new Hono<HostEnv>();

admin.use("/admin/*", async (c, next) => {
  const expected = operatorToken(c.env);
  if (expected === undefined)
    return errorResponse("not-found", "Operator routes are off: set OPERATOR_TOKEN to use them.");
  const sent = /^Bearer (\S+)$/.exec(c.req.header("Authorization") ?? "")?.[1] ?? "";
  // Comparing digests keeps the comparison constant-time and the lengths equal.
  const [a, b] = await Promise.all([credentialDigest(sent), credentialDigest(expected)]);
  const encoder = new TextEncoder();
  if (!crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b)))
    return errorResponse(
      "unauthenticated",
      "Operator routes need Authorization: Bearer <OPERATOR_TOKEN>.",
    );
  await next();
});

/** Runs host operation `name` as the operator, with the route's path and the body it was sent. */
async function asOperator(
  c: Context<HostEnv>,
  name: OperationName,
  body?: unknown,
): Promise<Response> {
  const answer = await invoke(
    name,
    {
      env: c.env,
      auth: { kind: "operator" },
      url: new URL(c.req.url),
      waitUntil: (promise) => c.executionCtx.waitUntil(promise),
    },
    { path: c.req.param(), query: c.req.query(), body, expected: undefined },
  );
  return answerResponse(answer);
}

/** The JSON body, or undefined when none was sent; the operation's schema decides the rest. */
async function jsonBody(c: Context<HostEnv>): Promise<unknown> {
  return c.req.raw.body === null ? undefined : c.req.json().catch(() => null);
}

/** listActors: every actor, oldest first, with its host role. No token or digest is listed. */
admin.get("/admin/actors", (c) => asOperator(c, "listActors"));

/**
 * `{label, canCreate?}` → 201 `{actor}`, the bootstrap body proof runs and `bun run admin actor add`
 * send: canCreate true creates a creator. `hostRole` names any role instead.
 */
admin.post("/admin/actors", async (c) => {
  const sent = await jsonBody(c);
  if (typeof sent === "object" && sent !== null && "hostRole" in sent)
    return asOperator(c, "createActor", sent);
  const bootstrap = CreateActorRequest.safeParse(sent);
  if (!bootstrap.success)
    return invalidRequest(
      `The request is not valid. ${bootstrap.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ")}.`,
    );
  const { label, canCreate } = bootstrap.data;
  return asOperator(c, "createActor", { label, hostRole: canCreate ? "creator" : "member" });
});

/** setHostRole: `{role}` → 200 `{actor}`. How the first admin is named. */
admin.put("/admin/actors/:actor/role", async (c) =>
  asOperator(c, "setHostRole", await jsonBody(c)),
);

/** issueToken: → 201 `{actor, token, tokenId}`. The token is shown here once. */
admin.post("/admin/actors/:actor/tokens", (c) => asOperator(c, "issueToken"));

/** listTokens: → 200 `{tokens: [{id, issuedAt}]}`, the live ones, oldest first. */
admin.get("/admin/actors/:actor/tokens", (c) => asOperator(c, "listTokens"));

/** revokeToken: → 200 `{token}`. Revoking again is 404, like an unknown ID. */
admin.delete("/admin/actors/:actor/tokens/:token", (c) => asOperator(c, "revokeToken"));

/** listConnections: → 200 `{connections}`, revoked ones included, oldest first. */
admin.get("/admin/actors/:actor/connections", (c) => asOperator(c, "listConnections"));

/** revokeConnection: → 200 `{connection}`, revokedBy null since the operator names no actor. */
admin.delete("/admin/actors/:actor/connections/:connection", (c) =>
  asOperator(c, "revokeConnection"),
);

/** revokeConnections: → 200 `{connections}`: every one the actor still had, now revoked. */
admin.delete("/admin/actors/:actor/connections", (c) => asOperator(c, "revokeConnections"));

/** disableActor: → 200 `{actor, revokedConnections, revokedTokens}`. Its grants stay. */
admin.post("/admin/actors/:actor/disable", (c) => asOperator(c, "disableActor"));

/** enableActor: → 200 `{actor}`. Nothing the disable revoked comes back. */
admin.post("/admin/actors/:actor/enable", (c) => asOperator(c, "enableActor"));

/** backfillListing: `{artifacts: [art_…]}` → 200 `{delivered, memberships, notFound, failed}`. */
admin.post("/admin/listing/backfill", async (c) =>
  asOperator(c, "backfillListing", await jsonBody(c)),
);
