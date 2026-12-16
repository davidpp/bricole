import { expect, test } from "bun:test";
import { ArtifactId } from "@bricole/protocol";
import {
  appsDomainOf,
  artifactOfHostname,
  artifactOrigin,
  websiteOrigin,
  hostOrigin,
  viewOrigin,
  visitedOfHostname,
} from "./origins";

const id = ArtifactId.parse(`art_${"a".repeat(26)}`);

test("an artifact's origin is its ID with - for _, on the request's scheme, and reads back", () => {
  const origin = artifactOrigin("http:", "localhost:8794", id);
  expect(origin).toBe(`http://art-${"a".repeat(26)}.localhost:8794`);
  expect(artifactOfHostname(new URL(origin).hostname)).toBe(id);
  expect(websiteOrigin("http:", "localhost:8794", id)).toBe(
    `http://site-${"a".repeat(26)}.localhost:8794`,
  );
  expect(artifactOrigin("https:", "localhost:8794", id)).toStartWith("https://art-");
  expect(hostOrigin("https:", "localhost:8794")).toBe("https://localhost:8794");
  expect(hostOrigin("https:", "localhost:8794", "")).toBe("https://localhost:8794");
  expect(hostOrigin("https:", "bricole.app", "pew.bricole.app")).toBe("https://pew.bricole.app");
});

test("a visitor's origin is its own label, apart from the members' origin", () => {
  const origin = viewOrigin("https:", "apps.example", id, "-pew");
  expect(origin).toBe(`https://view-${"a".repeat(26)}-pew.apps.example`);
  const hostname = new URL(origin).hostname;
  expect(visitedOfHostname(hostname, "-pew")).toBe(id);
  expect(artifactOfHostname(hostname, "-pew")).toBeUndefined();
  expect(visitedOfHostname(new URL(artifactOrigin("https:", "apps.example", id)).hostname)).toBe(
    undefined,
  );
});

test("a label that is not an artifact's names none", () => {
  expect(artifactOfHostname("localhost")).toBeUndefined();
  expect(artifactOfHostname(`art-${"a".repeat(25)}.localhost`)).toBeUndefined();
  expect(artifactOfHostname(`xrt-${"a".repeat(26)}.localhost`)).toBeUndefined();
});

test("APPS_DOMAIN absent and APPS_DOMAIN empty are both unset", () => {
  expect(appsDomainOf(undefined)).toBeUndefined();
  expect(appsDomainOf("")).toBeUndefined();
  expect(appsDomainOf("localhost:8801")).toBe("localhost:8801");
});
