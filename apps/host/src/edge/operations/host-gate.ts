import type { ErrorBody, HostAction } from "@bricole/protocol";
import { decideHost, type HostPrincipal } from "../../domain/gate";
import type { Acting, CredentialEnded, LastAdmin, NotPermitted } from "../../object/directory/rpc";
import type { Authenticated } from "../identity/authenticate";
import type { Operator } from "./handler";
import { refusal } from "./refusal";

// The host gate as the handlers answer it, the same over /api, /mcp and /admin/*.

type HostRefused = {
  readonly ok: false;
  readonly error: ErrorBody<"forbidden" | "insufficient_scope">;
  readonly headers?: Readonly<Record<string, string>>;
};

/** Who a host gate decides for: the operator, or the actor by its host role and credential. */
export function hostPrincipalOf(auth: Authenticated | Operator): HostPrincipal {
  return "kind" in auth
    ? auth
    : { kind: "actor", role: auth.actor.hostRole, credential: auth.credential };
}

/**
 * Decides `action` for the caller, then answers who the directory write acts as: the actor with the
 * credential it presented, which the write checks again, or the operator.
 */
export function hostGate(
  action: HostAction,
  auth: Authenticated | Operator,
): { readonly ok: true; readonly value: Acting } | HostRefused {
  const decided = decideHost(action, hostPrincipalOf(auth));
  if (!decided.ok) {
    const denied = decided.error;
    if (denied.error === "forbidden")
      return {
        ok: false,
        error: {
          error: "forbidden",
          message: `Your host role, ${denied.role}, does not allow this. Ask an admin for a host role that does.`,
        },
      };
    if (denied.scopes.length > 0) {
      const { error, headers } = refusal(denied);
      if (error.error !== "insufficient_scope") throw new Error("a scope refusal changed code");
      return { ok: false, error, ...(headers === undefined ? {} : { headers }) };
    }
    return {
      ok: false,
      error: {
        error: "insufficient_scope",
        message:
          "Your host role allows this, but no connected agent or bricole login sign-in may administer the host yet. Use an agent token, pat_…, or this host's pages in a browser.",
      },
      headers: { "WWW-Authenticate": 'Bearer error="insufficient_scope"' },
    };
  }
  return {
    ok: true,
    value: "kind" in auth ? auth : { kind: "actor", actor: auth.actor.id, source: auth.source },
  };
}

/**
 * A directory write's refusal of the acting principal, which changed since the gate decided, or of
 * a change that would leave the host without an enabled admin.
 */
export function actingRefusal(denied: CredentialEnded | NotPermitted | LastAdmin): {
  readonly ok: false;
  readonly error: ErrorBody<"unauthenticated" | "forbidden">;
} {
  switch (denied.error) {
    case "credential-ended":
      return {
        ok: false,
        error: {
          error: "unauthenticated",
          message: "The credential you sent has ended since this request began. Nothing changed.",
        },
      };
    case "not-permitted":
      return {
        ok: false,
        error: {
          error: "forbidden",
          message:
            "Your host role changed since this request began and no longer allows this. Nothing changed.",
        },
      };
    case "last-admin":
      return {
        ok: false,
        error: {
          error: "forbidden",
          message:
            "This would leave the host with no enabled admin. Make another actor an admin first. Nothing changed.",
        },
      };
  }
}

/**
 * Runs `promise` after the answer when the transport can, as the OAuth KV cleanup after a revoke
 * does: the directory's stamp already refuses the connection, so nothing waits on it.
 */
export async function afterAnswer(
  waitUntil: ((promise: Promise<unknown>) => void) | undefined,
  promise: Promise<unknown>,
): Promise<void> {
  if (waitUntil === undefined) await promise;
  else waitUntil(promise);
}
