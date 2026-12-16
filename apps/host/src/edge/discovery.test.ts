import { expect, test } from "bun:test";
import { ActorId, ArtifactId, Revision } from "@bricole/protocol";
import { defaultLimits } from "@bricole/protocol/limits";
import host from "../../package.json" with { type: "json" };
import { roleActions } from "../domain/actions";
import { describeApi, discoveryAnswer, discoveryOverMcp } from "./discovery";

const artifact = {
  id: ArtifactId.parse(`art_${"a".repeat(26)}`),
  title: "Week of Nov 23",
  revision: Revision.parse(3),
};
const actor = ActorId.parse(`act_${"b".repeat(26)}`);

test("GET /api lists every definition, describe first", () => {
  const api = describeApi(defaultLimits);
  expect(api.operations).toHaveLength(56);
  expect(api.release).toBe(host.version);
  expect(api.operations[0]?.name).toBe("describe");
  expect(api.limits).toBe(defaultLimits);
  expect(api.operations.find((operation) => operation.name === "publish")?.scope).toBe(
    "bricole:write",
  );
});

test("a viewer discovers only what its actions allow, with the artifact in each path", () => {
  const answer = discoveryAnswer(
    {
      artifact,
      role: "viewer",
      actions: roleActions.viewer,
      bindings: [],
      shareLinkMode: "private",
    },
    actor,
  );
  expect(answer.operations.map((operation) => operation.name)).toEqual([
    "discover",
    "read",
    "readRevision",
    "readPreview",
    "listPeople",
    "listReleases",
    "listEvents",
    "callTool",
  ]);
  expect(answer.operations[1]?.path).toBe(`/api/artifacts/${artifact.id}`);
  expect(answer.events).toBeUndefined();
});

test("an operation that requires live appears, with the event stream, only where the head declares live", () => {
  const names = (bindings: readonly ("live" | "database")[]) =>
    discoveryAnswer(
      {
        artifact,
        role: "contributor",
        actions: roleActions.contributor,
        bindings,
        shareLinkMode: "private",
      },
      actor,
    ).operations.map((operation) => operation.name);
  expect(names(["database"])).not.toContain("publishEvent");
  expect(names(["live"])).toContain("publishEvent");
  const live = discoveryAnswer(
    {
      artifact,
      role: "contributor",
      actions: roleActions.contributor,
      bindings: ["live"],
      shareLinkMode: "private",
    },
    actor,
  );
  expect(live.events).toBe(`/a/${artifact.id}/events`);
});

test("an owner discovers every artifact operation; none of the host-wide ones", () => {
  const names = discoveryAnswer(
    {
      artifact,
      role: "owner",
      actions: roleActions.owner,
      bindings: ["live"],
      shareLinkMode: "private",
    },
    actor,
  ).operations.map((operation) => operation.name);
  expect(names).toHaveLength(30);
  for (const hostWide of ["describe", "listArtifacts", "createArtifact"])
    expect(names).not.toContain(hostWide);
});

test("over HTTP each operation carries its input; over MCP none does, and the artifact's tools keep theirs", () => {
  const http = {
    ...discoveryAnswer(
      {
        artifact,
        role: "owner",
        actions: roleActions.owner,
        bindings: ["live"],
        shareLinkMode: "private",
      },
      actor,
    ),
    tools: {
      mcp: `/a/${artifact.id}/mcp`,
      list: [
        {
          name: "read_beds",
          description: "The garden's beds.",
          inputSchema: { type: "object", properties: { cursor: { type: "string" } } },
        },
      ],
    },
  };
  for (const operation of http.operations) expect(operation).toHaveProperty("input");
  expect(http.operations.find((operation) => operation.name === "comment")?.input).toMatchObject({
    type: "object",
  });

  const mcp = discoveryOverMcp(http);
  expect(mcp.operations.map((operation) => operation.name)).toEqual(
    http.operations.map((operation) => operation.name),
  );
  for (const operation of mcp.operations) expect(operation).not.toHaveProperty("input");
  const [first] = http.operations;
  if (first === undefined) throw new Error("an owner discovers operations");
  const { input: _, ...kept } = first;
  expect(mcp.operations[0]).toEqual(kept);
  expect(Object.keys(kept).toSorted()).toEqual(["description", "method", "name", "path"]);
  expect(mcp.tools).toEqual(http.tools);
  expect(mcp.events).toBe(http.events);
  expect({ ...mcp, operations: [] }).toEqual({ ...http, operations: [] });
});
