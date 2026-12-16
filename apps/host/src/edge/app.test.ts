import { expect, test } from "bun:test";
import { ArtifactId } from "@bricole/protocol";
import { noAppsDomain } from "../domain/origins";
import { app, keepsCachePolicy, originOfHost } from "./app";

const id = "abcdefghijklmnopqrstuvwxyz";
const artifact = ArtifactId.parse(`art_${id}`);

const appOrigin = { kind: "artifact", artifact } as const;
const hostOnly = { kind: "host" } as const;

test("an app origin is art-<26> under APPS_DOMAIN, the ID with _ written as -", () => {
  expect(originOfHost(`art-${id}.localhost:8787`, "localhost:8787")).toEqual(appOrigin);
  expect(originOfHost(`ART-${id.toUpperCase()}.LOCALHOST:8787`, "localhost:8787")).toEqual(
    appOrigin,
  );
});

test("the host's own origin or a foreign name is the host", () => {
  expect(originOfHost("localhost:8787", "localhost:8787")).toEqual(hostOnly);
  expect(originOfHost(`art-${id}.localhost:8788`, "localhost:8787")).toEqual(hostOnly);
  expect(originOfHost(`art_${id}.localhost:8787`, "localhost:8787")).toEqual(hostOnly);
  expect(originOfHost(`x.art-${id}.localhost:8787`, "localhost:8787")).toEqual(hostOnly);
  expect(originOfHost(null, "localhost:8787")).toEqual(hostOnly);
});

test("without APPS_DOMAIN, absent or empty, an artifact's origin is a configuration error", () => {
  for (const configured of [undefined, ""]) {
    expect(originOfHost(`art-${id}.localhost:8787`, configured)).toEqual({ kind: "unconfigured" });
    expect(originOfHost(`art-${id}.apps.example`, configured)).toEqual({ kind: "unconfigured" });
    // A single-label app host with a port: the port is not part of the artifact's label.
    expect(originOfHost(`art-${id}:8787`, configured)).toEqual({ kind: "unconfigured" });
    expect(originOfHost(`ART-${id.toUpperCase()}:443`, configured)).toEqual({
      kind: "unconfigured",
    });
    expect(originOfHost(`art-${id}`, configured)).toEqual({ kind: "unconfigured" });
    expect(originOfHost("[::1]:8787", configured)).toEqual(hostOnly);
    // The host's own pages still answer, so the shell can say what is wrong.
    expect(originOfHost("localhost:8787", configured)).toEqual(hostOnly);
    expect(originOfHost(null, configured)).toEqual(hostOnly);
  }
});

test("the dispatcher answers that configuration error itself, before any route runs", async () => {
  for (const env of [{}, { APPS_DOMAIN: "" }])
    for (const host of [`art-${id}.localhost:8801`, `art-${id}:8801`]) {
      const request = new Request(`https://${host}/report`, { headers: { Host: host } });
      const answer = await app.fetch(request, env as Env, {} as ExecutionContext);
      expect(answer.status).toBe(503);
      expect(answer.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await answer.json()).toEqual({ error: "unavailable", message: noAppsDomain });
    }
});

const call = (host: string, path: string, LIMITS: string) =>
  app.fetch(
    new Request(`https://${host}${path}`, { headers: { Host: host } }),
    { APPS_DOMAIN: "localhost:8801", LIMITS } as Env,
    {} as ExecutionContext,
  );

test("an invalid LIMITS stops every origin with a 503 naming the key; a valid one is GET /api's", async () => {
  for (const LIMITS of ['{"publish":{"fileBytes":0}}', '{"publish":{"chunk":1}}', "{not json"])
    for (const host of ["localhost:8801", `art-${id}.localhost:8801`]) {
      const answer = await call(host, "/api", LIMITS);
      expect(answer.status).toBe(503);
      const body = (await answer.json()) as { error: string; message: string };
      expect(body.error).toBe("unavailable");
      expect(body.message).toContain(
        LIMITS.includes("fileBytes")
          ? "LIMITS.publish.fileBytes must be a whole number of bytes, at least 1"
          : LIMITS.includes("chunk")
            ? "LIMITS.publish.chunk is not a publish limit"
            : "LIMITS is not JSON",
      );
    }
  const answer = await call("localhost:8801", "/api", '{"publish":{"fileBytes":1048576}}');
  expect(answer.status).toBe(200);
  const api = (await answer.json()) as { limits: { publish: Record<string, number> } };
  expect(api.limits.publish).toMatchObject({ fileBytes: 1048576, inlineBytes: 4 * 1024 * 1024 });
});

test("a website alias that starts like a generated label is still the website without APPS_DOMAIN", () => {
  const site = { kind: "website", artifact } as const;
  for (const name of ["view-shop.example.org", "site-shop.example.org"])
    expect(originOfHost(name, undefined, undefined, { [name]: artifact })).toEqual(site);
  expect(originOfHost(`view-${id}.localhost:8787`, undefined)).toEqual({ kind: "unconfigured" });
});

test("an exact website hostname serves the artifact while the management host stays private", () => {
  const site = { kind: "website", artifact } as const;
  const pick = (host: string) =>
    originOfHost(host, "apps.example", "manage.example", {
      "example.org": artifact,
      "manage.example": artifact,
    });
  expect(pick(`site-${id}.apps.example`)).toEqual(site);
  expect(pick("example.org")).toEqual(site);
  expect(pick("manage.example")).toEqual(hostOnly);
  expect(pick(`art-${id}.apps.example`)).toEqual(appOrigin);
  expect(pick(`view-${id}.apps.example`)).toEqual({ kind: "visitor", artifact });
  expect(pick("example.org.evil.example")).toEqual({ kind: "unknown" });
  expect(pick("www.example.org")).toEqual({ kind: "unknown" });
});

test("only a successful preview read keeps its own cache policy; everything else is no-store", () => {
  const preview = `/api/artifacts/${id}/preview`;
  expect(keepsCachePolicy(preview, 200)).toBe(true);
  expect(keepsCachePolicy(preview, 404)).toBe(false);
  expect(keepsCachePolicy(preview, 304)).toBe(false);
  expect(keepsCachePolicy(`/api/artifacts/${id}`, 200)).toBe(false);
  expect(keepsCachePolicy(`/api/artifacts/${id}/preview/x`, 200)).toBe(false);
  expect(keepsCachePolicy(`/a/${id}/preview`, 200)).toBe(false);
  expect(keepsCachePolicy("/api/artifacts", 200)).toBe(false);
});

const individuals = (host: string) =>
  originOfHost(host, "bricole.app", "app.bricole.app", {}, "-app");
const legacy = (host: string) => originOfHost(host, "bricole.app", "pew.bricole.app");

test("an installation recognizes only its own generated private and public origins", () => {
  const privateHost = `art-${id}-app.bricole.app`;
  const publicHost = `site-${id}-app.bricole.app`;
  expect(individuals(privateHost)).toEqual(appOrigin);
  expect(individuals(publicHost)).toEqual({ kind: "website", artifact });
  expect(individuals("app.bricole.app")).toEqual(hostOnly);
  for (const host of [
    `art-${id}.bricole.app`,
    `site-${id}.bricole.app`,
    "other-app.bricole.app",
    "pew.bricole.app",
    "bricole.app",
  ])
    expect(individuals(host)).toEqual({ kind: "unknown" });
  for (const host of [privateHost, publicHost, "app.bricole.app"])
    expect(legacy(host)).toEqual({ kind: "unknown" });
});
