import { directory } from "../identity/store";
import { forgetGrants } from "../oauth/grants";
import type { Handler } from "./handler";
import { actingRefusal, afterAnswer, hostGate } from "./host-gate";

// The host's actor operations: who is on the host, with which host role, and offboarding them.

const noActor = (actor: string) =>
  ({ ok: false, error: { error: "not-found", message: `No actor ${actor} exists.` } }) as const;

export const listActors: Handler<"listActors"> = async ({ env, auth }) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const actors = await directory(env).listActors(gate.value);
  if (!actors.ok) return actingRefusal(actors.error);
  return { ok: true, status: 200, json: { actors: actors.value } };
};

export const createActor: Handler<"createActor"> = async ({ env, auth, input }) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const { label, hostRole } = input.body;
  const created = await directory(env).createActor(label, hostRole, gate.value);
  if (!created.ok) return actingRefusal(created.error);
  return { ok: true, status: 201, json: { actor: created.value } };
};

export const setHostRole: Handler<"setHostRole"> = async ({ env, auth, input }) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const { actor } = input.path;
  const set = await directory(env).setHostRole(actor, input.body.role, gate.value);
  if (set.ok) return { ok: true, status: 200, json: { actor: set.value } };
  return set.error.error === "not-found" ? noActor(actor) : actingRefusal(set.error);
};

export const disableActor: Handler<"disableActor"> = async ({
  env,
  auth,
  input,
  url,
  waitUntil,
}) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const { actor } = input.path;
  const disabled = await directory(env).disableActor(actor, gate.value);
  if (!disabled.ok)
    return disabled.error.error === "not-found" ? noActor(actor) : actingRefusal(disabled.error);
  await afterAnswer(
    waitUntil,
    forgetGrants(env, url.origin, actor, disabled.value.revokedConnections),
  );
  return { ok: true, status: 200, json: disabled.value };
};

export const enableActor: Handler<"enableActor"> = async ({ env, auth, input }) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const { actor } = input.path;
  const enabled = await directory(env).enableActor(actor, gate.value);
  if (enabled.ok) return { ok: true, status: 200, json: { actor: enabled.value } };
  return enabled.error.error === "not-found" ? noActor(actor) : actingRefusal(enabled.error);
};
