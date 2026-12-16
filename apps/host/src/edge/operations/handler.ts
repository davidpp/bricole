import type { AnswerOf, ArtifactId, DefinitionOf, InputOf, OperationName } from "@bricole/protocol";
import type { Authenticated } from "../identity/authenticate";

/** OPERATOR_TOKEN's break-glass principal on /admin/*, which names no actor. */
export type Operator = { readonly kind: "operator" };

/**
 * One call of an operation, whichever transport carried it: HTTP and MCP parse their own inputs
 * with the definition's schemas, then call the same handler.
 */
export type Call<N extends OperationName> = {
  readonly env: Env;
  /** The live caller; absent only for a public gate, and the operator only at a host gate. */
  readonly auth: DefinitionOf<N>["gate"] extends { readonly kind: "public" }
    ? undefined
    : DefinitionOf<N>["gate"] extends { readonly kind: "host" }
      ? Authenticated | Operator
      : Authenticated;
  readonly input: InputOf<DefinitionOf<N>>;
  /** The request's URL, for the host's own absolute URLs. */
  readonly url: URL;
  /**
   * The artifact whose page the shell relayed this call from, by its Bricole-From-Artifact
   * header; only HTTP sets it, and only callTool reads it.
   */
  readonly fromArtifact?: ArtifactId;
  /** Work that may finish after the answer, such as KV cleanup; awaited where no request runs it. */
  readonly waitUntil?: (promise: Promise<unknown>) => void;
};

/** What every handler is: a call in, a transport-neutral answer out. */
export type Handler<N extends OperationName> = (
  call: Call<N>,
) => Promise<AnswerOf<DefinitionOf<N>>>;
