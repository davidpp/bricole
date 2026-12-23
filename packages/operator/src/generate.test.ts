import { expect, test } from "bun:test";
import { join } from "node:path";
import { secretNeeds } from "./providers";
import { parseConfig } from "./config";
import {
  assertNoSecretVars,
  generateHost,
  generateIdentity,
  relocate,
  type Wrangler,
} from "./generate";

const root = join(import.meta.dir, "..", "..", "..");
const read = async (path: string) =>
  Bun.JSONC.parse(await Bun.file(join(root, path)).text()) as Wrangler;
const host = await read("apps/host/wrangler.jsonc");
const identity = await read("apps/identity/wrangler.jsonc");
const example = await Bun.file(join(root, "packages/operator/bricole.example.jsonc")).text();

const exampleFile = Bun.JSONC.parse(example) as Wrangler;
const exampleIdentity = exampleFile["identity"] as Wrangler;

/** The example with some top-level keys replaced, parsed as the command parses it. */
const config = (overrides: Wrangler = {}) =>
  parseConfig(JSON.stringify({ ...exampleFile, ...overrides }));

test("only an explicit website gets its own custom domain", () => {
  const websites = { "www.example.com": "art_aaaaaaaaaaaaaaaaaaaaaaaaaa" };
  const generated = generateHost(host, config({ websites }));
  expect(generated["vars"]).toMatchObject({ PUBLIC_WEBSITE_HOSTS: websites });
  expect(generated["routes"]).toContainEqual({ pattern: "www.example.com", custom_domain: true });
});

test("promotion adds routes, registry and managed credentials without changing the original workspace", () => {
  const tenancy = {
    domain: "hosts.example",
    promotion: {
      apps: "apps.example",
      access: {
        teamDomain: "https://new.cloudflareaccess.com",
        audience: "new-aud",
      },
    },
  };
  const single = config({
    resources: { oauthKv: "1".repeat(32) },
    domains: {
      host: "workspace.original.example",
      apps: "original.example",
      hostRoute: "zone-route",
      labelSuffix: "-original",
    },
    websites: { "website.example": "art_aaaaaaaaaaaaaaaaaaaaaaaaaa" },
    identity: {
      ...exampleIdentity,
      provider: "access",
      access: {
        teamDomain: "https://original.cloudflareaccess.com",
        audience: "original-aud",
        emailVerified: true,
      },
    },
  });
  const file = config({ ...single, tenancy });
  const before = generateHost(host, single),
    after = generateHost(host, file);
  expect(after["vars"]).toEqual({
    ...(before["vars"] as Wrangler),
    MANAGED_DOMAIN: tenancy.domain,
    MANAGED_APPS_DOMAIN: tenancy.promotion.apps,
  });
  expect(after["services"]).toEqual(before["services"]);
  expect(after["kv_namespaces"]).toEqual(before["kv_namespaces"]);
  expect(generateIdentity(identity, file)).toEqual(generateIdentity(identity, single));
  expect(after["routes"]).toEqual([
    ...(before["routes"] as Wrangler[]),
    { pattern: "*.hosts.example/*", zone_name: "hosts.example" },
    { pattern: "*.apps.example/*", zone_name: "apps.example" },
  ]);
  expect(after["secrets"]).toEqual({
    required: [
      "OPERATOR_TOKEN",
      "ACCESS_TEAM_DOMAIN",
      "ACCESS_AUD",
      "MANAGED_ACCESS_TEAM_DOMAIN",
      "MANAGED_ACCESS_AUD",
    ],
  });
  const pairs = Object.fromEntries(
    Object.entries(secretNeeds(file, "host")).flatMap(([name, need]) =>
      need.from === "file" ? [[name, need.value(file)]] : [],
    ),
  );
  expect(pairs).toEqual({
    ACCESS_TEAM_DOMAIN: "https://original.cloudflareaccess.com",
    ACCESS_AUD: "original-aud",
    MANAGED_ACCESS_TEAM_DOMAIN: tenancy.promotion.access.teamDomain,
    MANAGED_ACCESS_AUD: tenancy.promotion.access.audience,
  });
});

