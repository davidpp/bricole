import type { z } from "zod";
import type { BlobInfo } from "../artifact";
import type { ErrorBody, ErrorCode } from "../errors";
import type { Revision } from "../ids";
import type { Binding } from "../manifest";
import type { Action, Scope } from "../primitives";
import type { HostAction } from "./host-actions";

// One definition per platform operation, written once, from which HTTP, MCP, discovery and the
// references are generated. A new operation is a definition plus a host handler.

/** Who may call an operation, decided in this order everywhere. */
export type Gate =
  /** No credential: describing the API. */
  | { readonly kind: "public" }
  /** The host itself, decided by the caller's host role, then the action's scope. */
  | { readonly kind: "host"; readonly action: HostAction }
  /** Any live actor; each row is kept only if the actor holds the action on its artifact. */
  | { readonly kind: "rows"; readonly action: Action }
  /** One artifact, decided by the caller's effective actions there. */
  | { readonly kind: "artifact"; readonly action: Action };

export type SuccessBody =
  /** HTTP JSON; MCP structuredContent, the same value. */
  | { readonly kind: "json"; readonly schema: z.ZodType }
  /** HTTP raw bytes with their Content-Type; MCP one embedded resource. */
  | { readonly kind: "bytes" }
  /** HTTP 204 with no body; MCP structuredContent {} and the text "Done.". */
  | { readonly kind: "empty" };

export type SuccessHeader = "ETag" | "Location" | "Cache-Control";

export type Success = {
  /** When this success is chosen, such as "stored now"; one entry when there is a single success. */
  readonly when: string;
  readonly status: 200 | 201 | 204;
  readonly body: SuccessBody;
  readonly headers?: readonly SuccessHeader[];
};

export type OperationInput = {
  /** HTTP path parameters, named in `http.path` as `{name}`. */
  readonly path?: z.ZodObject;
  readonly query?: z.ZodObject;
  /** An object, so MCP can flatten it into one arguments object; "bytes" is a raw body over HTTP and a base64 `bytes` argument over MCP. */
  readonly body?: z.ZodObject | "bytes";
  /**
   * MCP takes the whole body as this one argument instead of flattening its fields: for a body of
   * open JSON, whose keys are not the platform's and could be the path's.
   */
  readonly bodyArgument?: string;
  /** The most a JSON body may weigh over HTTP, which then answers 413 beyond it; unbounded when absent. */
  readonly bodyBytes?: number;
  /** HTTP If-Match: "r<n>"; MCP argument expectedRevision. Mandatory on both. */
  readonly precondition?: "revision";
};

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type OperationDefinition = {
  /** The protocol name, such as "read". */
  readonly name: string;
  /** The MCP tool, named explicitly; null when there is none. */
  readonly tool: string | null;
  /** Older callers may still send this spelling, but only the current name is advertised. */
  readonly legacyTool?: string;
  readonly gate: Gate;
  /**
   * What a delegated token must carry; null for a public gate, and for a host action no delegated
   * token may take.
   */
  readonly scope: Scope | null;
  /** A binding the target's head must declare, or the call answers 409 live-off. */
  readonly requires?: Binding;
  readonly http: { readonly method: Method; readonly path: string };
  readonly input: OperationInput;
  /** Every success it can answer, each with when it is chosen. */
  readonly responses: readonly Success[];
  /** Every code it can answer, each defined in the error registry. */
  readonly errors: readonly ErrorCode[];
  /** What the schemas cannot carry. */
  readonly description: string;
};

/** Keeps a definition's literal types, so handlers are typed by its name, inputs and answers. */
export function define<const D extends OperationDefinition>(definition: D): D {
  return definition;
}

type Parsed<S> = S extends z.ZodType ? z.output<S> : undefined;

/** A call's inputs, parsed by the definition's schemas, whichever transport carried them. */
export type InputOf<D extends OperationDefinition> = {
  readonly path: D["input"] extends { readonly path: infer P } ? Parsed<P> : undefined;
  readonly query: D["input"] extends { readonly query: infer Q } ? Parsed<Q> : undefined;
  readonly body: D["input"] extends { readonly body: infer B }
    ? B extends "bytes"
      ? Uint8Array
      : Parsed<B>
    : undefined;
  /** The revision named by If-Match or expectedRevision. */
  readonly expected: D["input"] extends { readonly precondition: "revision" }
    ? Revision
    : undefined;
};

type HeaderValues = { readonly [H in SuccessHeader]?: string };

/**
 * The headers a success names are required of its handler: a create's 201 cannot leave out its
 * Location or ETag. Over the wide `Success`, as the transports see it, they are optional.
 */
type HeadersOf<S extends Success> = S extends {
  readonly headers: readonly (infer H extends SuccessHeader)[];
}
  ? { readonly headers: { readonly [K in H]: string } }
  : S extends { readonly headers?: undefined }
    ? { readonly headers?: undefined }
    : { readonly headers?: HeaderValues };

/** One success, typed by its body: the value, the bytes with what names them, or nothing. */
export type SuccessOf<S extends Success> = S extends {
  readonly status: infer Status;
  readonly body: infer Body;
}
  ? Body extends { readonly kind: "json"; readonly schema: infer Schema extends z.ZodType }
    ? {
        readonly ok: true;
        readonly status: Status;
        readonly json: z.output<Schema>;
      } & HeadersOf<S>
    : Body extends { readonly kind: "bytes" }
      ? {
          readonly ok: true;
          readonly status: Status;
          readonly bytes: Uint8Array;
          readonly info: BlobInfo;
        } & HeadersOf<S>
      : { readonly ok: true; readonly status: Status } & HeadersOf<S>
  : never;

/** Any error a definition lists. Every stubbed operation answers `unavailable`, which each lists. */
export type RefusalOf<D extends OperationDefinition> = {
  readonly ok: false;
  readonly error: ErrorBody<D["errors"][number]>;
  /** Extra response headers, such as a 401's challenge or Retry-After. */
  readonly headers?: Readonly<Record<string, string>>;
};

/** What a handler answers: transport-neutral, so HTTP and MCP render the same answer. */
export type AnswerOf<D extends OperationDefinition> =
  | SuccessOf<D["responses"][number]>
  | RefusalOf<D>;
