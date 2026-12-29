import { describe, expect, test } from "bun:test";
import { ArtifactRevision } from "../artifact";
import { errorRegistry, errorStatus, type ErrorCode } from "../errors";
import { metaKeys } from "../constants";
import { Digest, Revision } from "../ids";
import { scopeFor } from "../primitives";
import type { AnswerOf, OperationDefinition, OperationInput } from "./definition";
import { hostScopeFor } from "./host-actions";
import { LinkPassword, operation, operations } from "./index";
import {
  apiEntry,
  decodeBase64,
  discoveryEntry,
  encodeBase64,
  mcpArgumentNames,
  mcpTool,
  splitArguments,
  summaryLine,
  toMcpResult,
} from "./render";

// One test over every definition: the rules a reviewer would otherwise hold.

const all: readonly OperationDefinition[] = operations;
const artifact = `art_${"a".repeat(26)}`;

describe.each(all.map((definition) => [definition.name, definition] as const))(
  "%s",
  (_, definition) => {
    test("uses each MCP argument name once", () => {
      const names = mcpArgumentNames(definition);
      expect(names).toEqual([...new Set(names)]);
    });

    test("carries the scope its gate's action needs", () => {
      const { gate } = definition;
      const expected =
        gate.kind === "public"
          ? null
          : gate.kind === "host"
            ? hostScopeFor(gate.action)
            : scopeFor(gate.action);
      expect(definition.scope).toBe(expected);
    });

    test("answers only codes the registry defines, and can always say unavailable", () => {
      for (const code of definition.errors) expect(Object.keys(errorRegistry)).toContain(code);
      expect(definition.errors).toContain("unavailable");
      expect(new Set(definition.errors).size).toBe(definition.errors.length);
    });

    test("names every path parameter in its route", () => {
      const named = [...definition.http.path.matchAll(/\{([a-z]+)\}/g)].map((match) => match[1]);
      expect(named.toSorted()).toEqual(Object.keys(definition.input.path?.shape ?? {}).toSorted());
    });

    test("generates a GET /api entry and a discovery entry with the artifact in its path", () => {
      expect(apiEntry(definition).description).toBe(definition.description);
      expect(discoveryEntry(definition, artifact).path).not.toContain("{artifact}");
    });

    test("has a tool unless it is HTTP's alone: describe, and the raw parts of a large file", () => {
      expect(definition.tool === null).toBe(
        definition.name === "describe" || definition.name === "uploadBlobPart",
      );
      if (definition.tool !== null) {
        const tool = mcpTool({ ...definition, tool: definition.tool });
        expect(tool.inputSchema["type"]).toBe("object");
        expect(tool.inputSchema.additionalProperties).toBe(false);
        for (const property of Object.values(tool.inputSchema.properties))
          expect(property).toMatchObject({ description: expect.stringMatching(/\S/) });
        expect(tool.description.length).toBeLessThanOrEqual(1024);
        expect(Object.keys(tool.inputSchema["properties"] ?? {})).toEqual(
          mcpArgumentNames(definition),
        );
      }
    });

    test("opens with one whole phrase of at most 120 characters, the line a listing shows", () => {
      const line = summaryLine(definition);
      expect(line.trim().length).toBeGreaterThan(0);
      expect(line.length).toBeLessThanOrEqual(120);
      // A line cut inside a bracket or a quote stopped mid-phrase.
      for (const [open, close] of [
        ["(", ")"],
        ["{", "}"],
        ["[", "]"],
      ] as const)
        expect(line.split(open).length).toBe(line.split(close).length);
      expect(line.split('"').length % 2).toBe(1);
    });

    test("states its successes' statuses once each", () => {
      const statuses = definition.responses.map((success) => success.status);
      expect(new Set(statuses).size).toBe(statuses.length);
      for (const success of definition.responses)
        if (success.body.kind === "empty") expect(success.status).toBe(204);
    });
  },
);

test("tool names and operation names are unique, and the list has all fifty-nine", () => {
  expect(all).toHaveLength(59);
  expect(new Set(all.map((d) => d.name)).size).toBe(59);
  const tools = all.flatMap((d) => (d.tool === null ? [] : [d.tool]));
  const spellings = [...tools, ...all.flatMap((d) => d.legacyTool ?? [])];
  expect(new Set(spellings).size).toBe(spellings.length);
});

test("list_artifacts advertises the property filter grammar and limit", () => {
  const tool = mcpTool(operation("listArtifacts"));
  expect(tool.inputSchema.properties["property"]).toMatchObject({
    type: "array",
    maxItems: 20,
    items: {
      type: "string",
      pattern: "^(?:![a-z][a-z0-9-]{0,39}|[a-z][a-z0-9-]{0,39}(?:=.+)?)$",
    },
  });
});

