import { directory } from "../identity/store";
import { newAgentToken } from "../identity/agent-token";
import { credentialDigest } from "../identity/secret";
import { forgetGrants } from "../oauth/grants";
import type { Handler } from "./handler";
import { actingRefusal, afterAnswer, hostGate } from "./host-gate";

// The host's credential operations: an actor's service tokens and its people's connections.

const noActor = (actor: string) =>
  ({ ok: false, error: { error: "not-found", message: `No actor ${actor} exists.` } }) as const;

export const issueToken: Handler<"issueToken"> = async ({ env, auth, input }) => {
  const gate = hostGate("credentials.manage", auth);
  if (!gate.ok) return gate;
  const { actor } = input.path;
  const token = newAgentToken();
  const issued = await directory(env).issueToken(
    actor,
    await credentialDigest(token),
    gate.value,
    env.MANAGED_GOOGLE_HOST === true,
  );
  if (issued.ok)
    return {
      ok: true,
      status: 201,
      json: { actor: issued.value.actor, token, tokenId: issued.value.tokenId },
    };
  switch (issued.error.error) {
    case "not-found":
      return noActor(actor);
    case "session-required":
      return {
        ok: false,
        error: {
          error: "forbidden",
          message: "Sign in to this site in a browser to issue an agent token.",
        },
      };
    case "disabled":
      return {
        ok: false,
        error: {
          error: "forbidden",
          message: `${actor} is disabled. Enable it before issuing a token.`,
        },
      };
    default:
      return actingRefusal(issued.error);
  }
};

export const listTokens: Handler<"listTokens"> = async ({ env, auth, input }) => {
  const gate = hostGate("credentials.manage", auth);
  if (!gate.ok) return gate;
  const tokens = await directory(env).listTokens(input.path.actor, gate.value);
  if (!tokens.ok)
    return tokens.error.error === "not-found"
      ? noActor(input.path.actor)
      : actingRefusal(tokens.error);
  return { ok: true, status: 200, json: { tokens: tokens.value } };
};

export const revokeToken: Handler<"revokeToken"> = async ({ env, auth, input }) => {
  const gate = hostGate("credentials.manage", auth);
  if (!gate.ok) return gate;
  const { actor, token } = input.path;
  const revoked = await directory(env).revokeToken(actor, token, gate.value);
  if (revoked.ok) return { ok: true, status: 200, json: { token: revoked.value } };
  switch (revoked.error.error) {
    case "not-found":
      return noActor(actor);
    case "no-token":
      return {
        ok: false,
        error: { error: "not-found", message: `${actor} has no live token ${token}.` },
      };
    default:
      return actingRefusal(revoked.error);
  }
};

export const listConnections: Handler<"listConnections"> = async ({ env, auth, input }) => {
  const gate = hostGate("credentials.manage", auth);
  if (!gate.ok) return gate;
  const connections = await directory(env).listAllConnections(input.path.actor, gate.value);
  if (!connections.ok)
    return connections.error.error === "not-found"
      ? noActor(input.path.actor)
      : actingRefusal(connections.error);
  return { ok: true, status: 200, json: { connections: connections.value } };
};

export const revokeConnection: Handler<"revokeConnection"> = async ({
  env,
  auth,
  input,
  url,
  waitUntil,
}) => {
  const gate = hostGate("credentials.manage", auth);
  if (!gate.ok) return gate;
  const { actor, connection } = input.path;
  const revoked = await directory(env).revokeConnection(actor, connection, gate.value);
  if (revoked.ok) {
    await afterAnswer(waitUntil, forgetGrants(env, url.origin, actor, [revoked.value.id]));
    return { ok: true, status: 200, json: { connection: revoked.value } };
  }
  switch (revoked.error.error) {
    case "not-found":
      return noActor(actor);
    case "no-connection":
      return {
        ok: false,
        error: { error: "not-found", message: `${actor} has no connection ${connection}.` },
      };
    default:
      return actingRefusal(revoked.error);
  }
};

export const revokeConnections: Handler<"revokeConnections"> = async ({
  env,
  auth,
  input,
  url,
  waitUntil,
}) => {
  const gate = hostGate("credentials.manage", auth);
  if (!gate.ok) return gate;
  const { actor } = input.path;
  const revoked = await directory(env).revokeConnections(actor, gate.value);
  if (!revoked.ok)
    return revoked.error.error === "not-found" ? noActor(actor) : actingRefusal(revoked.error);
  await afterAnswer(
    waitUntil,
    forgetGrants(
      env,
      url.origin,
      actor,
      revoked.value.map((connection) => connection.id),
    ),
  );
  return { ok: true, status: 200, json: { connections: revoked.value } };
};
