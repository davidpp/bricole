import { z } from "zod";
import type { Scope } from "../primitives";

// The host scope: what an actor may do on the host itself, beside what it may do on one
// artifact.

/** The host actions, a closed list. */
export const HostAction = z.enum([
  "artifacts.create",
  "actors.manage",
  "credentials.manage",
  "host.maintain",
  "properties.define",
  "listing.grant",
]);
export type HostAction = z.infer<typeof HostAction>;

/**
 * The scope a delegated token needs for a host action, or null when no delegated token may take it
 * at all: creating keeps the artifact write scope, and the admin actions wait for an admin scope and
 * its consent.
 */
export function hostScopeFor(action: HostAction): Scope | null {
  return action === "artifacts.create" ? "bricole:write" : null;
}
