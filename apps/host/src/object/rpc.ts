import type { ActorId, ConnectionId, FactCredential } from "@bricole/protocol";
import type { ActorCredential } from "../domain/actions";
import type { Refusal } from "../domain/gate";
import type { VisitCookie } from "./operations/stored-link";

// What crosses into the artifact object with every call. Each operation file exports its own
// input and result types.

/**
 * An acting identity, resolved by the edge after authentication, never taken from a request body.
 * `credential` narrows a delegated caller's actions; `via` is its connection; `attested`
 * names the credential for the event log.
 */
export type ActorCaller = {
  readonly actor: ActorId;
  readonly credential: ActorCredential;
  readonly via?: ConnectionId;
  /** The credential that authenticated the call, by its non-secret ID, as the event log records it. */
  readonly attested: FactCredential;
};

/**
 * A share-link visit: anonymous, named by its cookie's digest, never by an actor. It
 * records no fact, so it carries no attestation.
 */
export type VisitCaller = {
  readonly visit: VisitCookie;
  readonly credential: { readonly kind: "link" };
};

/**
 * Whoever an operation decides for. Only the routes a visit may reach take the union; every other
 * operation takes an `ActorCaller`, so none can read an actor a visit does not have.
 */
export type Caller = ActorCaller | VisitCaller;

/**
 * The gate's decision, whole, so the edge can answer it: `not-found` for no grant (an ungranted
 * caller learns nothing), `forbidden` with the role, `insufficient_scope` with every scope the call
 * needs, or `live-off`. Role is decided before scope.
 */
export type Denied = Refusal;
