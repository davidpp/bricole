import { expect, test } from "bun:test";
import { toolLabelSuffix } from "./registry";
import { resolveHost } from "./resolve";
import { originalId } from "./promotion";
import type { Host, HostKey, Original } from "./registry-store";

const record: Host = {
  id: "b".repeat(24),
  slug: "river",
  ownerSubject: "river-owner",
  ownerIssuer: "https://team.cloudflareaccess.com",
  externalId: "river-customer",
  status: "active",
};
const deployment = (lookup: (key: HostKey) => Host | Original | undefined): Env =>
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

test("a minute run limit is accepted only on a managed deployment", async () => {
  const limit = { MANAGED_APP_RUNS_PER_MINUTE: "0" };
  const env = Object.assign(
    deployment(() => record),
    limit,
  );
  expect(await resolveHost(request("river.hosts.example"), env)).not.toBeInstanceOf(Response);
  const single = { HOST_DOMAIN: "station.example", ...limit } as unknown as Env;
  expect(await resolveHost(request("station.example"), single)).toMatchObject({ status: 503 });
});

test("a static deployment needs no registry and passes its exact environment through", async () => {
  const env = { HOST_DOMAIN: "station.example" } as Env;
  expect(await resolveHost(request("station.example"), env)).toBe(env);
});