test("a listing line ends at the first full stop or colon followed by space, and leaves it out", () => {
  expect(summaryLine("Read rows. More.")).toBe("Read rows");
  expect(summaryLine("List what it has: rows.")).toBe("List what it has");
  expect(summaryLine("Read listing.property under sha256:abc, then stop")).toBe(
    "Read listing.property under sha256:abc, then stop",
  );
  expect(summaryLine("Ends at the end.")).toBe("Ends at the end");
});

test("MCP tools/list and GET /api serve the link password as writeOnly on the argument itself", () => {
  for (const name of ["setShareLink", "setLinkPassword"] as const) {
    const definition = operation(name);
    expect(mcpTool(definition).inputSchema.properties["password"]).toMatchObject({
      writeOnly: true,
    });
    expect(apiEntry(definition).input?.["properties"]).toMatchObject({
      password: { writeOnly: true },
    });
  }
  expect(LinkPassword.safeParse("short").success).toBe(false);
});

test("routes are unique by method and path", () => {
  const routes = all.map((d) => `${d.http.method} ${d.http.path}`);
  expect(new Set(routes).size).toBe(routes.length);
});

// The 200/201/204 mapping to MCP, run over the definitions that answer each.
describe("every success maps to MCP the same way", () => {
  const uploadBlob = operation("uploadBlob");
  const digest = `sha256:${"0b".repeat(32)}`;

  test("a JSON body is structuredContent and the same JSON as text, with the status in _meta", () => {
    for (const status of [201, 200] as const) {
      const answer: AnswerOf<typeof uploadBlob> = {
        ok: true,
        status,
        json: { digest: Digest.parse(digest), size: 3 },
      };
      const result = toMcpResult(answer, artifact);
      expect(result._meta[metaKeys.status]).toBe(status);
      expect(result.structuredContent).toEqual({ digest, size: 3 });
      expect(result.content).toEqual([{ type: "text", text: JSON.stringify({ digest, size: 3 }) }]);
      expect(result.isError).toBeUndefined();
    }
  });

  test("named headers travel in _meta", () => {
    const read = operation("read");
    const json = ArtifactRevision.parse({
      id: artifact,
      url: `http://localhost:8787/a/${artifact}`,
      revision: 4,
      title: "Week of Nov 23",
      createdAt: "2026-11-22T12:00:00.000Z",
      author: { id: `act_${"b".repeat(26)}`, label: "Sam Rivera", kind: "person" },
      manifest: { files: [] },
      manifestDigest: digest,
    });
    const result = toMcpResult<typeof read>(
      { ok: true, status: 200, json: { ...json, properties: {} }, headers: { ETag: '"r4"' } },
      artifact,
    );
    expect(result._meta[metaKeys.headers]).toEqual({ ETag: '"r4"' });
  });

  test("bytes are one embedded resource, with {digest, size, type} as structuredContent", () => {
    const readBlob = operation("readBlob");
    const bytes = new TextEncoder().encode("<p>hi</p>");
    const info = { digest: Digest.parse(digest), size: bytes.length, type: "text/html" };
    const result = toMcpResult<typeof readBlob>({ ok: true, status: 200, bytes, info }, artifact);
    expect(result.content).toEqual([
      {
        type: "resource",
        resource: {
          uri: `bricole://a/${artifact}/blobs/${digest}`,
          mimeType: "text/html",
          blob: btoa("<p>hi</p>"),
        },
      },
    ]);
    expect(result.structuredContent).toEqual({ ...info });
    expect(readBlob.responses.every((success) => success.body.kind === "bytes")).toBe(true);
  });

  test("an empty 204 is {} and Done.", () => {
    const removeGrant = operation("removeGrant");
    const result = toMcpResult<typeof removeGrant>({ ok: true, status: 204 }, artifact);
    expect(result).toEqual({
      content: [{ type: "text", text: "Done." }],
      structuredContent: {},
      _meta: { [metaKeys.status]: 204 },
    });
  });

  test("a refusal is isError with the sentence as text and the HTTP body as structuredContent", () => {
    const publish = operation("publish");
    const error = {
      error: "stale-revision",
      message: "Revision 3 is no longer current.",
      currentRevision: Revision.parse(4),
    } as const;
    const result = toMcpResult<typeof publish>({ ok: false, error }, artifact);
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: "text", text: error.message }]);
    expect(result.structuredContent).toEqual({ ...error });
    expect(result._meta[metaKeys.status]).toBe(409);
  });

  test("every status a definition declares is one of 200, 201 and 204", () => {
    for (const definition of all)
      for (const success of definition.responses) expect([200, 201, 204]).toContain(success.status);
  });
});

