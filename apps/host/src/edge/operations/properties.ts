import { decideRows } from "../../domain/gate";
import { artifactObject } from "../dispatch";
import { callerOf } from "../identity/authenticate";
import { directory } from "../identity/store";
import type { Handler } from "./handler";
import { hostGate, actingRefusal } from "./host-gate";
import { refusal } from "./refusal";
import { denied } from "./revision-answer";

export const listProperties: Handler<"listProperties"> = async ({ env, auth }) => {
  const allowed = decideRows("artifact.read", auth.credential);
  if (!allowed.ok) {
    const { error, headers } = refusal(allowed.error);
    if (error.error !== "insufficient_scope") throw new Error("a scope refusal changed code");
    return { ok: false, error, ...(headers === undefined ? {} : { headers }) };
  }
  return { ok: true, status: 200, json: await directory(env).listProperties(auth.actor.id) };
};
export const defineProperty: Handler<"defineProperty"> = async ({ env, auth, input }) => {
  const gate = hostGate("properties.define", auth);
  if (!gate.ok) return gate;
  if (input.body.key !== input.path.key)
    return {
      ok: false,
      error: { error: "invalid-request", message: "Definition key must match the path." },
    };
  const result = await directory(env).defineProperty(input.body, gate.value);
  if (!result.ok)
    return result.error.error === "property-conflict"
      ? { ok: false, error: result.error }
      : actingRefusal(result.error);
  return { ok: true, status: 200, json: result.value };
};
export const setProperty: Handler<"setProperty"> = async ({ env, auth, input }) => {
  const definition = await directory(env).getProperty(input.path.key);
  const result = await artifactObject(env, input.path.artifact).setProperty(
    callerOf(auth),
    definition,
    input.body,
  );
  if (!result.ok)
    return result.error.error === "invalid-request"
      ? { ok: false, error: result.error }
      : denied(result.error);
  return { ok: true, status: 200, json: { properties: result.value } };
};
