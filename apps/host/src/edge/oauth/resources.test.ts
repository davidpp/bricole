import { expect, test } from "bun:test";
import { ArtifactId } from "@bricole/protocol";
import { clientName } from "./clients";
import {
  apiResource,
  artifactResource,
  authoringResource,
  knownScopes,
  resourceMetadataUrl,
  resourceOf,
} from "./resources";

// Which resource a URL names decides the audience a token must carry at each MCP route, and which
// authorization server a request builds.

const origin = "https://pew.example.com";
const x = ArtifactId.parse("art_aaaaaaaaaaaaaaaaaaaaaaaaaa");
const y = ArtifactId.parse("art_bbbbbbbbbbbbbbbbbbbbbbbbbb");

test("the authoring server, the HTTP API and each artifact's server are distinct resources", () => {
  expect(authoringResource(origin)).toBe("https://pew.example.com/mcp");
  expect(apiResource(origin)).toBe("https://pew.example.com/api");
  expect(resourceOf(origin, `${origin}/mcp`)).toEqual({ kind: "authoring", url: `${origin}/mcp` });
  expect(resourceOf(origin, `${origin}/api`)).toEqual({ kind: "api", url: `${origin}/api` });
  expect(resourceOf(origin, `${origin}/a/${x}/mcp`)).toEqual({
    kind: "artifact",
    url: `${origin}/a/${x}/mcp`,
    artifact: x,
  });
  expect(resourceOf(origin, `${origin}/a/${x}/mcp`)?.url).not.toBe(
    resourceOf(origin, `${origin}/a/${y}/mcp`)?.url,
  );
});

test("anything else names no resource: another origin, a malformed ID, a near miss", () => {
  for (const value of [
    undefined,
    "https://other.example.com/mcp",
    `${origin}/mcp/`,
    `${origin}/api/`,
    `${origin}/api?x`,
    `${origin}/api/artifacts`,
    `${origin}/API`,
    "https://other.example.com/api",
    `http://pew.example.com/api`,
    `${origin}/a/${x}/mcp/extra`,
    `${origin}/a/${x}/tools/read`,
    `${origin}/a/art_short/mcp`,
    `${origin}/a/ART_AAAAAAAAAAAAAAAAAAAAAAAAAA/mcp`,
    `${origin}/a/${x}/../${y}/mcp`,
    `http://pew.example.com/mcp`,
  ])
    expect(resourceOf(origin, value)).toBeUndefined();
});

test("each resource's metadata is at RFC 9728's path form", () => {
  expect(resourceMetadataUrl(origin, authoringResource(origin))).toBe(
    `${origin}/.well-known/oauth-protected-resource/mcp`,
  );
  expect(resourceMetadataUrl(origin, artifactResource(origin, x))).toBe(
    `${origin}/.well-known/oauth-protected-resource/a/${x}/mcp`,
  );
});

test("a token's scopes count only when Bricole knows them", () => {
  expect(knownScopes(["bricole:read", "offline_access", "bricole:share", "admin"])).toEqual([
    "bricole:read",
    "bricole:share",
  ]);
});

const cli = "cli0client0id0x";

test("a recognised client is named by product; any other by the domain that published it", () => {
  expect(
    clientName(
      "https://claude.ai/oauth/claude-code-client-metadata",
      "claude.ai",
      "Claude Code",
      cli,
    ),
  ).toEqual({ kind: "product", label: "Claude Code" });
  // Any domain can call itself Claude Code; only the exact document URL earns the label.
  expect(
    clientName("https://example.com/claude-code.json", "example.com", "Claude Code", cli),
  ).toEqual({
    kind: "domain",
    domain: "example.com",
    selfDeclared: "Claude Code",
  });
});

test("the host's own CLI client is named by product, and only by its recorded ID", () => {
  expect(clientName(cli, undefined, "Bricole CLI", cli)).toEqual({
    kind: "product",
    label: "Bricole CLI",
  });
  // Before the host created its client, or for another domainless ID, the name it gives counts for nothing.
  expect(clientName(cli, undefined, "Bricole CLI", undefined)).toEqual({
    kind: "domain",
    domain: cli,
    selfDeclared: "Bricole CLI",
  });
  expect(clientName("another0client0x", undefined, "Bricole CLI", cli)).toEqual({
    kind: "domain",
    domain: "another0client0x",
    selfDeclared: "Bricole CLI",
  });
});

test("ZACT is named only at its exact document address", () => {
  const domain = "zact-oauth.pages.dev";
  expect(clientName(`https://${domain}/client.json`, domain, "zact", undefined)).toEqual({
    kind: "product",
    label: "ZACT",
  });
  for (const [id, host] of [
    [`https://${domain}/other.json`, domain],
    ["https://preview.zact-oauth.pages.dev/client.json", "preview.zact-oauth.pages.dev"],
  ] as const)
    expect(clientName(id, host, "ZACT", undefined)).toEqual({
      kind: "domain",
      domain: host,
      selfDeclared: "ZACT",
    });
});
