import { z } from "zod";
import { ActorId, ArtifactId, Digest, Revision } from "./ids";
import { policy, type Limits } from "./limits";
import { Role, Scope } from "./primitives";

// The shapes discovery answers. Their entries are generated from the operation definitions
// (operations/render.ts), so no description is written twice.

const JsonSchema = z.record(z.string(), z.unknown());

/** One operation the caller may call on this artifact: enough to call it with no other document. */
export const OperationDescription = z.object({
  name: z.string(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().startsWith("/"),
  description: z.string(),
  /**
   * The JSON Schema of the request body, or null when it takes none. Absent over MCP for an
   * operation with a tool, whose inputs the client already holds from tools/list.
   */
  input: JsonSchema.nullable().optional(),
});
export type OperationDescription = z.infer<typeof OperationDescription>;

/** GET /api/artifacts/{id}/operations, and GET /a/{id} for a client that does not ask for HTML. */
export const Discovery = z.object({
  /** `revision` is the head: an agent polls it to notice a publish. */
  artifact: z.object({ id: ArtifactId, title: z.string(), revision: Revision }),
  actor: ActorId,
  /** The caller's current role, so an agent knows why an operation is absent. */
  role: Role,
  operations: z.array(OperationDescription),
  /** Present when the head declares mcp. `http` only for a pat_ caller, the one credential it takes. */
  tools: z
    .object({
      mcp: z.string(),
      http: z.string().optional(),
      list: z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          inputSchema: JsonSchema,
          /** Other artifacts' pages may call it as their viewer. */
          pages: z.literal(true).optional(),
          /** The tool's own `_meta` outside `bricole/`, as its app sent it. */
          meta: z.record(z.string(), z.unknown()).optional(),
        }),
      ),
    })
    .optional(),
  /** Present only when the head declares live. */
  events: z.string().optional(),
  /**
   * The skill file the head's manifest names, its base's for an instance: read it
   * from the artifact's own MCP surface, or as the asset at `path`.
   */
  skill: z.object({ path: z.string(), digest: Digest, size: z.number().int().min(0) }).optional(),
});
export type Discovery = z.infer<typeof Discovery>;

/** One platform operation as GET /api lists it, for any caller, before an artifact is named. */
export const ApiOperation = z.object({
  name: z.string(),
  tool: z.string().nullable(),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  path: z.string().startsWith("/"),
  /** Who may call it: the action it needs on its artifact, or what else gates it. */
  gate: z.string(),
  scope: Scope.nullable(),
  requires: z.string().optional(),
  description: z.string(),
  input: JsonSchema.nullable(),
});
export type ApiOperation = z.infer<typeof ApiOperation>;

/** The host's effective policy limits, grouped and named as in `policy`, each a whole number in its unit. */
export const ApiLimits: z.ZodType<Limits> = z.object(
  Object.fromEntries(
    Object.entries(policy).map(([group, keys]) => [
      group,
      z.object(Object.fromEntries(Object.keys(keys).map((key) => [key, z.number().int()]))),
    ]),
  ) as { [G in keyof Limits]: z.ZodObject<{ [K in keyof Limits[G]]: z.ZodNumber }> },
);

/** GET /api: the unauthenticated entry point. */
export const ApiDescription = z.object({
  name: z.literal("Bricole"),
  /** The host release this Worker was built from, X.Y.Z, the version its host-v tag names. */
  release: z.string(),
  authentication: z.object({ agents: z.string(), browsers: z.string() }),
  mcp: z.string(),
  discovery: z.string(),
  /**
   * The limits this host enforces: an operation's description names a key, such as
   * publish.fileBytes, and this answers its value.
   */
  limits: ApiLimits,
  operations: z.array(ApiOperation),
});
export type ApiDescription = z.infer<typeof ApiDescription>;
