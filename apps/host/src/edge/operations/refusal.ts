import type { ErrorBody } from "@bricole/protocol";
import type { Denied } from "../../object/rpc";

/** The gate's decision as a handler answers it, the same over HTTP and MCP. */
export function refusal(denied: Denied): {
  readonly ok: false;
  readonly error: ErrorBody<"not-found" | "forbidden" | "insufficient_scope" | "live-off">;
  readonly headers?: Readonly<Record<string, string>>;
} {
  switch (denied.error) {
    case "not-found":
      return {
        ok: false,
        error: {
          error: "not-found",
          message:
            "No artifact with this ID is shared with you. Check the ID, or ask its owner to grant you a role.",
        },
      };
    case "forbidden":
      return {
        ok: false,
        error: {
          error: "forbidden",
          message: `Your role on this artifact, ${denied.role}, does not allow this. Ask an owner for a role that does.`,
        },
      };
    case "insufficient_scope": {
      const scopes = denied.scopes.join(" ");
      return {
        ok: false,
        error: {
          error: "insufficient_scope",
          message: `Your role allows this, but your token lacks ${scopes}. Ask for a token that carries it.`,
        },
        headers: { "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${scopes}"` },
      };
    }
    case "live-off":
      return {
        ok: false,
        error: {
          error: "live-off",
          message: "This artifact does not declare live, so it has no event stream. Poll instead.",
        },
      };
  }
}
