import { z } from "zod";
import { ArtifactId } from "../ids";
import {
  ArtifactProperties,
  PropertyChange,
  PropertyDefinition,
  PropertyKey,
  PropertyList,
} from "../properties";
import { define } from "./definition";
const errors = [
  "unauthenticated",
  "insufficient_scope",
  "forbidden",
  "invalid-request",
  "unavailable",
] as const;
export const listProperties = define({
  name: "listProperties",
  tool: "list_properties",
  gate: { kind: "rows", action: "artifact.read" },
  scope: "bricole:read",
  http: { method: "GET", path: "/api/properties" },
  input: {},
  responses: [
    {
      when: "definitions and visible usage",
      status: 200,
      body: {
        kind: "json",
        schema: PropertyList,
      },
    },
  ],
  errors,
  description:
    "List all property definitions and up to 100 values in use per open key, most used first, from artifacts you can read.",
});
export const defineProperty = define({
  name: "defineProperty",
  tool: "define_property",
  gate: { kind: "host", action: "properties.define" },
  scope: null,
  http: { method: "PUT", path: "/api/properties/{key}" },
  input: {
    path: z.object({ key: PropertyKey }),
    body: PropertyDefinition,
    bodyArgument: "definition",
  },
  responses: [
    { when: "stored definition", status: 200, body: { kind: "json", schema: PropertyDefinition } },
  ],
  errors: [...errors, "csrf", "property-conflict"],
  description:
    "Create or update the whole property definition. Keep existing option IDs and open/closed kind; cardinality may only widen. Disable rather than remove.",
});
export const setProperty = define({
  name: "setProperty",
  tool: "set_artifact_property",
  legacyTool: "set_property",
  gate: { kind: "artifact", action: "properties.write" },
  scope: "bricole:write",
  http: { method: "PATCH", path: "/api/artifacts/{artifact}/properties/{key}" },
  input: { path: z.object({ artifact: ArtifactId, key: PropertyKey }), body: PropertyChange },
  responses: [
    {
      when: "current properties",
      status: 200,
      body: { kind: "json", schema: z.object({ properties: ArtifactProperties }) },
    },
  ],
  errors: [...errors, "csrf", "not-found"],
  description:
    "Add and remove values of a defined key. Read list_properties first; reuse existing values. A one key replaces its value on add.",
});