test("incomplete or contradictory managed settings never reach the static router", async () => {
  const env = deployment(() => record);
  for (const overrides of [
    { MANAGED_MONTHLY_QUOTA: "{}" },
    { MANAGED_MONTHLY_QUOTA: "broken" },
    { MANAGED_PUBLIC_WEBSITES: "" },
    { MANAGED_PUBLIC_WEBSITES: "off" },
    { MANAGED_PUBLIC_WEBSITES: false },
    { MANAGED_APP_RUNS_PER_MINUTE: "" },
    { MANAGED_APP_RUNS_PER_MINUTE: "null" },
    { MANAGED_APP_RUNS_PER_MINUTE: "-1" },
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

test("turning public websites off still resolves every workspace, and a static host refuses the setting", async () => {
  const off = { MANAGED_PUBLIC_WEBSITES: "false" };
  for (const name of [
    "river.hosts.example",
    "site-" + artifact + "-" + record.id + ".apps.example",
  ])
    expect(await resolveHost(request(name), { ...deployment(() => record), ...off })).toMatchObject(
      { MANAGED_HOST_ID: record.id, ...off },
    );
  for (const MANAGED_PUBLIC_WEBSITES of ["true", "false"]) {
    const env = { HOST_DOMAIN: "station.example", MANAGED_PUBLIC_WEBSITES } as Env;
    expect(await resolveHost(request("station.example"), env)).toMatchObject({ status: 503 });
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

test("Google and Access reservations never substitute for one another", async () => {
  const google = { ...record, ownerIssuer: "https://accounts.google.com" };
  const extra = { MANAGED_GOOGLE: "auth.hosts.example", GOOGLE_IDENTITY: {} };
  const googleEnv = Object.assign(
    deployment(() => google),
    extra,
  );
  const river = request("river.hosts.example");
  expect(await resolveHost(river, googleEnv)).toMatchObject({
    SIGN_IN_PROVIDER: "oidc",
    MANAGED_GOOGLE_HOST: true,
    MANAGED_HOST_ID: record.id,
  });
  expect(googleEnv.SIGN_IN_PROVIDER).toBe("access");
  expect(
    await resolveHost(
      river,
      Object.assign(
        deployment(() => record),
        extra,
      ),
    ),
  ).toMatchObject({ SIGN_IN_PROVIDER: "access" });
  expect(
    await resolveHost(
      river,
      deployment(() => google),
    ),
  ).toMatchObject({ status: 404 });
  for (const overrides of [
    { GOOGLE_IDENTITY: undefined },
    { MANAGED_GOOGLE: "elsewhere.example" },
    { MANAGED_GOOGLE_HOST: true },
    { MANAGED_SLUG_SUFFIX: "" },
  ]) {
    expect(await resolveHost(river, Object.assign({}, googleEnv, overrides))).toMatchObject({
      status: 503,
    });
  }
  const limited = Object.assign({}, googleEnv, { MANAGED_SLUG_SUFFIX: "-pilot" });
  expect(await resolveHost(river, limited)).toMatchObject({ status: 404 });
  expect(
    await resolveHost(request("art-" + artifact + "-" + record.id + ".apps.example"), limited),
  ).toMatchObject({ status: 404 });
});

test("the broker never takes over a previously reserved tenant origin", async () => {
  const auth = request("auth.hosts.example");
  const enabled = { MANAGED_GOOGLE: "auth.hosts.example", GOOGLE_IDENTITY: {} };
  expect(
    await resolveHost(
      auth,
      Object.assign(
        deployment(() => undefined),
        enabled,
      ),
    ),
  ).toMatchObject({ status: 200 });
  const conflict = Object.assign(
    deployment(() => ({ ...record, slug: "auth" })),
    enabled,
  );
  expect(await resolveHost(auth, conflict)).toMatchObject({ status: 503 });
  expect(
    await resolveHost(request("view-" + artifact + "-" + record.id + ".apps.example"), conflict),
  ).toMatchObject({ status: 404 });
});

test("control checks the Google origin before enabling it, even for a suspended reservation", async () => {
  const check = new Request("https://control.hosts.example/healthz?google");
  const available = await resolveHost(
    check,
    deployment(() => undefined),
  );
  expect(available).toBeInstanceOf(Response);
  if (available instanceof Response) {
    expect(available.headers.get("Cache-Control")).toBe("no-store");
    expect(await available.text()).toBe("auth available");
  }
  const occupied = deployment((key) => {
    expect(key).toEqual({ slug: "auth" });
    return { ...record, slug: "auth", status: "suspended" };
  });
  expect(await resolveHost(check, occupied)).toMatchObject({ status: 409 });
  expect(
    await resolveHost(
      check,
      deployment(() => {
        throw new Error("offline");
      }),
    ),
  ).toMatchObject({ status: 503 });
});

const promoted = {
  HOST_DOMAIN: "desk.original.example",
  APPS_DOMAIN: "original.example",
  APPS_LABEL_SUFFIX: "-desk",
  ACCESS_EMAIL_VERIFIED: "true",
  MANAGED_APPS_DOMAIN: "apps.example",
  MANAGED_ACCESS_TEAM_DOMAIN: "https://fiction.cloudflareaccess.com",
  MANAGED_ACCESS_AUD: "new-aud",
};
const tenant = { ...record, ownerIssuer: promoted.MANAGED_ACCESS_TEAM_DOMAIN };

test("promotion keeps the original origins, bindings and OAuth keys behind one suspension", async () => {
  let status: Host["status"] = "active";
  const env = Object.assign(
    deployment((key) => {
      if ("id" in key && key.id === originalId) return { id: originalId, status };
      return tenant;
    }),
    promoted,
  );
  expect(await resolveHost(request("control.hosts.example"), env)).toMatchObject({ status: 200 });
  for (const name of [
    env.HOST_DOMAIN,
    "alias.example",
    ...["art", "view", "site"].map((kind) => kind + "-" + artifact + "-desk.original.example"),
  ]) {
    status = "active";
    const active = await resolveHost(request(name), env);
    if (active instanceof Response) throw new Error("original not resolved");
    expect(active).toMatchObject({
      HOST_DOMAIN: env.HOST_DOMAIN,
      APPS_DOMAIN: env.APPS_DOMAIN,
      APPS_LABEL_SUFFIX: "-desk",
      MANAGED_HOST_ID: originalId,
      DEV_SIGNIN: "",
      SETUP_CODE: "",
      CREATORS: env.CREATORS,
      ACCESS_TEAM_DOMAIN: record.ownerIssuer,
      ACCESS_AUD: "test",
      ACCESS_EMAIL_VERIFIED: "true",
    });
    expect(active.MANAGED_OWNER_SUBJECT).toBeUndefined();
    expect(active.OAUTH_KV).not.toBe(env.OAUTH_KV);
    await expect(active.OAUTH_KV.list()).rejects.toThrow("Unsafe OAuth list prefix");
    expect(active.PUBLIC_WEBSITE_HOSTS).toBe(env.PUBLIC_WEBSITE_HOSTS);
    status = "suspended";
    expect(await resolveHost(request(name), env)).toMatchObject({ status: 404 });
  }
  for (const name of [
    "river.hosts.example",
    "view-" + artifact + "-" + tenant.id + ".apps.example",
  ]) {
    const active = await resolveHost(request(name), env);
    if (active instanceof Response) throw new Error("tenant not resolved");
    expect(active).toMatchObject({
      HOST_DOMAIN: "river.hosts.example",
      APPS_DOMAIN: "apps.example",
      APPS_LABEL_SUFFIX: "-" + tenant.id,
      MANAGED_HOST_ID: tenant.id,
      MANAGED_OWNER_SUBJECT: tenant.ownerSubject,
      SIGN_IN_PROVIDER: "access",
      ACCESS_TEAM_DOMAIN: tenant.ownerIssuer,
      ACCESS_AUD: "new-aud",
      ACCESS_EMAIL_VERIFIED: "",
      CREATORS: "",
      SETUP_CODE: "",
      DEV_SIGNIN: "",
    });
    expect(active.OAUTH_KV).not.toBe(env.OAUTH_KV);
    expect(active.PUBLIC_WEBSITE_HOSTS).toEqual({});
  }
  expect(env).toMatchObject(promoted);
});

test("the original service never signs in a tenant, including when it only sends mail", async () => {
  const IDENTITY = {};
  for (const SIGN_IN_PROVIDER of ["email", "oidc", "access"]) {
    const env = Object.assign(
      deployment((key) => ("id" in key ? { id: originalId, status: "active" } : tenant)),
      promoted,
      { SIGN_IN_PROVIDER, IDENTITY },
    );
    expect(await resolveHost(request(env.HOST_DOMAIN), env)).toMatchObject({
      SIGN_IN_PROVIDER,
      IDENTITY,
    });
    const managed = await resolveHost(request("river.hosts.example"), env);
    expect(managed).toMatchObject({ SIGN_IN_PROVIDER: "access", ACCESS_AUD: "new-aud" });
    expect(Reflect.get(managed, "IDENTITY")).toBeUndefined();
  }
});

test("a managed slug, guessed ID suffix or different authority never selects the original", async () => {
  const env = Object.assign(
    deployment(() => ({ id: originalId, status: "active" })),
    promoted,
  );
  for (const name of [
    "river.hosts.example",
    originalId + ".hosts.example",
    "desk.original.example:8443",
    "desk.original.example.evil.example",
    "original.example",
    "other.original.example",
    "art-" + artifact + ".original.example",
    "site-" + artifact + "-desk.apps.example",
    "view-" + artifact + "-" + originalId + ".apps.example",
    "view-" + artifact + "-" + tenant.id + ".original.example",
  ])
    expect(await resolveHost(request(name), env)).toMatchObject({ status: 404 });
  for (const row of [record, { ...tenant, id: originalId }]) {
    const bad = Object.assign(
      deployment(() => row),
      promoted,
    );
    expect(await resolveHost(request("river.hosts.example"), bad)).toMatchObject({ status: 404 });
    expect(await resolveHost(request(env.HOST_DOMAIN), bad)).toMatchObject({ status: 404 });
  }
});

test("a partial or conflicting promotion fails closed on both zones and control", async () => {
  const env = Object.assign(
    deployment(() => tenant),
    promoted,
  );
  for (const change of [
    { MANAGED_APPS_DOMAIN: undefined },
    { MANAGED_APPS_DOMAIN: "" },
    { MANAGED_ACCESS_AUD: "" },
    { MANAGED_ACCESS_TEAM_DOMAIN: undefined },
    { MANAGED_ACCESS_AUD: env.ACCESS_AUD },
    { MANAGED_APPS_DOMAIN: env.APPS_DOMAIN },
    { MANAGED_DOMAIN: "hosts.original.example" },
    { MANAGED_APPS_DOMAIN: "apps.hosts.example" },
    { PUBLIC_WEBSITE_HOSTS: { "river.hosts.example": "art_" + artifact } },
    { HOST_DOMAIN: "elsewhere.example" },
    { APPS_LABEL_SUFFIX: undefined },
    { SIGN_IN_PROVIDER: "unknown" },
    { SIGN_IN_PROVIDER: "email" },
    { SIGN_IN_PROVIDER: "oidc" },
    { ACCESS_TEAM_DOMAIN: "" },
    { IDENTITY: {}, MANAGED_GOOGLE: "auth.hosts.example", GOOGLE_IDENTITY: {} },
    { MANAGED_DOMAIN: undefined, HOST_REGISTRY: undefined },
  ]) {
    const bad = Object.assign({}, env, change);
    for (const name of [env.HOST_DOMAIN, "control.hosts.example", "river.hosts.example"])
      expect(await resolveHost(request(name), bad)).toMatchObject({ status: 503 });
  }
});

test("a later Google broker serves only managed reservations, not the original", async () => {
  const env = Object.assign(
    deployment((key) => {
      if ("id" in key) return { id: originalId, status: "active" };
      if (key.slug === "river") return { ...tenant, ownerIssuer: "https://accounts.google.com" };
      return undefined;
    }),
    promoted,
    { MANAGED_GOOGLE: "auth.hosts.example", GOOGLE_IDENTITY: {} },
  );
  expect(await resolveHost(request(env.HOST_DOMAIN), env)).toMatchObject({
    SIGN_IN_PROVIDER: "access",
    ACCESS_AUD: env.ACCESS_AUD,
  });
  expect(await resolveHost(request(env.MANAGED_GOOGLE), env)).toMatchObject({ status: 200 });
  expect(await resolveHost(request("river.hosts.example"), env)).toMatchObject({
    SIGN_IN_PROVIDER: "oidc",
    MANAGED_GOOGLE_HOST: true,
    MANAGED_HOST_ID: tenant.id,
  });
});

test("a shared zone never treats a generated label as a tenant slug, even on registry lookup", async () => {
  const seen: HostKey[] = [];
  const env = Object.assign(
    deployment((key) => {
      seen.push(key);
      return record;
    }),
    {
      APPS_DOMAIN: "hosts.example",
      MANAGED_TRUSTED_APPS: "true",
    },
  );
  for (const prefix of ["art-", "view-", "site-"]) {
    for (const label of ["river", artifact, artifact + "-" + originalId, "invalid-" + record.id])
      expect(await resolveHost(request(prefix + label + ".hosts.example"), env)).toMatchObject({
        status: 404,
      });
  }
  expect(seen).toEqual([]);
  for (const prefix of ["art-", "view-", "site-"]) {
    const name = prefix + artifact + "-" + record.id + ".hosts.example";
    expect(await resolveHost(request(name), env)).toMatchObject({
      MANAGED_HOST_ID: record.id,
      HOST_DOMAIN: "river.hosts.example",
    });
  }
  expect(seen).toEqual(Array.from({ length: 3 }, () => ({ id: record.id })));
  for (const changes of [
    { MANAGED_TRUSTED_APPS: "false" },
    { APPS_DOMAIN: "separate.example" },
    { APPS_DOMAIN: "sub.hosts.example" },
  ])
    expect(await resolveHost(request("river.hosts.example"), { ...env, ...changes })).toMatchObject(
      { status: 503 },
    );
});

test("a promoted single zone distinguishes original labels from tenant IDs and rejects conflicting bindings", async () => {
  const env = Object.assign(
    deployment((key) => {
      if ("id" in key && key.id === originalId) return { id: originalId, status: "active" };
      return { ...tenant, slug: "river-pilot" };
    }),
    promoted,
    {
      MANAGED_DOMAIN: promoted.APPS_DOMAIN,
      MANAGED_APPS_DOMAIN: promoted.APPS_DOMAIN,
      MANAGED_TRUSTED_APPS: "true",
      MANAGED_SLUG_SUFFIX: "-pilot",
      APPS_LABEL_SUFFIX: "",
    },
  );
  for (const prefix of ["art-", "site-", "view-"]) {
    for (const [suffix, id] of [
      ["", originalId],
      ["-" + tenant.id, tenant.id],
    ] as const)
      expect(
        await resolveHost(request(prefix + artifact + suffix + ".original.example"), env),
      ).toMatchObject({ MANAGED_HOST_ID: id });
  }
  const split = {
    ...env,
    MANAGED_APPS_DOMAIN: "separate.example",
    MANAGED_SLUG_SUFFIX: "-" + artifact,
  };
  expect(await resolveHost(request("art-" + artifact + ".original.example"), split)).toMatchObject({
    status: 503,
  });
  const { HOST_REGISTRY } = deployment(() => undefined);
  if (!HOST_REGISTRY) throw new Error("missing registry fixture");
  const missing = { ...env, HOST_REGISTRY };
  for (const label of [
    "river-pilot",
    "art-" + artifact + "-" + tenant.id,
    "art-" + artifact,
    "desk",
  ])
    expect(await resolveHost(request(label + ".original.example"), missing)).toMatchObject({
      status: 404,
    });
  expect(await resolveHost(request("river-pilot.original.example"), env)).toMatchObject({
    MANAGED_HOST_ID: tenant.id,
  });
  for (const overrides of [
    { APPS_LABEL_SUFFIX: "-desk" },
    { MANAGED_SLUG_SUFFIX: undefined },
    { HOST_DOMAIN: "auth.original.example" },
    { HOST_DOMAIN: "desk-pilot.original.example" },
    { MANAGED_TRUSTED_APPS: undefined },
  ])
    expect(
      await resolveHost(request("control.original.example"), Object.assign({}, env, overrides)),
    ).toMatchObject({ status: 503 });
});

test("a slug-labelled workspace has one origin per kind and no ID alias", async () => {
  const named = deployment(() => ({ ...record, originLabel: "slug" }));
  const legacy = deployment(() => record);
  for (const prefix of ["art", "site", "view"]) {
    const label = prefix + "-" + artifact + "-";
    const friendly = request(label + record.slug + ".apps.example");
    expect(await resolveHost(friendly, named)).toMatchObject({
      MANAGED_HOST_ID: record.id,
      APPS_LABEL_SUFFIX: "-river",
    });
    expect(await resolveHost(friendly, legacy)).toMatchObject({ status: 404 });
    expect(await resolveHost(request(label + record.id + ".apps.example"), named)).toMatchObject({
      status: 404,
    });
  }
});

test("tool dispatch recovers the one active origin from the verified object ID", async () => {
  const scoped = (answer: Host | undefined) => ({
    ...deployment((key) => {
      expect(key).toEqual({ id: record.id });
      return answer;
    }),
    MANAGED_HOST_ID: record.id,
    APPS_LABEL_SUFFIX: "-" + record.id,
  });
  expect(await toolLabelSuffix(scoped(record))).toBe("-" + record.id);
  expect(await toolLabelSuffix(scoped({ ...record, originLabel: "slug" }))).toBe("-river");
  expect(await toolLabelSuffix(scoped({ ...record, status: "suspended" }))).toBeUndefined();
  expect(await toolLabelSuffix(scoped({ ...record, id: "a".repeat(24) }))).toBeUndefined();
  expect(await toolLabelSuffix(scoped(undefined))).toBeUndefined();
});
