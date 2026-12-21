import { expect, test } from "bun:test";
import { resolveHost } from "./resolve";
import type { Host, HostKey } from "./registry-store";

const record: Host = {
  id: "b".repeat(24),
  slug: "river",
  ownerSubject: "river-owner",
  ownerIssuer: "https://team.cloudflareaccess.com",
  externalId: "river-customer",
  status: "active",
};
const deployment = (lookup: (key: HostKey) => Host | undefined): Env =>
  ({
    MANAGED_DOMAIN: "hosts.example",
    HOST_DOMAIN: "control.hosts.example",
    APPS_DOMAIN: "apps.example",
    HOST_REGISTRY: { idFromName: () => "registry", get: () => ({ lookup }) },
    SIGN_IN_PROVIDER: "access",
    ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com",
    ACCESS_AUD: "test",
    OAUTH_KV: { get() {}, getWithMetadata() {} },
    DEV_SIGNIN: "1",
    CREATORS: "creator@example.org",
    SETUP_CODE: "x".repeat(32),
    CLOUDFLARE_ANALYTICS_TOKEN: "unavailable",
    PUBLIC_WEBSITE_HOSTS: { "alias.example": "art_" + "a".repeat(26) },
  }) as unknown as Env;

const artifact = "a".repeat(26);
const request = (name: string) =>
  new Request("https://" + name + "/healthz", {
    headers: { "X-Forwarded-Host": "river.hosts.example" },
  });

test("a static deployment needs no registry and passes its exact environment through", async () => {
  const env = { HOST_DOMAIN: "station.example" } as Env;
  expect(await resolveHost(request("station.example"), env)).toBe(env);
});

test("incomplete or contradictory managed settings never reach the static router", async () => {
  const env = deployment(() => record);
  for (const overrides of [
    { HOST_REGISTRY: undefined },
    { MANAGED_DOMAIN: undefined },
    { MANAGED_DOMAIN: "" },
    { HOST_DOMAIN: "elsewhere.example" },
    { MANAGED_HOST_ID: record.id },
    { SIGN_IN_PROVIDER: "email" },
    { ACCESS_AUD: "" },
    { IDENTITY: {} },
    { APPS_DOMAIN: "hosts.example" },
    { APPS_DOMAIN: "apps.hosts.example" },
  ]) {
    const broken = Object.assign({}, env, overrides);
    expect(await resolveHost(request("river.hosts.example"), broken)).toMatchObject({
      status: 503,
    });
  }
});

test("the exact control origin and unknown names cannot fall through to personal hosts", async () => {
  let count = 0;
  const env = deployment(() => {
    count++;
    return undefined;
  });
  expect(await resolveHost(request(env.HOST_DOMAIN), env)).toMatchObject({ status: 200 });
  for (const name of [
    "hosts.example",
    "apps.example",
    "x.river.hosts.example",
    "river.hosts.example.evil.example",
    "alias.example",
    "art-" + artifact + ".apps.example",
    "art-x-" + record.id + ".apps.example",
    "site-" + artifact + "-" + record.id + ".apps.example.evil.example",
  ])
    expect(await resolveHost(request(name), env)).toMatchObject({ status: 404 });
  expect(await resolveHost(new Request("http://river.hosts.example/"), env)).toMatchObject({
    status: 404,
  });
  expect(count).toBe(0);
  expect(await resolveHost(request("missing.hosts.example"), env)).toMatchObject({ status: 404 });
  expect(count).toBe(1);
});

test("personal and generated origins recheck the same host without changing the shared bindings", async () => {
  let status: Host["status"] = "active";
  const asked: HostKey[] = [];
  const env = deployment((key) => {
    asked.push(key);
    return { ...record, status };
  });
  for (const name of [
    "river.hosts.example",
    ...["art", "view", "site"].map(
      (prefix) => prefix + "-" + artifact + "-" + record.id + ".apps.example",
    ),
  ]) {
    status = "active";
    const host = await resolveHost(request(name), env);
    expect(host).toMatchObject({
      HOST_DOMAIN: "river.hosts.example",
      MANAGED_HOST_ID: record.id,
      MANAGED_OWNER_SUBJECT: record.ownerSubject,
      APPS_LABEL_SUFFIX: "-" + record.id,
      CREATORS: "",
      DEV_SIGNIN: "",
      SETUP_CODE: "",
      CLOUDFLARE_ANALYTICS_TOKEN: "",
    });
    if (host instanceof Response) throw new Error("host not resolved");
    expect(host.OAUTH_KV).not.toBe(env.OAUTH_KV);
    expect(host.PUBLIC_WEBSITE_HOSTS).toEqual({});
    status = "suspended";
    expect(await resolveHost(request(name), env)).toMatchObject({ status: 404 });
    expect(asked.at(-1)).toEqual(
      name.startsWith("river.") ? { slug: record.slug } : { id: record.id },
    );
  }
  expect(asked).toHaveLength(8);
  expect(env.HOST_DOMAIN).toBe("control.hosts.example");
  expect(env.MANAGED_HOST_ID).toBeUndefined();
});

test("unavailable and inconsistent registry answers fail closed", async () => {
  const req = request("missing.hosts.example");
  expect(
    await resolveHost(
      req,
      deployment(() => record),
    ),
  ).toMatchObject({ status: 503 });
  expect(
    await resolveHost(
      req,
      deployment(() => {
        throw new Error("offline");
      }),
    ),
  ).toMatchObject({ status: 503 });
});
