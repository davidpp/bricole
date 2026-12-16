import { directory } from "../identity/store";
import type { Handler } from "./handler";
import { actingRefusal, hostGate } from "./host-gate";

// Who may ask for an email sign-in code, gated by actors.manage like the other people operations.
// The sign-in route reads the same directory state before it asks for any code.

export const getAdmission: Handler<"getAdmission"> = async ({ env, auth }) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const admission = await directory(env).readAdmission(gate.value);
  return admission.ok
    ? { ok: true, status: 200, json: admission.value }
    : actingRefusal(admission.error);
};

export const setAdmissionMode: Handler<"setAdmissionMode"> = async ({ env, auth, input }) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const set = await directory(env).setAdmissionMode(input.body.mode, gate.value);
  return set.ok ? { ok: true, status: 200, json: { mode: set.value } } : actingRefusal(set.error);
};

export const admitEmail: Handler<"admitEmail"> = async ({ env, auth, input }) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const admitted = await directory(env).admitEntry(input.body.entry, gate.value);
  if (!admitted.ok) return actingRefusal(admitted.error);
  const { entry, added } = admitted.value;
  return { ok: true, status: added ? 201 : 200, json: { entry } };
};

export const removeAdmission: Handler<"removeAdmission"> = async ({ env, auth, input }) => {
  const gate = hostGate("actors.manage", auth);
  if (!gate.ok) return gate;
  const { entry } = input.path;
  const removed = await directory(env).removeAdmission(entry, gate.value);
  if (removed.ok) return { ok: true, status: 200, json: { entry: removed.value } };
  return removed.error.error === "not-found"
    ? { ok: false, error: { error: "not-found", message: `${entry} is not admitted.` } }
    : actingRefusal(removed.error);
};
