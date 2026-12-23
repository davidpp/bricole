import { expect, test } from "bun:test";
import { join } from "node:path";
import { parseConfig } from "./config";

const example = await Bun.file(join(import.meta.dir, "..", "bricole.example.jsonc")).text();

type Json = { [key: string]: unknown };

/**
 * The example with one value replaced at a dotted path, or removed when `value` is undefined,
 * serialised for parseConfig.
 */
function file(path: string, value?: unknown): string {
  const f = Bun.JSONC.parse(example) as Json;
  const keys = path.split(".");
  const last = keys.pop() as string;
  let node = f;
  for (const key of keys) node = node[key] as Json;
  if (value === undefined) delete node[last];
  else node[last] = value;
  return JSON.stringify(f);
}

const exampleIdentity = (Bun.JSONC.parse(example) as Json)["identity"] as Json;
const oidcBlock = {
  issuer: "https://idp.example.com",
  clientId: "fictional",
  clientSecret: { secret: "OIDC_CLIENT_SECRET" },
};
const oidcIdentity = {
  provider: "oidc",
  service: exampleIdentity["service"],
  oidc: oidcBlock,
};
const workerName = (name: string) => file("identity.service.worker", name);
const labelSuffix = (suffix: string) => file("domains.labelSuffix", suffix);
const hostName = (host: string) => file("domains.host", host);
const site = (name: string, id = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa") =>
  file("websites", { [name]: id });

const accessIdentity = {
  provider: "access",
  access: { teamDomain: "https://fictional-team.cloudflareaccess.com", audience: "fictional-aud" },
};

const appDomain = (length: number) =>
  `${["a", "b", "c"].map((c) => c.repeat(62)).join(".")}.${"d".repeat(length - 193)}.com`;
const appsOfLength = (length: number) => {
  const name = appDomain(length);
  return file("domains", { apps: name, host: `bricole.${name}` });
};

const managed = {
  ...(Bun.JSONC.parse(example) as Json),
  identity: accessIdentity,
  tenancy: { domain: "example.org" },
  domains: { host: "control.example.org", apps: "example.com" },
};
const managedConfig = (changes: Json = {}) =>
  parseConfig(JSON.stringify({ ...managed, ...changes }));

const promoted = {
  domain: "hosts.example",
  promotion: { apps: "apps.example", access: { ...accessIdentity.access, audience: "new-aud" } },
};
test("promotion keeps a single-host file and requires pinned storage and disjoint managed zones", () => {
  const single = {
    ...(Bun.JSONC.parse(example) as Json),
    identity: accessIdentity,
    resources: { oauthKv: "f".repeat(32) },
    tenancy: promoted,
  };
  const parse = (changes: Json) => parseConfig(JSON.stringify({ ...single, ...changes }));
  expect(parse({}).domains.host).toBe("bricole.example.com");
  for (const [changes, field] of [
    [{ resources: undefined }, "resources.oauthKv"],
    [{ domains: managed.domains }, "domains.host"],
    [{ tenancy: { ...promoted, domain: "zone.example.com" } }, "tenancy.domain"],
    ...["example.com", "apps.hosts.example", "hosts.example", "127.0.0.1", appDomain(197)].map(
      (apps) =>
        [
          { tenancy: { ...promoted, promotion: { ...promoted.promotion, apps } } },
          "tenancy.promotion.apps",
        ] as const,
    ),
    ...["a.hosts.example", "apps.example"].map(
      (name) => [{ websites: { [name]: "art_aaaaaaaaaaaaaaaaaaaaaaaaaa" } }, "websites"] as const,
    ),
    [
      {
        tenancy: {
          ...promoted,
          promotion: { ...promoted.promotion, access: accessIdentity.access },
        },
      },
      "tenancy.promotion.access.audience",
    ],
    [
      {
        identity: exampleIdentity,
        tenancy: {
          ...promoted,
          google: { ...oidcBlock, issuer: undefined, service: exampleIdentity["service"] },
        },
      },
      "tenancy.google",
    ],
    [{ legacyMigrations: [{ tag: "v1" }] }, "legacyMigrations"],
  ] as const)
    expect(() => parse(changes)).toThrow(field);
});

const readQuotaConfig = (monthlyQuota: unknown) =>
  managedConfig({ tenancy: { ...managed.tenancy, monthlyQuota } });

test("managed defaults require all three monthly allowances, with null for unlimited", () => {
  const quota = { creates: 0, publishes: null, uploadBytes: 10_000_000_000 };
  // App runs came later: a file written before them still parses, with app runs uncapped.
  expect(readQuotaConfig(quota).tenancy?.monthlyQuota).toEqual({ ...quota, appRuns: null });
  expect(readQuotaConfig({ ...quota, appRuns: 7 }).tenancy?.monthlyQuota?.appRuns).toBe(7);
  expect(() => readQuotaConfig({ ...quota, appRuns: -1 })).toThrow("tenancy.monthlyQuota");
  for (const bad of [
    null,
    {},
    { creates: 1 },
    { ...quota, unknown: 1 },
    ...[-1, 0.1, "1", Number.MAX_SAFE_INTEGER + 1].map((creates) => ({ ...quota, creates })),
  ])
    expect(() => readQuotaConfig(bad)).toThrow("tenancy.monthlyQuota");
});

const readWebsitePolicy = (publicWebsites: unknown) =>
  managedConfig({ tenancy: { ...managed.tenancy, publicWebsites } }).tenancy;

test("the public website policy is a managed boolean, and an omitted one stays omitted", () => {
  expect(readWebsitePolicy(undefined)?.publicWebsites).toBeUndefined();
  for (const value of [true, false]) expect(readWebsitePolicy(value)?.publicWebsites).toBe(value);
  for (const bad of [null, "false", 0, {}])
    expect(() => readWebsitePolicy(bad)).toThrow("tenancy.publicWebsites");
});

test("the minute run limit is an optional nonnegative safe integer, and zero is kept", () => {
  const read = (appRunsPerMinute: unknown) =>
    managedConfig({ tenancy: { ...managed.tenancy, appRunsPerMinute } }).tenancy?.appRunsPerMinute;
  expect(managedConfig({}).tenancy?.appRunsPerMinute).toBeUndefined();
  for (const limit of [0, 60, Number.MAX_SAFE_INTEGER]) expect(read(limit)).toBe(limit);
  for (const bad of [null, -1, 0.5, "60", {}, Number.MAX_SAFE_INTEGER + 1])
    expect(() => read(bad)).toThrow("tenancy.appRunsPerMinute");
});

test("managed hosts need a bare domain, its control hostname and a separate apps zone", () => {
  expect(managedConfig().tenancy).toEqual(managed.tenancy);
  for (const domain of [
    "Example.org",
    "https://example.org",
    "*.example.org",
    "example.org.",
    "127.0.0.1",
  ])
    expect(() =>
      managedConfig({
        tenancy: { domain },
        domains: { apps: "example.com", host: `control.${domain}` },
      }),
    ).toThrow("tenancy.domain");
  expect(() =>
    managedConfig({ domains: { ...managed.domains, host: "admin.example.org" } }),
  ).toThrow("domains.host: must be control.example.org");
  for (const apps of ["example.org", "apps.example.org", "127.0.0.1"])
    expect(() => managedConfig({ domains: { ...managed.domains, apps } })).toThrow("domains.apps");
  expect(() =>
    managedConfig({
      tenancy: { domain: "managed.example.com" },
      domains: { apps: "example.com", host: "control.managed.example.com" },
    }),
  ).toThrow("domains.apps");

  // The longest generated label uses five characters for the prefix, 26 for the artifact and 25 for the host.
  expect(
    managedConfig({ domains: { ...managed.domains, apps: appDomain(196) } }).domains.apps,
  ).toHaveLength(196);
  expect(() => managedConfig({ domains: { ...managed.domains, apps: appDomain(197) } })).toThrow(
    "domains.apps: is too long",
  );
});

test("Google is optional alongside managed Access and cannot supply another issuer or plaintext secrets", () => {
  const service = { worker: "bricole-google", secret: { secret: "AUTH_SECRET" } };
  const google = { service, clientId: "fictional", clientSecret: oidcBlock.clientSecret };
  const tenancy = { ...managed.tenancy, slugSuffix: "-pilot", google };
  expect(managedConfig({ tenancy }).tenancy).toMatchObject(tenancy);
  for (const change of [
    { issuer: oidcBlock.issuer },
    { clientId: "" },
    { clientSecret: "fictional" },
    { clientSecret: { secret: "BAD_NAME" } },
    { service: { ...service, worker: "bricole" } },
    { service: { ...service, database: "not-an-id" } },
    { service: { ...service, secret: "fictional" } },
    { service: { worker: service.worker } },
  ])
    expect(() =>
      managedConfig({ tenancy: { ...tenancy, google: { ...google, ...change } } }),
    ).toThrow("tenancy.google");
  for (const slugSuffix of ["", "pilot", "-Pilot", "-pilot.", "-a/b", "-*"])
    expect(() => managedConfig({ tenancy: { ...tenancy, slugSuffix } })).toThrow(
      "tenancy.slugSuffix",
    );
  const access = { ...accessIdentity.access, teamDomain: "https://accounts.google.com" };
  for (const identity of [
    oidcIdentity,
    { ...accessIdentity, access },
    { ...accessIdentity, service },
  ])
    expect(() => managedConfig({ tenancy, identity })).toThrow("identity.");
  expect(() => parseConfig(file("identity.google", google))).toThrow("identity");
});

test("an organization names a canonical issuer and an existing Worker, never alongside Google", () => {
  const organization = { issuer: "https://id.example", worker: "existing-private-worker" };
  const parse = (change: Json, changes: Json = {}) =>
    managedConfig({
      tenancy: { ...managed.tenancy, organization: { ...organization, ...change } },
      ...changes,
    });
  expect(parse({}).tenancy?.organization).toEqual(organization);
  for (const issuer of ["https://id.example/", "https://id.example/tenant"])
    expect(parse({ issuer }).tenancy?.organization?.issuer).toBe(issuer);
  for (const issuer of [
    undefined,
    "",
    "http://id.example",
    "https://ID.example",
    "https://id.example:443",
    "https://id.example/a/../b",
    "https://user@id.example",
    "https://id.example?",
    "https://id.example#a",
    " https://id.example",
    "https://accounts.google.com",
    accessIdentity.access.teamDomain,
    "https://id.example/" + "a".repeat(255),
  ])
    expect(() => parse({ issuer }), String(issuer)).toThrow("tenancy.organization.issuer");
  for (const worker of [undefined, "", "Bad_Name", "bricole"])
    expect(() => parse({ worker }), String(worker)).toThrow("tenancy.organization.worker");
  expect(() => parse({ secret: "fictional" })).toThrow("tenancy.organization");
  const service = { worker: "bricole-google", secret: { secret: "AUTH_SECRET" } };
  const google = { service, clientId: "fictional", clientSecret: oidcBlock.clientSecret };
  expect(() => managedConfig({ tenancy: { ...managed.tenancy, organization, google } })).toThrow(
    "tenancy.organization: cannot be combined with tenancy.google",
  );
  const promotion = (worker: string) =>
    parseConfig(
      JSON.stringify({
        ...(Bun.JSONC.parse(example) as Json),
        resources: { oauthKv: "f".repeat(32) },
        tenancy: { ...promoted, organization: { ...organization, worker } },
      }),
    );
  expect(promotion(organization.worker).tenancy?.organization).toEqual(organization);
  expect(() => promotion("bricole-identity")).toThrow("must differ from identity.service.worker");
});

test("a managed installation accepts only Access without single-host settings", () => {
  const refused: [string, Json][] = [
    ["identity.provider", { identity: exampleIdentity }],
    ["identity.provider", { identity: oidcIdentity }],
    ["identity.service", { identity: { ...accessIdentity, service: exampleIdentity["service"] } }],
    ["identity.email", { identity: { ...accessIdentity, email: exampleIdentity["email"] } }],
    ["creators", { creators: ["creator@example.org"] }],
    [
      "analytics",
      {
        resources: { oauthKv: "f".repeat(32) },
        analytics: {
          token: { secret: "CLOUDFLARE_ANALYTICS_TOKEN" },
          namespaces: { artifacts: "a".repeat(32), directory: "b".repeat(32) },
        },
      },
    ],
    ["legacyMigrations", { legacyMigrations: [{ tag: "v1" }] }],
    ["websites", { websites: { "alias.example.net": "art_aaaaaaaaaaaaaaaaaaaaaaaaaa" } }],
    ["domains.labelSuffix", { domains: { ...managed.domains, labelSuffix: "-extra" } }],
    ["tenancy", { tenancy: { ...managed.tenancy, hostId: "a".repeat(24) } }],
  ];
  for (const [key, changes] of refused) expect(() => managedConfig(changes)).toThrow(key);
});

test("the fictional example parses, with defaults filled in", () => {
  const config = parseConfig(example);
  expect(config.domains).toEqual({
    apps: "example.com",
    host: "bricole.example.com",
    hostRoute: "custom-domain",
    labelSuffix: "",
  });
  expect(config.identity.provider).toBe("email");
});

test("a version this release does not read is refused before the strict parse", () => {
  expect(() =>
    parseConfig(JSON.stringify({ ...(Bun.JSONC.parse(example) as Json), config: 2, newKey: true })),
  ).toThrow("config: 2 is not a version this release reads (it reads 1).");
  expect(() => parseConfig(file("config"))).toThrow("config: is required");
  expect(() => parseConfig("{ not json")).toThrow("Correct the JSONC syntax");
  expect(() => parseConfig("[]")).toThrow("one JSON object");
});

test("an unknown key at any depth is refused with its path", () => {
  expect(() => parseConfig(file("extra", 1))).toThrow('Unrecognized key: "extra"');
  expect(() => parseConfig(file("domains.zone", "x"))).toThrow(/^domains: Unrecognized key/);
  expect(() => parseConfig(file("identity.service.name", "x"))).toThrow(
    /^identity\.service: Unrecognized key/,
  );
});

test("a missing required key is refused with its path", () => {
  for (const key of ["account", "worker", "domains", "identity"])
    expect(() => parseConfig(file(key))).toThrow(new RegExp(`^${key}: `));
  expect(() => parseConfig(file("domains.host"))).toThrow(/^domains\.host: /);
});

test("the account is 32 hex characters in either case, kept in lowercase", () => {
  expect(parseConfig(file("account", "0123456789ABCDEF0123456789abcdef")).account).toBe(
    "0123456789abcdef0123456789abcdef",
  );
  for (const bad of ["0123456789abcdef", "0123456789abcdef0123456789abcdeg"])
    expect(() => parseConfig(file("account", bad))).toThrow(
      /^account: must be a Cloudflare account ID/,
    );
});

test("the host Worker's name fits 54 characters so its derived names fit 63", () => {
  expect(parseConfig(file("worker", "a".repeat(54))).worker).toHaveLength(54);
  expect(() => parseConfig(file("worker", "a".repeat(55)))).toThrow(/^worker: .*at most 54/);
  for (const bad of ["Bricole", "-bricole", "bricole-", "bri_cole", ""])
    expect(() => parseConfig(file("worker", bad))).toThrow(/^worker: /);
});

test("the identity Worker's name fits Cloudflare's 63", () => {
  expect(parseConfig(workerName("a".repeat(63))).identity.service?.worker).toHaveLength(63);
  expect(() => parseConfig(workerName("a".repeat(64)))).toThrow(
    /^identity\.service\.worker: .*at most 63/,
  );
});

test("the label suffix is empty or a hyphen and up to 31 characters", () => {
  expect(parseConfig(labelSuffix(`-${"a".repeat(31)}`)).domains.labelSuffix).toHaveLength(32);
  for (const bad of [`-${"a".repeat(32)}`, "app", "-", "-A"])
    expect(() => parseConfig(labelSuffix(bad))).toThrow(/^domains\.labelSuffix: /);
});

test("the host is a first-level subdomain of the apps domain, outside the artifact labels", () => {
  expect(() => parseConfig(hostName("bricole.other.com"))).toThrow(
    "domains.host: must be a first-level subdomain of example.com",
  );
  expect(() => parseConfig(hostName("a.b.example.com"))).toThrow("first-level subdomain");
  expect(() => parseConfig(hostName("example.com"))).toThrow("first-level subdomain");
  expect(() => parseConfig(hostName("art-host.example.com"))).toThrow(
    "must not start with art-, site- or view-",
  );
  expect(() => parseConfig(hostName("view-host.example.com"))).toThrow(
    "must not start with art-, site- or view-",
  );
  expect(() => parseConfig(hostName("site-host.example.com"))).toThrow(
    "must not start with art-, site- or view-",
  );
  expect(() => parseConfig(file("domains.hostRoute", "worker-route"))).toThrow(
    /^domains\.hostRoute: /,
  );
});

test("a website may not take the host's name or an artifact origin's label", () => {
  expect(parseConfig(site("example.com")).websites).toEqual({
    "example.com": "art_aaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
  expect(() => parseConfig(site("bricole.example.com"))).toThrow(
    "websites.bricole.example.com: is the host's own name",
  );
  expect(() => parseConfig(site("art-x.example.com"))).toThrow(
    "collides with the artifact origins",
  );
  expect(() => parseConfig(site("site-x.example.com"))).toThrow(
    "collides with the artifact origins",
  );
  expect(() => parseConfig(site("view-x.example.com"))).toThrow(
    "collides with the artifact origins",
  );
  expect(() => parseConfig(site("www.example.com", "art_short"))).toThrow(/must be an artifact ID/);
  expect(() => parseConfig(site("WWW.example.com"))).toThrow(/must be a lowercase hostname/);
});

test("resources.oauthKv is a KV namespace ID when given", () => {
  expect(() => parseConfig(file("resources", { oauthKv: "kv" }))).toThrow(
    /^resources\.oauthKv: must be a KV namespace ID/,
  );
});

test("an unknown provider is refused naming the three", () => {
  expect(() => parseConfig(file("identity.provider", "saml"))).toThrow(
    'identity.provider: must be "email", "access" or "oidc"',
  );
});

test("the identity Worker is not the host Worker", () => {
  expect(() => parseConfig(file("identity.service.worker", "bricole"))).toThrow(
    "identity.service.worker: must differ from worker (bricole)",
  );
});

test("every derived artifact hostname fits DNS's 253 characters", () => {
  // site-<26><suffix>. is 32 characters plus the suffix, so the apps domain may have 221 with none.
  expect(() => parseConfig(appsOfLength(221))).not.toThrow();
  expect(() => parseConfig(appsOfLength(222))).toThrow(/^domains\.apps: is too long/);
});

test("the email provider needs a service and a sender", () => {
  expect(() => parseConfig(file("identity.service"))).toThrow(
    "identity.service: is required for the email provider",
  );
  expect(() => parseConfig(file("identity.email"))).toThrow(
    "identity.email: is required for the email provider",
  );
  expect(() => parseConfig(file("identity.email.from", "not an address"))).toThrow(
    /^identity\.email\.from: /,
  );
});

test("the access provider needs its block; another provider's block is refused", () => {
  const access = parseConfig(file("identity", accessIdentity));
  expect(access.identity.access?.emailVerified).toBe(false);
  expect(() => parseConfig(file("identity", { provider: "access" }))).toThrow(
    "identity.access: is required for the access provider",
  );
  expect(() => parseConfig(file("identity.access", accessIdentity.access))).toThrow(
    "identity.access: is only for the access provider, not email",
  );
});

test("an access host may keep a service and a sender for invitation mail", () => {
  const config = parseConfig(
    file("identity", {
      ...accessIdentity,
      service: exampleIdentity["service"],
      email: exampleIdentity["email"],
    }),
  );
  expect(config.identity.service?.worker).toBe("bricole-identity");
});

test("an access host's sender needs the identity Worker that sends it", () => {
  expect(() =>
    parseConfig(file("identity", { ...accessIdentity, email: exampleIdentity["email"] })),
  ).toThrow("identity.email: needs identity.service, the Worker that sends it");
});

test("the Access team domain has the host's pattern", () => {
  for (const bad of [
    "fictional.cloudflareaccess.com",
    "https://fictional.cloudflareaccess.com/",
    "http://fictional.cloudflareaccess.com",
  ])
    expect(() =>
      parseConfig(
        file("identity", {
          ...accessIdentity,
          access: { ...accessIdentity.access, teamDomain: bad },
        }),
      ),
    ).toThrow(/^identity\.access\.teamDomain: /);
});

test("a secret is referenced by the name its Worker reads", () => {
  expect(() => parseConfig(file("identity.service.secret", { secret: "MY_SECRET" }))).toThrow(
    'identity.service.secret.secret: must be "AUTH_SECRET"',
  );
  expect(() => parseConfig(file("identity.service.secret", "AUTH_SECRET"))).toThrow(
    /^identity\.service\.secret: /,
  );
});

test("legacyMigrations follows Wrangler's migration shape and passes through as written", () => {
  // Every field Wrangler 4.162.0 accepts, keys in an unusual order, entries in their own order.
  const migrations = [
    { new_sqlite_classes: ["Alpha"], tag: "v1" },
    { tag: "v2", new_classes: ["Beta"], renamed_classes: [{ from: "Alpha", to: "Gamma" }] },
    { tag: "v3", transferred_classes: [{ from: "Delta", from_script: "other", to: "Delta" }] },
    { tag: "v4", deleted_classes: ["Beta"] },
  ];
  const parsed = parseConfig(file("legacyMigrations", migrations)).legacyMigrations;
  expect(JSON.stringify(parsed)).toBe(JSON.stringify(migrations));
  const refused: [unknown, RegExp][] = [
    [[], /^legacyMigrations: /],
    [[{ new_sqlite_classes: ["A"] }], /^legacyMigrations\.0\.tag: /],
    [[{ tag: "v1", new_sqlite_class: ["A"] }], /^legacyMigrations\.0: Unrecognized key/],
    [[{ tag: "v1", deleted_classes: "A" }], /^legacyMigrations\.0\.deleted_classes: /],
    [
      [{ tag: "v1", renamed_classes: [{ from: "A" }] }],
      /^legacyMigrations\.0\.renamed_classes\.0\.to: /,
    ],
    [[{ tag: "v1", transferred_classes: [{ from: "A", to: "A" }] }], /from_script/],
    [[{ tag: "v1" }, { tag: "v1" }], /^legacyMigrations: repeats a tag/],
  ];
  for (const [value, message] of refused)
    expect(() => parseConfig(file("legacyMigrations", value))).toThrow(message);
});

const oidcExample = await Bun.file(
  join(import.meta.dir, "..", "bricole.oidc.example.jsonc"),
).text();

test("the fictional OIDC example parses, with no sender", () => {
  const config = parseConfig(oidcExample);
  expect(config.identity.provider).toBe("oidc");
  expect(config.identity.oidc).toEqual({
    issuer: "https://idp.example.com/realms/example",
    clientId: "bricole-host",
    clientSecret: { secret: "OIDC_CLIENT_SECRET" },
  });
  expect(config.identity.email).toBeUndefined();
});

test("the oidc provider needs its block and an identity service, and no sender", () => {
  expect(parseConfig(file("identity", oidcIdentity)).identity.oidc?.clientId).toBe("fictional");
  expect(() => parseConfig(file("identity", { ...oidcIdentity, oidc: undefined }))).toThrow(
    "identity.oidc: is required for the oidc provider",
  );
  expect(() => parseConfig(file("identity", { ...oidcIdentity, service: undefined }))).toThrow(
    "identity.service: is required for the oidc provider",
  );
});

test("an oidc host may add a sender for invitation mail, which the service sends", () => {
  const config = parseConfig(
    file("identity", { ...oidcIdentity, email: exampleIdentity["email"] }),
  );
  expect(config.identity.email?.from).toBe("sign-in@notify.example.com");
});

test("another provider's oidc or access block is refused", () => {
  expect(() => parseConfig(file("identity.oidc", oidcBlock))).toThrow(
    "identity.oidc: is only for the oidc provider, not email",
  );
  expect(() => parseConfig(file("identity", { ...accessIdentity, oidc: oidcBlock }))).toThrow(
    "identity.oidc: is only for the oidc provider, not access",
  );
  expect(() =>
    parseConfig(file("identity", { ...oidcIdentity, access: accessIdentity.access })),
  ).toThrow("identity.access: is only for the access provider, not oidc");
});

test("the oidc block is strict: its issuer is https with no query or fragment, a scopes key is unknown", () => {
  for (const bad of [
    "http://idp.example.com",
    "idp.example.com",
    "https://",
    "https://idp.example.com/?a=1",
    "https://idp.example.com/#x",
    "https://idp.example.com?",
    "https://idp.example.com/#",
    "https://user:pw@idp.example.com",
    "https://@idp.example.com",
    "https://idp.example.com@evil.example.com",
    " https://idp.example.com",
    "https://idp.example.com ",
    "https://idp.example.com\n",
    "https://idp.example.com\\realm",
    "HTTPS://idp.example.com",
  ])
    expect(() =>
      parseConfig(file("identity", { ...oidcIdentity, oidc: { ...oidcBlock, issuer: bad } })),
    ).toThrow(/^identity\.oidc\.issuer: must be an https URL/);
  // Valid issuers are kept exactly as written: a trailing slash, a port and a path are theirs.
  for (const good of [
    "https://idp.example.com",
    "https://idp.example.com/",
    "https://idp.example.com:8443/realms/a",
    "https://login.example.com/oauth2/default/",
  ])
    expect(
      parseConfig(file("identity", { ...oidcIdentity, oidc: { ...oidcBlock, issuer: good } }))
        .identity.oidc?.issuer,
    ).toBe(good);
  expect(() =>
    parseConfig(file("identity", { ...oidcIdentity, oidc: { ...oidcBlock, clientId: "" } })),
  ).toThrow(/^identity\.oidc\.clientId: /);
  expect(() =>
    parseConfig(file("identity", { ...oidcIdentity, oidc: { ...oidcBlock, scopes: ["openid"] } })),
  ).toThrow(/Unrecognized key: "scopes"/);
});

test("the client secret is a reference to OIDC_CLIENT_SECRET, never a value", () => {
  for (const clientSecret of [{ secret: "OTHER" }, "hunter2", { value: "hunter2" }])
    expect(() =>
      parseConfig(file("identity", { ...oidcIdentity, oidc: { ...oidcBlock, clientSecret } })),
    ).toThrow(/^identity\.oidc\.clientSecret/);
});

test("analytics needs a pinned OAuth KV namespace, whose operations the Usage page reads", () => {
  const raw = Bun.JSONC.parse(example) as Record<string, unknown>;
  const analytics = {
    token: { secret: "CLOUDFLARE_ANALYTICS_TOKEN" as const },
    namespaces: { artifacts: "a".repeat(32), directory: "d".repeat(32) },
  };
  expect(() => parseConfig(JSON.stringify({ ...raw, analytics }))).toThrow(
    "analytics: needs resources.oauthKv",
  );
  const pinned = { ...raw, analytics, resources: { oauthKv: "f".repeat(32) } };
  expect(parseConfig(JSON.stringify(pinned)).analytics).toEqual(analytics);
  const twice = {
    ...analytics,
    namespaces: { artifacts: "a".repeat(32), directory: "a".repeat(32) },
  };
  expect(() => parseConfig(JSON.stringify({ ...pinned, analytics: twice }))).toThrow(
    "analytics.namespaces: names one namespace twice",
  );
});

test("a limits block keeps only the keys it sets, in policy's order; an empty one sets nothing", () => {
  expect(parseConfig(example).limits).toBeUndefined();
  expect(parseConfig(file("limits", { publish: {} })).limits).toBeUndefined();
  const limits = parseConfig(
    file("limits", { throttles: { codeAttempts: 5 }, publish: { inlineBytes: 1, fileBytes: 2 } }),
  ).limits;
  expect(JSON.stringify(limits)).toBe(
    '{"publish":{"fileBytes":2,"inlineBytes":1},"throttles":{"codeAttempts":5}}',
  );
});

test("a limit past its bound, unknown or not a whole number is refused at its path, beside other issues", () => {
  expect(() => parseConfig(file("limits", { publish: { fileBytes: 40_000_000 } }))).toThrow(
    "limits.publish.fileBytes: is 40 MB, more than derived.rpcPayloadBytes, 32,704 KiB",
  );
  expect(() => parseConfig(file("limits", { publish: { revisionBytes: 2 * 1024 ** 3 } }))).toThrow(
    "limits.publish.revisionBytes: is 2 GiB, more than publish.artifactBytes, 1 GiB",
  );
  expect(() => parseConfig(file("limits", { lifetimes: { devSessionSeconds: 60 } }))).toThrow(
    "limits.lifetimes.devSessionSeconds: is not a lifetimes limit",
  );
  expect(() => parseConfig(file("limits", { storage: {} }))).toThrow(
    "limits.storage: is not a limit group",
  );
  expect(() => parseConfig(file("limits", { retention: { logEntries: 1.5 } }))).toThrow(
    "limits.retention.logEntries: must be a whole number, at least 1",
  );
  expect(() => parseConfig(file("limits", 3))).toThrow("limits: must be an object");
  const both = JSON.stringify({
    ...(Bun.JSONC.parse(file("limits", { publish: { fileBytes: 0 } })) as Json),
    worker: "Not A Name",
  });
  expect(() => parseConfig(both)).toThrow(
    /worker: must be a Worker name[^]*\nlimits\.publish\.fileBytes: must be a whole number of bytes, at least 1/,
  );
});

test("every example lists every policy limit, commented out at its default", async () => {
  const { defaultLimits } = await import("./limits.generated");
  for (const name of [
    "bricole.example.jsonc",
    "bricole.oidc.example.jsonc",
    "bricole.access.example.jsonc",
  ]) {
    const text = await Bun.file(join(import.meta.dir, "..", name)).text();
    expect(parseConfig(text).limits).toBeUndefined();
    const uncommented = text.replace(/^(\s*)\/\/ (\s*)(?=["}])/gm, "$1$2");
    expect((Bun.JSONC.parse(uncommented) as Json)["limits"]).toEqual(defaultLimits);
  }
});

test("only explicit trust permits equal zones, never parent zones or conflicting names", () => {
  const domain = "example.org";
  const domains = { ...managed.domains, apps: domain };
  const shared = { domain, trustedApps: true };
  expect(managedConfig({ domains, tenancy: shared }).tenancy?.trustedApps).toBe(true);
  for (const trustedApps of [false, "true", undefined])
    expect(() => managedConfig({ domains, tenancy: { domain, trustedApps } })).toThrow(
      "trustedApps",
    );
  expect(() => managedConfig({ tenancy: shared })).toThrow("trustedApps");
  expect(() =>
    managedConfig({ domains: { ...domains, apps: "apps." + domain }, tenancy: shared }),
  ).toThrow("subdomain");
  const original = { apps: domain, host: "desk." + domain, labelSuffix: "-desk" };
  const tenancy = { ...promoted, ...shared, slugSuffix: "-pilot" };
  const parse = (changes: Json) =>
    managedConfig({
      domains: original,
      resources: { oauthKv: "a".repeat(32) },
      tenancy,
      ...changes,
    });
  const alias = (name: string) => ({
    websites: { [name + "." + domain]: "art_" + "a".repeat(26) },
  });
  expect(parse(alias("www")).tenancy?.domain).toBe(domain);
  for (const name of [
    "auth",
    "control",
    "river-pilot",
    "www.river-pilot",
    "www.control",
    "www.auth",
  ])
    expect(() => parse(alias(name))).toThrow("websites");
  for (const name of ["auth", "control", "desk-pilot"])
    expect(() => parse({ domains: { ...original, host: name + "." + domain } })).toThrow(
      "domains.host",
    );
  expect(() =>
    parse({
      domains: { ...original, labelSuffix: "" },
      tenancy: { ...tenancy, slugSuffix: "-" + "a".repeat(26) },
    }),
  ).toThrow("original artifact ID");
  for (const slugSuffix of [undefined, "-desk"])
    expect(() => parse({ tenancy: { ...tenancy, slugSuffix } })).toThrow("slugSuffix");
  expect(() =>
    parse({ tenancy: { ...tenancy, promotion: { ...promoted.promotion, apps: domain } } }),
  ).toThrow("labelSuffix");
});