test("the host base carries no installation's values", () => {
  expect(host["name"]).toBe("bricole");
  for (const key of ["account_id", "migrations", "routes", "services"])
    expect(host[key]).toBeUndefined();
  expect(host["kv_namespaces"]).toEqual([{ binding: "OAUTH_KV" }]);
  expect(host["vars"]).toEqual({ TOOL_PROBE: "off", PUBLIC_WEBSITE_HOSTS: {} });
});

test("the identity base has a local name and leaves the database and sender to the operator", () => {
  expect(identity["name"]).toBe("bricole-identity");
  expect(identity["account_id"]).toBeUndefined();
  expect(identity["vars"]).toBeUndefined();
  expect(identity["send_email"]).toBeUndefined();
  expect(identity["d1_databases"]).toEqual([{ binding: "DB" }]);
});

test("the fictional example generates a new host on exports, an email provider and its identity Worker", () => {
  const generated = generateHost(host, config());
  expect(generated["name"]).toBe("bricole");
  expect(generated["account_id"]).toBe("0123456789abcdef0123456789abcdef");
  expect(generated["kv_namespaces"]).toEqual([{ binding: "OAUTH_KV" }]);
  expect(generated["services"]).toEqual([{ binding: "IDENTITY", service: "bricole-identity" }]);
  expect(generated["vars"]).toEqual({
    TOOL_PROBE: "off",
    PUBLIC_WEBSITE_HOSTS: {},
    APPS_DOMAIN: "example.com",
    HOST_DOMAIN: "bricole.example.com",
    APPS_LABEL_SUFFIX: "",
    SIGN_IN_PROVIDER: "email",
  });
  expect(generated["routes"]).toEqual([
    { pattern: "bricole.example.com", custom_domain: true },
    { pattern: "*.example.com/*", zone_name: "example.com" },
  ]);
  expect(generated["secrets"]).toEqual({ required: ["OPERATOR_TOKEN"] });
  expect(generated["migrations"]).toBeUndefined();
  expect(generated["exports"]).toEqual({
    Artifact: { type: "durable-object", storage: "sqlite" },
    Directory: { type: "durable-object", storage: "sqlite" },
  });

  const worker = generateIdentity(identity, config());
  expect(worker).toMatchObject({
    name: "bricole-identity",
    account_id: "0123456789abcdef0123456789abcdef",
    d1_databases: [{ binding: "DB", database_name: "bricole-identity" }],
    vars: { EMAIL_FROM: "sign-in@notify.example.com" },
    send_email: [{ name: "EMAIL" }],
    secrets: { required: ["AUTH_SECRET"] },
  });
});

