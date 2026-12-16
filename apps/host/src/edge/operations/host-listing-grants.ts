import { servedScope } from "../catalog/list";
import { directory } from "../identity/store";
import type { Handler } from "./handler";
import { actingRefusal, hostGate } from "./host-gate";

// The host-wide grants that let a page list each viewer's artifacts, gated by
// listing.grant, which no delegated connection carries. A viewer's own grant is a form on the
// page's bar, never an operation.

export const listListingGrants: Handler<"listListingGrants"> = async ({ env, auth }) => {
  const gate = hostGate("listing.grant", auth);
  if (!gate.ok) return gate;
  const grants = await directory(env).listHostListingGrants(gate.value);
  return grants.ok
    ? { ok: true, status: 200, json: { grants: grants.value } }
    : actingRefusal(grants.error);
};

export const setListingGrant: Handler<"setListingGrant"> = async ({ env, auth, input }) => {
  const gate = hostGate("listing.grant", auth);
  if (!gate.ok) return gate;
  const { artifact } = input.path;
  // The artifact's head, as it serves now, decides the scope, not the index's copy:
  // an instance asks what its served base revision asks.
  const served = await servedScope(env, artifact);
  const grant = await directory(env).setHostListingGrant(artifact, gate.value, served ?? null);
  if (grant.ok) return { ok: true, status: 200, json: { grant: grant.value } };
  switch (grant.error.error) {
    case "no-artifact":
      return {
        ok: false,
        error: { error: "not-found", message: `There is no artifact ${artifact} on this host.` },
      };
    case "not-declared":
      return {
        ok: false,
        error: {
          error: "invalid-request",
          message: `The head of ${artifact} asks to list nothing: neither its manifest nor, for an instance, the base revision it serves declares listing. Publish a revision that declares listing first, or for an instance, open it once so it serves a base revision that does.`,
        },
      };
    default:
      return actingRefusal(grant.error);
  }
};

export const removeListingGrant: Handler<"removeListingGrant"> = async ({ env, auth, input }) => {
  const gate = hostGate("listing.grant", auth);
  if (!gate.ok) return gate;
  const { artifact } = input.path;
  const removed = await directory(env).removeHostListingGrant(artifact, gate.value);
  if (removed.ok) return { ok: true, status: 200, json: { grant: removed.value } };
  return removed.error.error === "no-grant"
    ? {
        ok: false,
        error: { error: "not-found", message: `No host-wide grant lets ${artifact} list.` },
      }
    : actingRefusal(removed.error);
};
