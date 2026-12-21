import { parseArtifactId } from "@bricole/protocol";
import { Hono } from "hono";
import type { HostEnv } from "../env";
import { bearerDigest } from "../identity/agent-token";
import { authenticateBearer } from "../identity/authenticate";
import { organizationHost } from "../identity/organization-policy";
import { malformedArtifactId, unauthenticated } from "../respond";
import { asksUpgrade, notAnUpgrade, openStream } from "./stream";

/**
 * `/a/{id}/events` on the host origin: an agent's event stream, with a pat_ token only, never a
 * cookie, so no page on another site can open one with someone's credential. The
 * supervisor holds the socket and checks the token again before each delivery.
 */
export const agentEvents = new Hono<HostEnv>();

agentEvents.get("/a/:artifactId/events", async (c) => {
  const auth = await authenticateBearer(c);
  const digest = await bearerDigest(c.req.header("Authorization") ?? "");
  if (auth === undefined || digest === undefined) return unauthenticated();
  const id = parseArtifactId(c.req.param("artifactId"));
  if (!id.ok) return malformedArtifactId();
  if (!asksUpgrade(c.req.raw)) return notAnUpgrade();
  if (organizationHost(c.env) && !auth.tokenEnd) return unauthenticated();
  return openStream(c.env, new URL(c.req.url), id.value, {
    actor: auth.actor.id,
    credential: auth.credential,
    proof: { kind: "token", digest },
    ...(organizationHost(c.env) && auth.tokenEnd ? { expiresAt: auth.tokenEnd } : {}),
  });
});