test("managed Google adds a private OIDC service without replacing Access or exposing its client secret", async () => {
  const database = "00000000-0000-4000-8000-000000000000";
  const google = {
    service: { worker: "bricole-google", database, secret: { secret: "AUTH_SECRET" } },
    clientId: "fictional.apps.googleusercontent.com",
    clientSecret: { secret: "OIDC_CLIENT_SECRET" },
  };
  const file = config({
    ...(await read("packages/operator/bricole.access.example.jsonc")),
    tenancy: { domain: "example.org", google, slugSuffix: "-pilot" },
    domains: { host: "control.example.org", apps: "example.com" },
  });
  const generated = generateHost(host, file);
  expect(generated["services"]).toEqual([
    { binding: "GOOGLE_IDENTITY", service: google.service.worker },
  ]);
  expect(generated["vars"]).toMatchObject({
    SIGN_IN_PROVIDER: "access",
    MANAGED_DOMAIN: "example.org",
    MANAGED_GOOGLE: "auth.example.org",
    MANAGED_SLUG_SUFFIX: "-pilot",
  });
  expect(generated["routes"]).toContainEqual({
    pattern: "*.example.org/*",
    zone_name: "example.org",
  });
  expect(generated["secrets"]).toEqual({
    required: ["OPERATOR_TOKEN", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD"],
  });
  expect(JSON.stringify(generated)).not.toMatch(
    /OIDC_|AUTH_SECRET|MANAGED_GOOGLE_HOST|googleusercontent/,
  );

  const worker = generateIdentity(identity, file);
  expect(worker).toMatchObject({
    name: google.service.worker,
    workers_dev: false,
    preview_urls: false,
    d1_databases: [{ binding: "DB", database_name: google.service.worker, database_id: database }],
    secrets: { required: ["AUTH_SECRET", "OIDC_CLIENT_SECRET"] },
  });
  expect(worker?.["vars"]).toEqual({
    OIDC_ISSUER: "https://accounts.google.com",
    OIDC_CLIENT_ID: google.clientId,
    HOST_ORIGIN: "https://auth.example.org",
  });
  expect(worker?.["send_email"]).toBeUndefined();
  expect(worker?.["routes"]).toBeUndefined();
});

test("an organization adds only its issuer and a binding to the adapter it does not generate", async () => {
  const base = {
    ...(await read("packages/operator/bricole.access.example.jsonc")),
    domains: { host: "control.example.org", apps: "example.com" },
  };
  const organization = { issuer: "https://id.example", worker: "existing-private-worker" };
  const without = generateHost(host, config({ ...base, tenancy: { domain: "example.org" } }));
  const file = config({ ...base, tenancy: { domain: "example.org", organization } });
  expect(generateHost(host, file)).toEqual({
    ...without,
    vars: {
      ...(without["vars"] as Wrangler),
      MANAGED_ORGANIZATION_ISSUER: organization.issuer,
    },
    services: [{ binding: "ORGANIZATION_IDENTITY", service: organization.worker }],
  });
  expect(generateIdentity(identity, file)).toBeUndefined();
});

test("managed hosts share a local SQLite registry and route both zones through one Worker", async () => {
  const access = await read("packages/operator/bricole.access.example.jsonc");
  const file = config({
    ...access,
    tenancy: { domain: "example.org" },
    domains: { host: "control.example.org", apps: "example.com" },
  });
  const generated = generateHost(host, file);
  expect(generated["routes"]).toEqual([
    { pattern: "*.example.org/*", zone_name: "example.org" },
    { pattern: "*.example.com/*", zone_name: "example.com" },
  ]);
  expect(generated["vars"]).toEqual({
    TOOL_PROBE: "off",
    PUBLIC_WEBSITE_HOSTS: {},
    SIGN_IN_PROVIDER: "access",
    HOST_DOMAIN: "control.example.org",
    APPS_DOMAIN: "example.com",
    MANAGED_DOMAIN: "example.org",
  });
  expect(generated["durable_objects"]).toEqual({
    bindings: [
      { name: "ARTIFACTS", class_name: "Artifact" },
      { name: "DIRECTORY", class_name: "Directory" },
      { name: "HOST_REGISTRY", class_name: "HostRegistry" },
    ],
  });
  expect(generated["exports"]).toEqual({
    Artifact: { type: "durable-object", storage: "sqlite" },
    Directory: { type: "durable-object", storage: "sqlite" },
    HostRegistry: { type: "durable-object", storage: "sqlite" },
  });
  expect(generated).not.toHaveProperty("migrations");
  expect(generated).not.toHaveProperty("services");
  expect(generateIdentity(identity, file)).toBeUndefined();
  const single = generateHost(host, config(access));
  expect(single["durable_objects"]).toEqual({
    bindings: [
      { name: "ARTIFACTS", class_name: "Artifact" },
      { name: "DIRECTORY", class_name: "Directory" },
    ],
  });
  expect(single["vars"]).not.toHaveProperty("MANAGED_DOMAIN");
  expect(single["vars"]).not.toHaveProperty("MANAGED_MONTHLY_QUOTA");
  const monthlyQuota = { creates: 5, publishes: null, uploadBytes: 0, appRuns: 9 };
  const limited = generateHost(host, { ...file, tenancy: { domain: "example.org", monthlyQuota } });
  expect(limited["vars"]).toHaveProperty("MANAGED_MONTHLY_QUOTA", JSON.stringify(monthlyQuota));
  for (const publicWebsites of [true, false]) {
    const tenancy = { domain: "example.org", publicWebsites };
    expect(generateHost(host, { ...file, tenancy })["vars"]).toHaveProperty(
      "MANAGED_PUBLIC_WEBSITES",
      String(publicWebsites),
    );
  }
  expect(limited["vars"]).not.toHaveProperty("MANAGED_APP_RUNS_PER_MINUTE");
  const stopped = generateHost(host, {
    ...file,
    tenancy: { domain: "example.org", appRunsPerMinute: 0 },
  });
  expect(stopped["vars"]).toHaveProperty("MANAGED_APP_RUNS_PER_MINUTE", "0");
  expect(stopped["vars"]).not.toHaveProperty("MANAGED_MONTHLY_QUOTA");
});

test("a base with legacy migrations still generates only the selected lifecycle declaration", () => {
  const base = { ...host, migrations: [{ tag: "obsolete" }] };
  const current = generateHost(base, config());
  expect(current["exports"]).toEqual(host["exports"]);
  expect(current).not.toHaveProperty("migrations");

  const legacy = [{ tag: "v1", new_sqlite_classes: ["Artifact", "Directory"] }];
  const existing = generateHost(base, config({ legacyMigrations: legacy }));
  expect(existing["migrations"]).toEqual(legacy);
  expect(existing).not.toHaveProperty("exports");
});

test("an existing installation's IDs, zone route, label suffix and legacy migrations pass into the output", () => {
  const legacy = [{ tag: "v1", new_sqlite_classes: ["Artifact", "Directory"] }];
  const existing = config({
    domains: {
      apps: "example.com",
      host: "team.example.com",
      hostRoute: "zone-route",
      labelSuffix: "-team",
    },
    websites: {},
    resources: { oauthKv: "fedcba9876543210fedcba9876543210" },
    identity: {
      ...exampleIdentity,
      service: {
        ...(exampleIdentity["service"] as Wrangler),
        database: "00000000-0000-4000-8000-000000000000",
      },
    },
    legacyMigrations: legacy,
  });
  const generated = generateHost(host, existing);
  expect(generated["kv_namespaces"]).toEqual([
    { binding: "OAUTH_KV", id: "fedcba9876543210fedcba9876543210" },
  ]);
  expect(generated["routes"]).toEqual([
    { pattern: "team.example.com/*", zone_name: "example.com" },
    { pattern: "*-team.example.com/*", zone_name: "example.com" },
  ]);
  expect((generated["vars"] as Wrangler)["APPS_LABEL_SUFFIX"]).toBe("-team");
  expect(generated["migrations"]).toEqual(legacy);
  expect(generated["exports"]).toBeUndefined();
  expect(generateIdentity(identity, existing)?.["d1_databases"]).toEqual([
    {
      binding: "DB",
      database_name: "bricole-identity",
      database_id: "00000000-0000-4000-8000-000000000000",
    },
  ]);
});

test("an Access host requires the Access pair as secrets, never as variables", () => {
  const access = config({
    identity: {
      provider: "access",
      access: {
        teamDomain: "https://fictional-team.cloudflareaccess.com",
        audience: "fictional-aud",
        emailVerified: true,
      },
    },
  });
  const generated = generateHost(host, access);
  expect(generated["secrets"]).toEqual({
    required: ["OPERATOR_TOKEN", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD"],
  });
  expect(generated["vars"]).toMatchObject({
    SIGN_IN_PROVIDER: "access",
    ACCESS_EMAIL_VERIFIED: "true",
  });
  expect(JSON.stringify(generated)).not.toContain("fictional-team");
  expect(generated["services"]).toBeUndefined();
  expect(generateIdentity(identity, access)).toBeUndefined();

  const unverified = config({
    identity: {
      provider: "access",
      access: {
        teamDomain: "https://fictional-team.cloudflareaccess.com",
        audience: "fictional-aud",
      },
    },
  });
  expect(
    (generateHost(host, unverified)["vars"] as Wrangler)["ACCESS_EMAIL_VERIFIED"],
  ).toBeUndefined();
});

test("a release variable, service or sender binding the base gains passes through", () => {
  const later = {
    ...host,
    vars: { ...(host["vars"] as Wrangler), RELEASE_SETTING: "on" },
    services: [{ binding: "RELEASE_HELPER", service: "release-helper" }],
  };
  const generated = generateHost(later, config());
  expect((generated["vars"] as Wrangler)["RELEASE_SETTING"]).toBe("on");
  expect(generated["services"]).toEqual([
    { binding: "RELEASE_HELPER", service: "release-helper" },
    { binding: "IDENTITY", service: "bricole-identity" },
  ]);

  const identityLater = {
    ...identity,
    vars: { RELEASE_SETTING: "on" },
    send_email: [{ name: "RELEASE_MAIL" }],
  };
  expect(generateIdentity(identityLater, config())).toMatchObject({
    vars: { RELEASE_SETTING: "on", EMAIL_FROM: "sign-in@notify.example.com" },
    send_email: [{ name: "RELEASE_MAIL" }, { name: "EMAIL" }],
  });
});

test("a variable under a secret's name is refused, from the release's file onward", () => {
  const leakyFile = { ...host, vars: { ...(host["vars"] as Wrangler), ACCESS_AUD: "x" } };
  expect(() => generateHost(leakyFile, config())).toThrow(
    "bricole: ACCESS_AUD would be deployed as a variable",
  );
  const leakyIdentity = { ...identity, vars: { AUTH_SECRET: "x" } };
  expect(() => generateIdentity(leakyIdentity, config())).toThrow(
    "bricole-identity: AUTH_SECRET would be deployed as a variable",
  );
  const leaky = { ...host, vars: { ...(host["vars"] as Wrangler), ACCESS_AUD: "fictional" } };
  expect(() => generateHost(leaky, config())).toThrow(
    "bricole: ACCESS_AUD would be deployed as a variable, which deletes the secret of that name.",
  );
  expect(() =>
    assertNoSecretVars({ name: "x", vars: { OPERATOR_TOKEN: "", CREATORS: "" } }),
  ).toThrow("OPERATOR_TOKEN, CREATORS");
});

test("relocating into .deploy/ rewrites the paths Wrangler resolves against the file", () => {
  const moved = relocate(identity, "/r/apps/identity", "/r/apps/identity/.deploy");
  expect(moved["main"]).toBe("../src/index.ts");
  expect(moved["d1_databases"]).toEqual([{ binding: "DB", migrations_dir: "../migrations" }]);
  const hostMoved = relocate(host, "/r/apps/host", "/r/apps/host/.deploy");
  expect(hostMoved["main"]).toBe("../src/worker.ts");
  expect((hostMoved["assets"] as Wrangler)["directory"]).toBe("../../../packages/shell/dist");
  // Only an absent migrations_dir takes the default; a malformed one stays for Wrangler to refuse.
  expect(relocate({ d1_databases: [{ binding: "DB", migrations_dir: 7 }] }, "/a", "/a/b")).toEqual({
    d1_databases: [{ binding: "DB", migrations_dir: 7 }],
  });
});

const oidcExample = Bun.JSONC.parse(
  await Bun.file(join(root, "packages/operator/bricole.oidc.example.jsonc")).text(),
) as Wrangler;
const oidcFile = (overrides: Wrangler = {}) =>
  parseConfig(JSON.stringify({ ...oidcExample, ...overrides }));

test("an OIDC host names its provider and binds the identity Worker, with no secret as a variable", () => {
  const generated = generateHost(host, oidcFile());
  expect(generated["vars"]).toMatchObject({ SIGN_IN_PROVIDER: "oidc" });
  expect(generated["services"]).toEqual([{ binding: "IDENTITY", service: "bricole-identity" }]);
  expect(generated["secrets"]).toEqual({ required: ["OPERATOR_TOKEN"] });
  expect(JSON.stringify(generated)).not.toContain("idp.example.com");
});

test("an OIDC identity Worker gets the four names it reads, the secret required and no sender", () => {
  const worker = generateIdentity(identity, oidcFile()) as Wrangler;
  // Exactly what apps/identity/src/index.ts's oidcConfig reads.
  expect(worker["vars"]).toEqual({
    HOST_ORIGIN: "https://bricole.example.com",
    OIDC_ISSUER: "https://idp.example.com/realms/example",
    OIDC_CLIENT_ID: "bricole-host",
  });
  expect(worker["secrets"]).toEqual({ required: ["AUTH_SECRET", "OIDC_CLIENT_SECRET"] });
  expect(worker["send_email"]).toBeUndefined();
  expect(JSON.stringify(worker)).not.toContain("EMAIL_FROM");
  expect(worker["d1_databases"]).toMatchObject([
    { binding: "DB", database_name: "bricole-identity" },
  ]);
});

test("an OIDC host's origin follows domains.host, and a sender joins the OIDC variables", () => {
  const worker = generateIdentity(
    identity,
    oidcFile({
      domains: { apps: "example.com", host: "pew.example.com" },
      identity: {
        ...(oidcExample["identity"] as Wrangler),
        email: { from: "sign-in@notify.example.com" },
      },
    }),
  ) as Wrangler;
  expect(worker["vars"]).toMatchObject({
    HOST_ORIGIN: "https://pew.example.com",
    EMAIL_FROM: "sign-in@notify.example.com",
  });
  expect(worker["send_email"]).toEqual([{ name: "EMAIL" }]);
});

test("analytics passes what the Usage page reads as variables, which a file without it drops", () => {
  const resources = { oauthKv: "fedcba9876543210fedcba9876543210" };
  const analytics = {
    token: { secret: "CLOUDFLARE_ANALYTICS_TOKEN" },
    namespaces: { artifacts: "a".repeat(32), directory: "d".repeat(32) },
  };
  const on = generateHost(host, config({ resources, analytics }))["vars"] as Wrangler;
  expect(on).toMatchObject({
    CLOUDFLARE_ANALYTICS_ACCOUNT: exampleFile["account"],
    CLOUDFLARE_ANALYTICS_WORKER: exampleFile["worker"],
    CLOUDFLARE_ANALYTICS_KV: resources.oauthKv,
    CLOUDFLARE_ANALYTICS_ARTIFACTS: "a".repeat(32),
    CLOUDFLARE_ANALYTICS_DIRECTORY: "d".repeat(32),
  });
  expect(on["CLOUDFLARE_ANALYTICS_TOKEN"]).toBeUndefined();
  const off = generateHost(host, config({ resources }))["vars"] as Wrangler;
  expect(Object.keys(off).filter((key) => key.startsWith("CLOUDFLARE_ANALYTICS_"))).toEqual([]);
});

test("a file without limits writes no LIMITS var to either Worker", () => {
  expect(generateHost(host, config())["vars"]).not.toHaveProperty("LIMITS");
  expect(generateIdentity(identity, config())?.["vars"]).not.toHaveProperty("LIMITS");
});

test("LIMITS is the file's overrides as compact JSON; the identity Worker gets only its code throttles", () => {
  const limits = {
    throttles: { codeAttempts: 5, passwordFreeFailures: 0, codeWindowSeconds: 120 },
    publish: { fileBytes: 10 * 1024 * 1024 },
  };
  const hostVars = generateHost(host, config({ limits }))["vars"] as Wrangler;
  expect(hostVars["LIMITS"]).toBe(
    '{"publish":{"fileBytes":10485760},"throttles":{"passwordFreeFailures":0,"codeAttempts":5,"codeWindowSeconds":120}}',
  );
  const identityVars = generateIdentity(identity, config({ limits }))?.["vars"] as Wrangler;
  expect(identityVars["LIMITS"]).toBe('{"throttles":{"codeAttempts":5,"codeWindowSeconds":120}}');
  const hostOnly = config({ limits: { publish: { fileBytes: 1 } } });
  expect(generateIdentity(identity, hostOnly)?.["vars"]).not.toHaveProperty("LIMITS");
});

test("an OIDC identity Worker, with or without a sender, mails no codes and gets no LIMITS", () => {
  const limits = { throttles: { codeAttempts: 5 } };
  for (const file of [
    oidcFile({ limits }),
    oidcFile({
      limits,
      identity: {
        ...(oidcExample["identity"] as Wrangler),
        email: { from: "a@notify.example.com" },
      },
    }),
  ]) {
    expect(generateIdentity(identity, file)?.["vars"]).not.toHaveProperty("LIMITS");
    expect((generateHost(host, file)["vars"] as Wrangler)["LIMITS"]).toBe(
      '{"throttles":{"codeAttempts":5}}',
    );
  }
});

test("shared deployments reuse wildcard coverage and scope new routes in an existing zone", async () => {
  const access = await read("packages/operator/bricole.access.example.jsonc");
  const domain = "example.org";
  const shared = { domain, trustedApps: true };
  const generated = (domains: Wrangler, tenancy: Wrangler) =>
    generateHost(
      host,
      config({ ...access, resources: { oauthKv: "1".repeat(32) }, domains, tenancy }),
    );
  const fresh = generated({ host: "control.example.org", apps: domain }, shared);
  const wildcard = { pattern: "*.example.org/*", zone_name: domain };
  expect(fresh["routes"]).toEqual([wildcard]);
  expect(fresh["vars"]).toMatchObject({ MANAGED_TRUSTED_APPS: "true" });
  const original = { host: "desk.example.org", apps: domain };
  const promotion = {
    apps: "apps.example",
    access: { teamDomain: "https://new.cloudflareaccess.com", audience: "new-aud" },
  };
  const scoped = { ...shared, slugSuffix: "-pilot", promotion };
  const originalRoute = { pattern: original.host, custom_domain: true };
  const apps = { pattern: "*.apps.example/*", zone_name: "apps.example" };
  expect(generated(original, scoped)["routes"]).toEqual([originalRoute, wildcard, apps]);
  expect(
    generated(original, { ...scoped, promotion: { ...promotion, apps: domain } })["routes"],
  ).toEqual([originalRoute, wildcard]);
  expect(
    generated(original, {
      ...shared,
      domain: "new.example",
      promotion: { ...promotion, apps: domain },
    })["routes"],
  ).toEqual([originalRoute, wildcard, { pattern: "*.new.example/*", zone_name: "new.example" }]);
  const google = {
    service: { worker: "bricole-google", secret: { secret: "AUTH_SECRET" } },
    clientId: "fictional.apps.googleusercontent.com",
    clientSecret: { secret: "OIDC_CLIENT_SECRET" },
  };
  for (const enabled of [false, true]) {
    const result = generated(
      { ...original, labelSuffix: "-desk" },
      { ...scoped, ...(enabled && { google }) },
    );
    expect(result["routes"]).toEqual([
      originalRoute,
      ...["*-desk", "control", "*-pilot", ...(enabled ? ["auth"] : [])].map((label) => ({
        pattern: label + ".example.org/*",
        zone_name: domain,
      })),
      apps,
    ]);
  }
});