test("MCP arguments split back into the parts HTTP carries", () => {
  const publish = operation("publish");
  expect(
    splitArguments(publish, { artifact, manifest: { files: [] }, title: "T", expectedRevision: 3 }),
  ).toEqual({
    path: { artifact },
    query: {},
    body: { title: "T", manifest: { files: [] } },
    bytes: undefined,
    expected: 3,
  });
  const upload = operation("uploadBlob");
  expect(splitArguments(upload, { artifact, digest: "d", bytes: "eA==" }).bytes).toBe("eA==");
  expect(mcpArgumentNames(upload)).toEqual(["artifact", "digest", "bytes"]);
  expect(mcpArgumentNames(publish)).toContain("expectedRevision");
});

test("a tool's arguments travel whole as one MCP argument, even ones named like the path", () => {
  const call = operation("callTool");
  expect(mcpArgumentNames(call)).toEqual(["artifact", "name", "arguments"]);
  const args = { title: "Fictional row", artifact: "not the path's" };
  const split = splitArguments(call, { artifact, name: "save_items", arguments: args });
  expect(split.path).toEqual({ artifact, name: "save_items" });
  expect(split.body).toEqual(args);
  expect(call.input.body.parse(args)).toEqual(args);
});

test("base64 round-trips every length, as browsers encode it", () => {
  for (const text of ["", "x", "xy", "xyz", "<!doctype html>", "é🍎"]) {
    const bytes = new TextEncoder().encode(text);
    expect(encodeBase64(bytes)).toBe(Buffer.from(bytes).toString("base64"));
    expect(decodeBase64(encodeBase64(bytes))).toEqual(bytes);
  }
  expect(decodeBase64("not base64")).toBeUndefined();
});

test("each error code answers its registry status", () => {
  const codes: ErrorCode[] = [
    "unauthenticated",
    "not-found",
    "precondition-required",
    "unavailable",
  ];
  expect(codes.map(errorStatus)).toEqual([401, 404, 428, 503]);
});

test("a success's named headers are required of its handler", () => {
  const create = operation("createArtifact");
  const json = ArtifactRevision.parse({
    id: artifact,
    url: `http://localhost:8787/a/${artifact}`,
    revision: 1,
    title: "Week of Nov 23",
    createdAt: "2026-11-22T12:00:00.000Z",
    author: { id: `act_${"b".repeat(26)}`, label: "Sam Rivera", kind: "person" },
    manifest: { files: [] },
    manifestDigest: `sha256:${"0d".repeat(32)}`,
  });
  const whole: AnswerOf<typeof create> = {
    ok: true,
    status: 201,
    json,
    headers: { ETag: '"r1"', Location: `/api/artifacts/${artifact}` },
  };
  // @ts-expect-error a create's 201 names Location and ETag, so leaving them out is a type error
  const bare: AnswerOf<typeof create> = { ok: true, status: 201, json };
  expect(toMcpResult(whole, artifact)._meta[metaKeys.headers]).toEqual(
    whole.ok ? whole.headers : undefined,
  );
  expect(bare.ok).toBe(true);
});

test("readPreview takes any v, however long, so only the grant decides who is refused", () => {
  const query = operation("readPreview").input.query;
  expect(query.safeParse({ v: "x".repeat(10_000) }).success).toBe(true);
  expect(query.safeParse({}).success).toBe(true);
});

test("an argument that is the whole body is required when the body requires a field", () => {
  expect(mcpTool(operation("defineProperty")).inputSchema.required).toEqual(["key", "definition"]);
  // A tool's arguments are open, and a call with none sends no body.
  expect(mcpTool(operation("callTool")).inputSchema.required).toEqual(["artifact", "name"]);
  for (const definition of operations) {
    const { body, bodyArgument } = definition.input as OperationInput;
    if (bodyArgument === undefined || body === undefined || body === "bytes") continue;
    const required = mcpTool({ ...definition, tool: definition.tool ?? definition.name })
      .inputSchema.required;
    expect(required.includes(bodyArgument)).toBe(!body.safeParse({}).success);
  }
});

test("an MCP agent can release a base and create or publish on it, with no other credential", () => {
  // The shared-app loop runs end to end over /mcp as the signed-in person.
  expect(mcpTool(operation("setRelease")).inputSchema.required).toEqual([
    "artifact",
    "channel",
    "revision",
  ]);
  expect(mcpTool(operation("listReleases")).inputSchema.required).toEqual(["artifact"]);
  for (const name of ["createArtifact", "publish"] as const) {
    const manifest = mcpTool(operation(name)).inputSchema.properties["manifest"] as {
      properties: { base: { anyOf: { required: string[] }[] } };
    };
    expect(manifest.properties.base.anyOf.map((branch) => branch.required)).toEqual([
      ["artifact", "revision"],
      ["artifact", "channel"],
    ]);
  }
});

test("a create or publish naming a base the caller may not base on can answer not-found", () => {
  // A caller without artifact.base on the base hears not-found, as for any artifact.
  expect(operation("createArtifact").errors).toContain("not-found");
  expect(operation("publish").errors).toContain("not-found");
});
