import { expect, test } from "bun:test";
import { join } from "node:path";
import { identityWorker, parseConfig, type Config } from "../config";
import { generateHost, generateIdentity, type Wrangler } from "../generate";
import {
  assertBound,
  checkAuthOrigin,
  describeSteps,
  placeholders,
  substitute,
  verifyHost,
  withCreated,
} from "./index";
import { manualSteps } from "../check";
import { resolveSecrets } from "./secrets";
import {
  planDeploy,
  refusalConditions,
  type AccountState,
  type Binding,
  type Flags,
  type PlanInput,
  type WorkerState,
} from "./plan";

const root = join(import.meta.dir, "..", "..", "..", "..");
const read = async (path: string) =>
  Bun.JSONC.parse(await Bun.file(join(root, path)).text()) as Wrangler;
const hostTemplate = await read("apps/host/wrangler.jsonc");
const identityTemplate = await read("apps/identity/wrangler.jsonc");
const exampleFile = Bun.JSONC.parse(
  await Bun.file(join(root, "packages/operator/bricole.example.jsonc")).text(),
) as Wrangler;
const exampleIdentity = exampleFile["identity"] as Wrangler;
const exampleService = exampleIdentity["service"] as Wrangler;

const kvId = "fedcba9876543210fedcba9876543210";
const dbId = "00000000-0000-4000-8000-000000000000";

const config = (overrides: Wrangler = {}) =>
  parseConfig(JSON.stringify({ ...exampleFile, ...overrides }));
/** The example once its first install has printed both IDs and they are in the file. */
const pinned = (overrides: Wrangler = {}) =>
  config({
    resources: { oauthKv: kvId },
    identity: { ...exampleIdentity, service: { ...exampleService, database: dbId } },
    ...overrides,
  });

const fresh: Flags = { new: true, acceptChange: false };
const upgrade: Flags = { new: false, acceptChange: false };
const accepted: Flags = { new: false, acceptChange: true };

// The account as the reads describe it, written by hand rather than produced by the planner's
// helpers. Bindings take the shape `versions view --json` prints, the API's resources.bindings,
// with the fields Wrangler 4.162.0 itself reads from them (cli.js:187290,
// convertWorkerMetadataBindingsToFlatBindings): kv_namespace.namespace_id, d1.id,
// service.service, plain_text.text, durable_object_namespace.class_name and script_name.
const hostBindings: Binding[] = [
  { type: "durable_object_namespace", name: "ARTIFACTS", class_name: "Artifact" },
  { type: "durable_object_namespace", name: "DIRECTORY", class_name: "Directory" },
  { type: "kv_namespace", name: "OAUTH_KV", namespace_id: kvId },
  { type: "service", name: "IDENTITY", service: "bricole-identity", environment: "production" },
  { type: "plain_text", name: "SIGN_IN_PROVIDER", text: "email" },
  { type: "plain_text", name: "HOST_DOMAIN", text: "bricole.example.com" },
  { type: "secret_text", name: "OPERATOR_TOKEN" },
];
const identityBindings: Binding[] = [
  { type: "d1", name: "DB", id: dbId },
  { type: "plain_text", name: "EMAIL_FROM", text: "sign-in@notify.example.com" },
  { type: "send_email", name: "EMAIL" },
  { type: "secret_text", name: "AUTH_SECRET" },
];
const hostDeployed = (over: Partial<Extract<WorkerState, { state: "deployed" }>> = {}) => ({
  state: "deployed" as const,
  tag: undefined,
  bindings: hostBindings,
  secrets: ["OPERATOR_TOKEN"],
  ...over,
});
const identityDeployed = (over: Partial<Extract<WorkerState, { state: "deployed" }>> = {}) => ({
  state: "deployed" as const,
  tag: undefined,
  bindings: identityBindings,
  secrets: ["AUTH_SECRET"],
  ...over,
});
const sender = { domain: "notify.example.com", enabled: true };
/** An account holding the example installation, its IDs pinned. */
const installed: AccountState = {
  applied: [],
  extraRoutes: [],
  routes: [],
  host: hostDeployed(),
  identity: identityDeployed(),
  kv: [{ id: kvId, title: "bricole-oauth" }],
  d1: [{ uuid: dbId, name: "bricole-identity" }],
  sender,
};
/** An account holding none of it. */
const empty: AccountState = {
  applied: [],
  extraRoutes: [],
  routes: [],
  host: { state: "absent" },
  identity: { state: "absent" },
  kv: [],
  d1: [],
  sender,
};

function input(file: Config, flags: Flags, account: AccountState): PlanInput {
  return {
    config: file,
    passThrough: "bricole-operator wrangler --config ../my-host/bricole.jsonc --",
    host: generateHost(hostTemplate, file),
    identity: generateIdentity(identityTemplate, file),
    flags,
    migrations: identityWorker(file) ? ["0001_auth.sql"] : [],
    release: "host-v0.2.0",
    commit: "2222222222222222222222222222222222222222",
    message: "bricole-operator deploy of 2222222222222222222222222222222222222222",
    source: "checkout",
    ancestorOfTarget: () => undefined,
    supplied: new Set(),
    account,
  };
}

const plan = (file: Config, flags: Flags, account: AccountState) =>
  planDeploy(input(file, flags, account));

const uploads = (result: ReturnType<typeof plan>, role: "host" | "identity") => {
  const step = result.steps.find((s) => s.kind === "deploy" && s.role === role);
  return step?.kind === "deploy" ? step.secrets.map((u) => `${u.name}:${u.reason}`) : undefined;
};

test("--new on the fictional example creates both resources, generates three secrets and deploys the identity Worker first", () => {
  const result = plan(config(), fresh, empty);
  expect(result.refusals).toEqual([]);
  expect(result.warnings).toEqual([]);
  expect(result.steps.map((s) => (s.kind === "deploy" ? `deploy ${s.worker}` : s.kind))).toEqual([
    "create-kv",
    "create-d1",
    "migrate-d1",
    "deploy bricole-identity",
    "deploy bricole",
    "check",
  ]);
  expect(uploads(result, "identity")).toEqual(["AUTH_SECRET:first deploy"]);
  expect(uploads(result, "host")).toEqual([
    "OPERATOR_TOKEN:first deploy",
    "SETUP_CODE:first deploy",
  ]);
});

test("re-running on an account that holds the installation deploys and uploads nothing new", () => {
  const result = plan(pinned(), upgrade, installed);
  expect(result.refusals).toEqual([]);
  expect(result.warnings).toEqual([]);
  expect(result.steps.map((s) => s.kind)).toEqual(["migrate-d1", "deploy", "deploy", "check"]);
  expect(uploads(result, "host")).toEqual([]);
  expect(uploads(result, "identity")).toEqual([]);
});

const accessFile = (overrides: Wrangler = {}) =>
  config({
    identity: {
      provider: "access",
      access: { teamDomain: "https://example.cloudflareaccess.com", audience: "aud-fictional" },
    },
    ...overrides,
  });

test("an Access host uploads its team domain and AUD from the file, and has no identity Worker", () => {
  const access = accessFile();
  const result = plan(access, fresh, { ...empty, identity: undefined, sender: undefined });
  expect(result.refusals).toEqual([]);
  expect(result.steps.map((s) => s.kind)).toEqual(["create-kv", "deploy", "check"]);
  expect(uploads(result, "host")).toEqual([
    "OPERATOR_TOKEN:first deploy",
    "SETUP_CODE:first deploy",
    "ACCESS_TEAM_DOMAIN:first deploy",
    "ACCESS_AUD:first deploy",
  ]);
  const step = result.steps.find((s) => s.kind === "deploy");
  const aud =
    step?.kind === "deploy" ? step.secrets.find((u) => u.name === "ACCESS_AUD") : undefined;
  expect(aud?.need.from === "file" && aud.need.value(access)).toBe("aud-fictional");
});

const managed = {
  tenancy: { domain: "example.org" },
  domains: { host: "control.example.org", apps: "example.com" },
};

test("a managed install creates no global admin claim and verifies the control origin without OAuth", async () => {
  const file = accessFile(managed);
  const result = plan(file, fresh, empty);
  expect(result.refusals).toEqual([]);
  expect(result.classes).toEqual([
    "bricole Durable Object classes: absent → Artifact, Directory, HostRegistry.",
  ]);
  expect(result.steps.map((s) => s.kind)).toEqual(["create-kv", "deploy", "check"]);
  expect(uploads(result, "host")).toEqual([
    "OPERATOR_TOKEN:first deploy",
    "ACCESS_TEAM_DOMAIN:first deploy",
    "ACCESS_AUD:first deploy",
  ]);
  const lines = describeSteps(
    result,
    file,
    { host: "bricole.json", identity: undefined },
    "tag",
    "message",
  ).join("\n");
  expect(lines).toContain("https://control.example.org/healthz");
  expect(lines).not.toMatch(/\/setup|setup code|oauth-authorization-server/i);
  const manual = manualSteps(file, "bricole.jsonc").join("\n");
  expect(manual).toContain("example.org's DNS");
  expect(manual).toContain("example.com's DNS");
  expect(manual).toContain("*.example.org/auth/access");

  const urls: string[] = [];
  const get = async (url: string) => {
    urls.push(url);
    return url.endsWith("/healthz")
      ? new Response("ok")
      : Response.json({ issuer: "https://wrong.example.org" });
  };
  expect(await verifyHost(file, get)).toBe(true);
  expect(urls).toEqual(["https://control.example.org/healthz"]);
  expect(await verifyHost(accessFile(), get)).toBe(false);
  expect(urls.at(-1)).toBe("https://bricole.example.com/.well-known/oauth-authorization-server");
});

const promote = { ...upgrade, promote: true };
const promotedFile = pinned({
  tenancy: {
    domain: "workspaces.example",
    monthlyQuota: { creates: 20, publishes: null, uploadBytes: 5000 },
    promotion: {
      apps: "runtime.example",
      access: { teamDomain: "https://tenant.cloudflareaccess.com", audience: "managed-audience" },
    },
  },
});
const originalBindings: Binding[] = [
  ...hostBindings,
  { type: "plain_text", name: "HOST_DOMAIN", text: "bricole.example.com" },
  { type: "plain_text", name: "APPS_DOMAIN", text: "example.com" },
  { type: "plain_text", name: "APPS_LABEL_SUFFIX", text: "" },
  { type: "json", name: "PUBLIC_WEBSITE_HOSTS", json: {} },
];
const originalAccount: AccountState = {
  ...installed,
  host: hostDeployed({ bindings: originalBindings, secrets: ["OPERATOR_TOKEN", "CREATORS"] }),
  routes: ["bricole.example.com", "*.example.com/*"].map((pattern) => ({
    pattern,
    owner: "bricole",
  })),
};
const promotedAccount: AccountState = {
  ...originalAccount,
  host: hostDeployed({
    bindings: [
      ...originalBindings,
      { type: "plain_text", name: "MANAGED_DOMAIN", text: "workspaces.example" },
      { type: "plain_text", name: "MANAGED_APPS_DOMAIN", text: "runtime.example" },
      { type: "durable_object_namespace", name: "HOST_REGISTRY", class_name: "HostRegistry" },
    ],
    secrets: ["OPERATOR_TOKEN", "CREATORS", "MANAGED_ACCESS_TEAM_DOMAIN", "MANAGED_ACCESS_AUD"],
  }),
};

test("promotion preserves an email installation, adds just HostRegistry and checks both origins", async () => {
  const result = plan(promotedFile, promote, originalAccount);
  expect(result.refusals).toEqual([]);
  expect(result.warnings.join("\n")).toContain(
    "existing OPERATOR_TOKEN will administer every workspace",
  );
  expect(result.warnings.join("\n")).toContain(
    "creates 20, publishes unlimited, upload bytes 5000",
  );
  expect(result.warnings.join("\n")).not.toContain("per UTC minute");
  const tenancy = promotedFile.tenancy && { ...promotedFile.tenancy, appRunsPerMinute: 0 };
  expect(
    plan({ ...promotedFile, tenancy }, promote, originalAccount).warnings.join("\n"),
  ).toContain("limited to 0 app runs per UTC minute");
  expect(result.classes[0]).toContain("Artifact, Directory → Artifact, Directory, HostRegistry");
  expect(uploads(result, "host")).toEqual([
    "MANAGED_ACCESS_TEAM_DOMAIN:missing",
    "MANAGED_ACCESS_AUD:missing",
  ]);
  expect(uploads(result, "identity")).toEqual([]);
  const urls: string[] = [];
  expect(
    await verifyHost(promotedFile, async (url) => {
      urls.push(url);
      return url.endsWith("/healthz")
        ? new Response("ok")
        : Response.json({ issuer: "https://bricole.example.com" });
    }),
  ).toBe(true);
  expect(urls).toEqual([
    "https://bricole.example.com/healthz",
    "https://control.workspaces.example/healthz",
    "https://bricole.example.com/.well-known/oauth-authorization-server",
  ]);
  expect(
    await verifyHost(promotedFile, async () => Response.json({ issuer: "https://wrong.example" })),
  ).toBe(false);
  expect(plan(promotedFile, upgrade, promotedAccount).refusals).toEqual([]);
  expect(uploads(plan(promotedFile, accepted, promotedAccount), "host")).toEqual([]);
});

test("no flag can promote an absent, managed, partial or incompatible original or demote it", () => {
  for (const [file, flags, account] of [
    [promotedFile, fresh, empty],
    [promotedFile, upgrade, originalAccount],
    [promotedFile, accepted, originalAccount],
    [promotedFile, promote, promotedAccount],
    [pinned(), promote, originalAccount],
    [pinned(), accepted, promotedAccount],
    [promotedFile, promote, { ...originalAccount, routes: [] }],
    [promotedFile, promote, { ...originalAccount, extraRoutes: ["omitted.example"] }],
    [promotedFile, promote, { ...originalAccount, identity: identityDeployed({ secrets: [] }) }],
    [
      promotedFile,
      promote,
      {
        ...originalAccount,
        host: hostDeployed({
          bindings: originalBindings,
          secrets: ["OPERATOR_TOKEN", "SETUP_CODE"],
        }),
      },
    ],
    [
      promotedFile,
      accepted,
      {
        ...promotedAccount,
        identity: identityDeployed({ bindings: identityBindings.filter((b) => b.name !== "DB") }),
      },
    ],
  ] as const) {
    const result = plan(file, flags, account);
    expect(result.refusals.length).toBeGreaterThan(0);
    expect(result.steps).toEqual([]);
  }
  for (const [name, change] of [
    ["HOST_DOMAIN", { text: "else.example.com" }],
    ["APPS_DOMAIN", { text: "else.example" }],
    ["APPS_LABEL_SUFFIX", { text: "-else" }],
    ["PUBLIC_WEBSITE_HOSTS", { json: { "www.example.com": "other" } }],
    ["DIRECTORY", { script_name: "foreign" }],
    ["ARTIFACTS", { name: "OLD" }],
    ["IDENTITY", { service: "other" }],
    ["OAUTH_KV", { namespace_id: "0".repeat(32) }],
    ["SIGN_IN_PROVIDER", { text: "oidc" }],
  ] as const) {
    const bindings = originalBindings.map((b) => (b.name === name ? { ...b, ...change } : b));
    const result = plan(promotedFile, promote, {
      ...originalAccount,
      host: hostDeployed({ bindings }),
    });
    expect(result.refusals.length, name).toBeGreaterThan(0);
    expect(result.steps).toEqual([]);
  }
  for (const name of [
    "MANAGED_DOMAIN",
    "MANAGED_TRUSTED_APPS",
    "MANAGED_OWNER_SUBJECT",
    "MANAGED_ACCESS_AUD",
    "HOST_REGISTRY",
    "CLOUDFLARE_ANALYTICS_TOKEN",
    "DEV_SIGNIN",
  ]) {
    const host = hostDeployed({
      bindings: [...originalBindings, { type: "plain_text", name, text: "stale" }],
    });
    expect(plan(promotedFile, promote, { ...originalAccount, host }).steps, name).toEqual([]);
  }
});

const googleConfig = (database?: string, existing = false) =>
  accessFile({
    ...managed,
    ...(existing ? { resources: { oauthKv: kvId } } : {}),
    tenancy: {
      ...managed.tenancy,
      google: {
        service: { worker: "bricole-google", database, secret: { secret: "AUTH_SECRET" } },
        clientId: "fictional",
        clientSecret: { secret: "OIDC_CLIENT_SECRET" },
      },
    },
  });
const managedHost = (extra: Binding[] = []) =>
  hostDeployed({
    bindings: [
      ...hostBindings.filter(
        (b) => !["IDENTITY", "SIGN_IN_PROVIDER", "HOST_DOMAIN"].includes(b.name),
      ),
      { type: "plain_text", name: "SIGN_IN_PROVIDER", text: "access" },
      { type: "plain_text", name: "HOST_DOMAIN", text: managed.domains.host },
      { type: "plain_text", name: "APPS_DOMAIN", text: managed.domains.apps },
      { type: "plain_text", name: "MANAGED_DOMAIN", text: managed.tenancy.domain },
      { type: "durable_object_namespace", name: "HOST_REGISTRY", class_name: "HostRegistry" },
      ...extra,
    ],
    secrets: ["OPERATOR_TOKEN", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD"],
  });
const authOrigin = { type: "plain_text", name: "MANAGED_GOOGLE", text: "auth.example.org" };
const googleBinding = {
  type: "service",
  name: "GOOGLE_IDENTITY",
  service: "bricole-google",
  environment: "production",
};
const googleService = identityDeployed({
  bindings: [
    { type: "d1", name: "DB", id: dbId },
    { type: "plain_text", name: "HOST_ORIGIN", text: "https://auth.example.org" },
    { type: "plain_text", name: "OIDC_ISSUER", text: "https://accounts.google.com" },
    { type: "plain_text", name: "OIDC_CLIENT_ID", text: "fictional" },
  ],
  secrets: ["AUTH_SECRET", "OIDC_CLIENT_SECRET"],
});
const withGoogle = {
  ...installed,
  host: managedHost([authOrigin, googleBinding]),
  identity: googleService,
  d1: [{ uuid: dbId, name: "bricole-google" }],
  applied: ["0001_auth.sql"],
};
const googleInstalled = googleConfig(dbId, true);

test("managed Google installs its own D1 and secrets, and checks both fixed origins", async () => {
  const file = googleConfig();
  const missing = plan(file, fresh, empty);
  expect(missing.refusals.join()).toContain("bricole-google needs the secret OIDC_CLIENT_SECRET");
  expect(missing.steps).toEqual([]);
  const result = planDeploy({
    ...input(file, fresh, empty),
    supplied: new Set(["OIDC_CLIENT_SECRET"]),
  });
  expect(result.refusals).toEqual([]);
  expect(result.steps.map((s) => (s.kind === "deploy" ? s.worker : s.kind))).toEqual([
    "create-kv",
    "create-d1",
    "migrate-d1",
    "bricole-google",
    "bricole",
    "check",
  ]);
  const values = resolveSecrets(
    result,
    file,
    { OIDC_CLIENT_SECRET: "fictional-secret" },
    () => "generated",
  );
  expect(values.get("identity")).toEqual({
    AUTH_SECRET: "generated",
    OIDC_CLIENT_SECRET: "fictional-secret",
  });
  expect(values.get("host")).toEqual({
    OPERATOR_TOKEN: "generated",
    ACCESS_TEAM_DOMAIN: "https://example.cloudflareaccess.com",
    ACCESS_AUD: "aud-fictional",
  });
  const steps = describeSteps(
    result,
    file,
    { host: "host.json", identity: "identity.json" },
    "tag",
    "message",
  ).join("\n");
  expect(steps).toContain("tenancy.google.service.database");
  expect(steps).toContain("https://auth.example.org/healthz");
  expect(steps).not.toMatch(/fictional-secret|SETUP_CODE/);
  const manual = manualSteps(file, "bricole.jsonc").join("\n");
  expect(manual).toContain("*.example.org/auth/access");
  expect(manual).toContain("https://auth.example.org/auth/oidc/callback/oidc");
  expect(manual).not.toContain("control.example.org/auth");
  const urls: string[] = [];
  expect(
    await verifyHost(file, async (url) => {
      urls.push(url);
      return new Response(url.includes("control.") ? "ok" : "missing");
    }),
  ).toBe(false);
  expect(urls).toEqual(["https://control.example.org/healthz", "https://auth.example.org/healthz"]);
  const bound = withCreated(file, placeholders.kv, placeholders.d1);
  const final = generateIdentity(identityTemplate, bound);
  assertBound({ host: generateHost(hostTemplate, bound), identity: final });
  expect(final && substitute(final, { d1: dbId })["d1_databases"]).toEqual([
    { binding: "DB", database_name: "bricole-google", database_id: dbId },
  ]);
  expect(file.tenancy?.google?.service.database).toBeUndefined();
});

test("adding Google to managed Access creates only its private resources and keeps Access credentials", () => {
  const file = googleConfig(undefined, true);
  const before = {
    ...empty,
    kv: installed.kv,
    host: managedHost(),
    authOrigin: "available" as const,
  };
  const result = planDeploy({
    ...input(file, upgrade, before),
    supplied: new Set(["OIDC_CLIENT_SECRET"]),
  });
  expect(result.refusals).toEqual([]);
  expect(result.steps.map((s) => s.kind)).toEqual([
    "create-d1",
    "migrate-d1",
    "deploy",
    "deploy",
    "check",
  ]);
  expect(uploads(result, "host")).toEqual([]);
  expect(uploads(result, "identity")).toEqual([
    "AUTH_SECRET:first deploy",
    "OIDC_CLIENT_SECRET:first deploy",
  ]);
  const unread = planDeploy({
    ...input(file, upgrade, { ...before, identity: undefined }),
    supplied: new Set(["OIDC_CLIENT_SECRET"]),
  });
  expect(unread.refusals.join()).toContain("account state was not read");
  const interrupted = { ...withGoogle, host: managedHost(), authOrigin: "available" as const };
  expect(plan(file, accepted, interrupted).refusals.join()).toContain(
    "tenancy.google.service.database",
  );
  expect(plan(googleInstalled, upgrade, interrupted).refusals.join()).toContain(
    "A Worker named bricole-google exists",
  );
  expect(plan(googleInstalled, accepted, interrupted).refusals).toEqual([]);
  const again = planDeploy({
    ...input(googleInstalled, upgrade, withGoogle),
    supplied: new Set(["OIDC_CLIENT_SECRET"]),
  });
  expect(again.refusals).toEqual([]);
  expect(uploads(again, "identity")).toEqual([]);
  expect(uploads(again, "host")).toEqual([]);
  expect(again.steps.map((s) => s.kind)).toEqual(["deploy", "deploy", "check"]);
});

test("managed upgrades never remove Google, adopt another service or rebind an identity database", () => {
  const access = accessFile({ ...managed, resources: { oauthKv: kvId } });
  expect(plan(access, accepted, withGoogle).refusals.join()).toContain("GOOGLE_IDENTITY");
  for (const extra of [
    [authOrigin],
    [googleBinding],
    [authOrigin, { ...googleBinding, service: "other" }],
    [authOrigin, { ...googleBinding, environment: "staging" }],
    [{ ...authOrigin, text: "auth.example.net" }, googleBinding],
    [authOrigin, googleBinding, { type: "service", name: "IDENTITY", service: "other" }],
    [
      authOrigin,
      googleBinding,
      { type: "plain_text", name: "MANAGED_SLUG_SUFFIX", text: "-pilot" },
    ],
  ]) {
    const result = plan(googleInstalled, accepted, { ...withGoogle, host: managedHost(extra) });
    expect(result.verdict).toBe("Refused");
    expect(result.steps).toEqual([]);
  }
  const anotherDb = "11111111-1111-4111-8111-111111111111";
  const rebind = plan(googleConfig(anotherDb, true), accepted, {
    ...withGoogle,
    d1: [...withGoogle.d1, { name: "other", uuid: anotherDb }],
  });
  expect(rebind.refusals.join()).toContain("DB differs");
  const lost = plan(googleInstalled, accepted, {
    ...withGoogle,
    identity: { ...googleService, secrets: [] },
  });
  expect(lost.refusals.join()).toContain("has no AUTH_SECRET");
  expect(lost.refusals.join()).toContain("needs the secret OIDC_CLIENT_SECRET");
  for (const removed of googleService.bindings) {
    const bindings = googleService.bindings.filter((b) => b !== removed);
    const identity = { ...googleService, bindings };
    expect(plan(googleInstalled, accepted, { ...withGoogle, identity }).verdict).toBe("Refused");
  }
  expect(plan(googleConfig(undefined, true), accepted, withGoogle).refusals.join()).toContain(
    "tenancy.google.service.database is required",
  );
  expect(
    plan(googleInstalled, accepted, { ...withGoogle, identity: { state: "absent" } }).verdict,
  ).toBe("Refused");
});

const organization = { issuer: "https://id.example", worker: "existing-private-worker" };
const organizationBindings: Binding[] = [
  { type: "plain_text", name: "MANAGED_ORGANIZATION_ISSUER", text: organization.issuer },
  {
    type: "service",
    name: "ORGANIZATION_IDENTITY",
    service: organization.worker,
    environment: "production",
  },
];
const organizationFile = (change: Wrangler = {}, overrides: Wrangler = {}) =>
  accessFile({
    ...managed,
    resources: { oauthKv: kvId },
    tenancy: { ...managed.tenancy, organization: { ...organization, ...change } },
    ...overrides,
  });

test("an organization's adapter is bound but never deployed, and must already be running", () => {
  const install = organizationFile({}, { resources: undefined });
  const result = plan(install, fresh, { ...empty, organization: "deployed" });
  expect(result.refusals).toEqual([]);
  expect(result.steps.map((s) => (s.kind === "deploy" ? s.worker : s.kind))).toEqual([
    "create-kv",
    "bricole",
    "check",
  ]);
  for (const state of [undefined, "absent", "undeployed"] as const) {
    const refused = plan(install, accepted, { ...empty, organization: state });
    expect(refused.refusals.join()).toContain("existing-private-worker");
    expect(refused.steps).toEqual([]);
  }
  expect(manualSteps(install, "bricole.jsonc").join("\n")).toContain("existing-private-worker");
  // An existing managed host opts in on an upgrade, then upgrades unchanged.
  for (const extra of [[], organizationBindings]) {
    const upgraded = plan(organizationFile(), upgrade, {
      ...installed,
      host: managedHost(extra),
      organization: "deployed",
    });
    expect(upgraded.refusals).toEqual([]);
    expect(upgraded.steps.map((s) => s.kind)).toEqual(["deploy", "check"]);
  }
});

const organizationPlan = (file: Config, bindings: Binding[]) =>
  plan(file, accepted, {
    ...installed,
    host: managedHost(bindings),
    organization: "deployed",
    authOrigin: "available",
  });

test("only an existing organization installation can retain a provisioning secret", () => {
  const name = "PROVISIONING_TOKEN";
  expect(refusalConditions(organizationFile(), accepted, "checkout").join()).toContain(name);
  const secret = { type: "secret_text", name };
  const planned = (bindings: Binding[], present: boolean) => {
    const host = managedHost(bindings);
    return plan(organizationFile(), accepted, {
      ...installed,
      host: { ...host, secrets: present ? [...host.secrets, name] : host.secrets },
      organization: "deployed",
    });
  };
  expect(planned([...organizationBindings, secret], true).refusals).toEqual([]);
  for (const result of [
    planned([secret], true),
    planned([], true),
    planned([...organizationBindings, secret], false),
    planned([...organizationBindings, { type: "plain_text", name }], false),
    planned([...organizationBindings, { type: "plain_text", name }], true),
  ]) {
    expect(result.refusals.join()).toContain("remove PROVISIONING_TOKEN");
    expect(result.steps).toEqual([]);
  }
});

test("no flag can remove or change a deployed organization's issuer or Worker", () => {
  const [issuer, service] = organizationBindings as [Binding, Binding];

  for (const [file, bindings] of [
    [accessFile({ ...managed, resources: { oauthKv: kvId } }), organizationBindings],
    [googleConfig(dbId, true), organizationBindings],
    [organizationFile({ issuer: "https://other.example" }), organizationBindings],
    [organizationFile({ worker: "other-worker" }), organizationBindings],
    [organizationFile(), [issuer]],
    [organizationFile(), [service]],
    [organizationFile(), [{ ...issuer, type: "secret_text" }, service]],
    [organizationFile(), [issuer, { ...service, environment: "staging" }]],
    [organizationFile(), [issuer, { ...service, entrypoint: "Other" }]],
  ] as const) {
    const result = organizationPlan(file, [...bindings]);
    expect(result.refusals.join()).toContain("ORGANIZATION_IDENTITY must match");
    expect(result.steps).toEqual([]);
  }
  expect(
    organizationPlan(organizationFile(), [authOrigin, googleBinding]).refusals.join(),
  ).toContain("GOOGLE_IDENTITY must match");
  expect(
    organizationPlan(organizationFile(), [
      ...organizationBindings,
      { type: "plain_text", name: "MANAGED_ORGANIZATION_ID", text: "stale" },
    ]).refusals.join(),
  ).toContain("remove MANAGED_ORGANIZATION_ID");
  const single = accessFile({ resources: { oauthKv: kvId } });
  for (const binding of organizationBindings)
    expect(
      plan(single, accepted, {
        ...installed,
        host: hostDeployed({ bindings: [...hostBindings, binding] }),
      }).refusals.join(),
    ).toContain("cannot switch");
});

test("a promotion can add an organization during the transition or afterwards", () => {
  const file = pinned({ tenancy: { ...promotedFile.tenancy, organization } });
  const running = { organization: "deployed" } as const;
  const first = plan(file, promote, { ...originalAccount, ...running });
  expect(first.refusals).toEqual([]);
  expect(first.steps.filter((s) => s.kind === "deploy").map((s) => s.worker)).toEqual([
    "bricole-identity",
    "bricole",
  ]);
  expect(generateHost(hostTemplate, file)["services"]).toEqual([
    { binding: "IDENTITY", service: "bricole-identity" },
    { binding: "ORGANIZATION_IDENTITY", service: organization.worker },
  ]);
  const live = promotedAccount.host as ReturnType<typeof hostDeployed>;
  const host = hostDeployed({
    ...live,
    bindings: [...live.bindings, ...organizationBindings],
  });
  expect(plan(file, upgrade, { ...promotedAccount, ...running }).refusals).toEqual([]);
  expect(plan(file, upgrade, { ...promotedAccount, ...running, host }).refusals).toEqual([]);
  expect(plan(promotedFile, accepted, { ...promotedAccount, host }).refusals.join()).toContain(
    "ORGANIZATION_IDENTITY must match",
  );
  const stale = hostDeployed({ bindings: [...originalBindings, organizationBindings[1]!] });
  expect(plan(file, promote, { ...originalAccount, ...running, host: stale }).steps).toEqual([]);
});

test("managed upgrades cannot move a zone or add or remove trust, even with --accept-change", () => {
  const resources = { oauthKv: kvId };
  const domain = managed.tenancy.domain;
  const shared = accessFile({
    resources,
    domains: { ...managed.domains, apps: domain },
    tenancy: { domain, trustedApps: true },
  });
  const split = accessFile({ ...managed, resources });
  const live = managedHost();
  const sharedHost = hostDeployed({
    ...live,
    bindings: [
      ...live.bindings.map((b) => (b.name === "APPS_DOMAIN" ? { ...b, text: domain } : b)),
      { type: "plain_text", name: "MANAGED_TRUSTED_APPS", text: "true" },
    ],
  });
  const check = (file: Config, host: typeof live) =>
    plan(file, accepted, { ...empty, kv: installed.kv, host });
  expect(plan(shared, fresh, empty).warnings.join()).toContain("trusted apps");
  expect(check(shared, sharedHost).refusals).toEqual([]);
  expect(check(split, sharedHost).refusals.join()).toContain("MANAGED_TRUSTED_APPS");
  expect(check(shared, live).refusals.join()).toContain("MANAGED_TRUSTED_APPS");
  const moved = accessFile({
    ...managed,
    resources,
    domains: { ...managed.domains, apps: "elsewhere.example" },
  });
  expect(check(moved, live).refusals.join()).toContain("APPS_DOMAIN");
});

test("public websites that were turned off reopen only on an explicit true, never by omission", () => {
  const resources = { oauthKv: kvId };
  const check = (publicWebsites: boolean | undefined, deployed?: Partial<Binding>) => {
    const file = accessFile({
      ...managed,
      resources,
      tenancy: { ...managed.tenancy, publicWebsites },
    });
    const host = managedHost(
      deployed && [
        { type: "plain_text", name: "MANAGED_PUBLIC_WEBSITES", text: "false", ...deployed },
      ],
    );
    return plan(file, accepted, { ...empty, kv: installed.kv, host });
  };
  // Off, or a value the host refuses to run on: neither may be lost by leaving the key out.
  for (const deployed of [{}, { text: "off" }, { type: "json", json: true }]) {
    const omitted = check(undefined, deployed);
    expect(omitted.refusals.join()).toContain("omits tenancy.publicWebsites");
    expect(omitted.steps).toEqual([]);
    const on = check(true, deployed);
    expect(on.refusals).toEqual([]);
    expect(on.warnings.join()).toContain("serves every website that was live");
    expect(check(false, deployed)).toMatchObject({ refusals: [], warnings: [] });
  }
  for (const deployed of [undefined, { text: "true" }]) {
    for (const wanted of [undefined, true])
      expect(check(wanted, deployed)).toMatchObject({ refusals: [], warnings: [] });
    const off = check(false, deployed);
    expect(off.refusals).toEqual([]);
    expect(off.warnings.join()).toContain("public websites offline");
  }
});

test("even --accept-change cannot switch tenancy, borrow a registry or keep Worker-wide bootstrap secrets", () => {
  const resources = { oauthKv: kvId };
  const file = accessFile({ ...managed, resources });
  const single = accessFile({ resources });
  const common = [
    ...hostBindings.filter(
      (b) => !["IDENTITY", "SIGN_IN_PROVIDER", "HOST_DOMAIN"].includes(b.name),
    ),
    { type: "plain_text", name: "SIGN_IN_PROVIDER", text: "access" },
    { type: "plain_text", name: "HOST_DOMAIN", text: managed.domains.host },
    { type: "plain_text", name: "APPS_DOMAIN", text: managed.domains.apps },
  ];
  const domain = { type: "plain_text", name: "MANAGED_DOMAIN", text: managed.tenancy.domain };
  const registry = {
    type: "durable_object_namespace",
    name: "HOST_REGISTRY",
    class_name: "HostRegistry",
  };
  const state = (bindings: Binding[], secrets: string[] = []) => ({
    ...installed,
    host: hostDeployed({
      bindings: [...common, ...bindings],
      secrets: ["OPERATOR_TOKEN", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD", ...secrets],
    }),
  });
  expect(plan(file, upgrade, state([domain, registry])).refusals).toEqual([]);
  expect(plan(single, accepted, state([domain, registry])).refusals.join()).toContain(
    "cannot switch",
  );
  expect(plan(single, accepted, state([domain])).refusals.join()).toContain("cannot switch");
  expect(plan(single, accepted, state([], ["MANAGED_DOMAIN"])).refusals.join()).toContain(
    "cannot switch",
  );
  for (const bindings of [
    [],
    [domain],
    [registry],
    [{ ...domain, text: "other.example.org" }, registry],
    [{ ...domain, type: "secret_text" }, registry],
    [domain, { ...registry, script_name: "other" }],
    [domain, { ...registry, name: "OTHER" }],
  ]) {
    const result = plan(file, accepted, state(bindings));
    expect(result.refusals.join()).toMatch(/MANAGED_DOMAIN|HOST_REGISTRY/);
    expect(result.steps).toEqual([]);
  }
  for (const name of ["CREATORS", "SETUP_CODE", "CLOUDFLARE_ANALYTICS_TOKEN"])
    expect(plan(file, accepted, state([domain, registry], [name])).refusals.join()).toContain(name);
});

test("the Worker must exist, or --new must say it does not", () => {
  expect(plan(pinned(), fresh, installed).refusals).toContainEqual(
    expect.stringContaining("A Worker named bricole exists"),
  );
  expect(
    plan(pinned(), upgrade, { ...installed, host: { state: "absent" } }).refusals,
  ).toContainEqual(expect.stringContaining("No Worker named bricole"));
});

test("a Worker with no active deployment is refused with the recovery that keeps its secrets", () => {
  const recovery = expect.stringMatching(
    /bricole exists but has no active deployment.*versions list --name bricole.*versions deploy <version-id>@100% --name bricole --yes/,
  );
  expect(plan(pinned(), upgrade, { ...installed, host: { state: "undeployed" } }).refusals).toEqual(
    [recovery],
  );
  expect(
    plan(pinned(), fresh, {
      ...empty,
      host: { state: "undeployed" },
      kv: installed.kv,
      d1: installed.d1,
    }).refusals,
  ).toEqual([recovery]);
  expect(
    plan(pinned(), upgrade, { ...installed, identity: { state: "undeployed" } }).refusals,
  ).toEqual([expect.stringContaining("bricole-identity exists but has no active deployment")]);
});

test("--new refuses legacyMigrations", () => {
  const legacy = config({ legacyMigrations: [{ tag: "v1", new_sqlite_classes: ["Artifact"] }] });
  expect(plan(legacy, fresh, empty).refusals).toContainEqual(
    expect.stringContaining("legacyMigrations"),
  );
});

test("--new never adopts a resource or identity Worker by its derived name", () => {
  const result = plan(config(), fresh, {
    ...empty,
    kv: [{ id: kvId, title: "bricole-oauth" }],
    d1: [{ uuid: dbId, name: "bricole-identity" }],
    identity: identityDeployed(),
  });
  expect(result.refusals).toEqual([
    expect.stringContaining("A KV namespace titled bricole-oauth exists"),
    expect.stringContaining("A D1 database named bricole-identity exists"),
    expect.stringContaining("A Worker named bricole-identity exists"),
    // That Worker binds a database the file does not name, which the guard also reports.
    expect.stringContaining("bricole-identity: the DB database"),
  ]);
  expect(result.steps.some((s) => s.kind === "create-kv" || s.kind === "create-d1")).toBe(false);
});

test("--new with --accept-change resumes an interrupted first run without regenerating AUTH_SECRET", () => {
  const result = plan(
    pinned(),
    { new: true, acceptChange: true },
    { ...empty, identity: identityDeployed(), kv: installed.kv, d1: installed.d1 },
  );
  expect(result.refusals).toEqual([]);
  expect(uploads(result, "identity")).toEqual([]);
});

test("an upgrade refuses a resource missing from the file or from the account", () => {
  expect(plan(config(), upgrade, installed).refusals).toEqual([
    expect.stringContaining("resources.oauthKv is required on an upgrade"),
    expect.stringContaining("identity.service.database is required on an upgrade"),
    // Without the IDs, the generated bindings differ from the deployed ones too.
    expect.stringContaining("bricole: the OAUTH_KV namespace"),
    expect.stringContaining("bricole-identity: the DB database"),
  ]);
  expect(plan(pinned(), upgrade, { ...installed, kv: [], d1: [] }).refusals).toEqual([
    `resources.oauthKv ${kvId} is not a KV namespace in account 0123456789abcdef0123456789abcdef.`,
    `identity.service.database ${dbId} is not a D1 database in account 0123456789abcdef0123456789abcdef.`,
  ]);
});

test("an upgrade refuses a missing identity Worker, --accept-change included: a new identity service is a fresh install", () => {
  for (const flags of [upgrade, accepted]) {
    const result = plan(pinned(), flags, { ...installed, identity: { state: "absent" } });
    expect(result.refusals).toEqual([
      expect.stringContaining(
        "Adding or replacing an identity service is not an upgrade: it is done as a fresh install",
      ),
    ]);
  }
});

test("a change to OAUTH_KV, IDENTITY, SIGN_IN_PROVIDER, DB or OIDC_ISSUER is refused, each named, unless accepted", () => {
  const account: AccountState = {
    ...installed,
    host: hostDeployed({
      bindings: [
        { type: "durable_object_namespace", name: "ARTIFACTS", class_name: "Artifact" },
        { type: "durable_object_namespace", name: "DIRECTORY", class_name: "Directory" },
        {
          type: "kv_namespace",
          name: "OAUTH_KV",
          namespace_id: "0123456789abcdef0123456789abcdef",
        },
        { type: "service", name: "IDENTITY", service: "old-identity" },
        { type: "plain_text", name: "SIGN_IN_PROVIDER", text: "access" },
      ],
    }),
    identity: identityDeployed({
      bindings: [
        { type: "d1", name: "DB", id: "11111111-1111-4111-8111-111111111111" },
        { type: "plain_text", name: "OIDC_ISSUER", text: "https://idp.example.com" },
      ],
    }),
  };
  expect(plan(pinned(), upgrade, account).refusals).toEqual([
    expect.stringMatching(/^bricole: the OAUTH_KV namespace.*from 0123456789abcdef.* to fedcba/),
    expect.stringMatching(
      /^bricole: the IDENTITY service would change from old-identity to bricole-identity/,
    ),
    expect.stringMatching(/^bricole: SIGN_IN_PROVIDER.*from access to email/),
    expect.stringMatching(/^bricole-identity: the DB database.*to 00000000-0000-4000/),
    expect.stringMatching(
      /^bricole-identity: OIDC_ISSUER.*from https:\/\/idp.example.com to \(none\)/,
    ),
  ]);
  const result = plan(pinned(), accepted, account);
  expect(result.refusals).toEqual([]);
  expect(result.warnings).toHaveLength(5);
});

test("a guarded binding in a shape this release does not read is refused, --accept-change included", () => {
  const account: AccountState = {
    ...installed,
    host: hostDeployed({
      bindings: hostBindings.map((b) =>
        b.name === "OAUTH_KV" ? { type: "kv_namespace", name: "OAUTH_KV", id: kvId } : b,
      ),
    }),
  };
  for (const flags of [upgrade, accepted])
    expect(plan(pinned(), flags, account).refusals).toEqual([
      expect.stringContaining("bricole: the deployed OAUTH_KV binding is not in a shape"),
    ]);
});

test("the class set never changes: a deployed class missing, added or unreadable is refused, --accept-change included", () => {
  const withClasses = (classes: Binding[]): AccountState => ({
    ...installed,
    host: hostDeployed({
      bindings: [...hostBindings.filter((b) => b.type !== "durable_object_namespace"), ...classes],
    }),
  });
  const artifact = { type: "durable_object_namespace", name: "ARTIFACTS", class_name: "Artifact" };
  for (const flags of [upgrade, accepted]) {
    expect(plan(pinned(), flags, withClasses([artifact])).refusals).toEqual([
      "bricole binds the Durable Object classes Artifact; this release declares Artifact, Directory. This command never changes the class set; apply a class change by hand, outside it.",
    ]);
    expect(
      plan(
        pinned(),
        flags,
        withClasses([
          artifact,
          { type: "durable_object_namespace", name: "DIRECTORY", class_name: "Directory" },
          { type: "durable_object_namespace", name: "OLD", class_name: "Retired" },
        ]),
      ).refusals,
    ).toEqual([
      expect.stringContaining("binds the Durable Object classes Artifact, Directory, Retired"),
    ]);
    expect(
      plan(
        pinned(),
        flags,
        withClasses([artifact, { type: "durable_object_namespace", name: "DIRECTORY" }]),
      ).refusals,
    ).toEqual([expect.stringContaining("its deployed Durable Object bindings are not in a shape")]);
  }
  // A class another Worker owns is that Worker's, not this one's.
  expect(
    plan(
      pinned(),
      upgrade,
      withClasses([
        ...hostBindings.filter((b) => b.type === "durable_object_namespace"),
        {
          type: "durable_object_namespace",
          name: "REMOTE",
          class_name: "Other",
          script_name: "other-worker",
        },
      ]),
    ).refusals,
  ).toEqual([]);
});

test("exports that delete a class are refused, --accept-change included", () => {
  const file = pinned();
  const host = generateHost(hostTemplate, file);
  for (const flags of [upgrade, accepted]) {
    const deleting = {
      ...input(file, flags, installed),
      host: {
        ...host,
        exports: {
          ...(host["exports"] as Wrangler),
          Retired: { type: "durable-object", state: "deleted" },
        },
      },
    };
    expect(planDeploy(deleting).refusals).toEqual([
      "bricole: exports deletes the Durable Object class Retired and its stored data. This command never deletes a class; do it by hand.",
    ]);
  }
});

/** The example installation, its host at a given Durable Object migration tag. */
const at = (migrationTag: string | null | undefined) => ({
  ...installed,
  host: hostDeployed(migrationTag === undefined ? {} : { migrationTag }),
});

test("legacyMigrations deploys only when the Worker's tag is its last; a missing or pending tag is refused", () => {
  const legacy = [
    { tag: "v1", new_sqlite_classes: ["Artifact", "Directory"] },
    { tag: "v2", deleted_classes: ["Directory"] },
  ];
  const file = pinned({ legacyMigrations: legacy.slice(0, 1) });
  expect(plan(file, upgrade, at("v1")).refusals).toEqual([]);
  for (const flags of [upgrade, accepted]) {
    expect(plan(file, flags, at(null)).refusals).toEqual([
      expect.stringContaining(
        "migration tag is absent, which legacyMigrations (v1) does not contain",
      ),
    ]);
    expect(plan(file, flags, at("v9")).refusals).toEqual([
      expect.stringContaining("migration tag is v9, which legacyMigrations (v1) does not contain"),
    ]);
    expect(plan(pinned({ legacyMigrations: legacy }), flags, at("v1")).refusals).toEqual([
      "bricole is at migration tag v1; legacyMigrations would apply v2 (deletes Directory and its stored data). This command never changes the class set; apply a class change by hand, outside it.",
    ]);
  }
  expect(plan(file, upgrade, at(undefined)).refusals).toEqual([
    "bricole: its Durable Object migration tag was not read.",
  ]);
});

test("a missing generated secret is never regenerated; a missing SETUP_CODE is left gone", () => {
  const result = plan(pinned(), upgrade, {
    ...installed,
    host: hostDeployed({ secrets: [] }),
    identity: identityDeployed({ secrets: [] }),
  });
  expect(result.refusals).toEqual([
    "bricole-identity has no AUTH_SECRET, and the command never regenerates one. Set it with bricole-operator wrangler --config ../my-host/bricole.jsonc -- secret put AUTH_SECRET --name bricole-identity.",
    "bricole has no OPERATOR_TOKEN, and the command never regenerates one. Set it with bricole-operator wrangler --config ../my-host/bricole.jsonc -- secret put OPERATOR_TOKEN --name bricole.",
  ]);
});

test("an Access pair missing on an upgrade is uploaded from the file, and re-uploaded only with --accept-change", () => {
  const access = accessFile({ resources: { oauthKv: kvId } });
  const accessBindings: Binding[] = [
    ...hostBindings.filter((b) => b.name !== "IDENTITY" && b.name !== "SIGN_IN_PROVIDER"),
    { type: "plain_text", name: "SIGN_IN_PROVIDER", text: "access" },
  ];
  const account = (secrets: string[]): AccountState => ({
    ...installed,
    identity: undefined,
    sender: undefined,
    host: hostDeployed({ bindings: accessBindings, secrets }),
  });
  expect(uploads(plan(access, upgrade, account(["OPERATOR_TOKEN"])), "host")).toEqual([
    "ACCESS_TEAM_DOMAIN:missing",
    "ACCESS_AUD:missing",
  ]);
  const all = ["OPERATOR_TOKEN", "ACCESS_TEAM_DOMAIN", "ACCESS_AUD"];
  expect(plan(access, upgrade, account(all)).refusals).toEqual([]);
  expect(uploads(plan(access, upgrade, account(all)), "host")).toEqual([]);
  expect(uploads(plan(access, accepted, account(all)), "host")).toEqual([
    "ACCESS_TEAM_DOMAIN:--accept-change",
    "ACCESS_AUD:--accept-change",
  ]);
});

test("a generated variable under the name of a secret on that Worker is refused", () => {
  const result = plan(pinned(), upgrade, {
    ...installed,
    host: hostDeployed({ secrets: ["OPERATOR_TOKEN", "HOST_DOMAIN"] }),
  });
  expect(result.refusals).toEqual([
    "bricole: HOST_DOMAIN is a secret on the Worker and would be deployed as a variable, which deletes the secret.",
  ]);
});

test("a sender domain that does not send yet is refused with the command that enables it", () => {
  expect(
    plan(config(), fresh, { ...empty, sender: { domain: "notify.example.com", enabled: false } })
      .refusals,
  ).toEqual([
    "Email Sending is not enabled for notify.example.com. Enable it first; it adds DNS records you should see go in: bricole-operator wrangler --config ../my-host/bricole.jsonc -- email sending enable notify.example.com",
  ]);
});

test("an older release than either Worker runs is refused; another tag only warns", () => {
  expect(
    plan(pinned(), upgrade, { ...installed, host: hostDeployed({ tag: "host-v0.10.0" }) }).refusals,
  ).toEqual([
    "This checkout is host-v0.2.0 and bricole runs host-v0.10.0. Deploying an older release is refused.",
  ]);
  // An interrupted upgrade can leave the identity Worker ahead of the host.
  expect(
    plan(pinned(), upgrade, {
      ...installed,
      host: hostDeployed({ tag: "host-v0.1.0" }),
      identity: identityDeployed({ tag: "host-v0.3.0" }),
    }).refusals,
  ).toEqual([
    "This checkout is host-v0.2.0 and bricole-identity runs host-v0.3.0. Deploying an older release is refused.",
  ]);
  const other = plan(pinned(), upgrade, { ...installed, host: hostDeployed({ tag: "e38f0cf" }) });
  expect(other.refusals).toEqual([]);
  expect(other.warnings).toEqual([
    "bricole runs e38f0cf; its order relative to host-v0.2.0 is unknown.",
  ]);
});

test("every secret a generated configuration requires has a source in the provider table", () => {
  for (const file of [config(), accessFile()])
    expect(() => plan(file, fresh, { ...empty, identity: undefined })).not.toThrow();
});

test("a configuration without its KV or D1 ID is never deployed, and a created ID replaces only its placeholder", () => {
  const file = config();
  const host = generateHost(hostTemplate, file);
  const identity = generateIdentity(identityTemplate, file);
  expect(() => assertBound({ host, identity })).toThrow("OAUTH_KV has no ID");
  expect(() => assertBound({ host: generateHost(hostTemplate, pinned()), identity })).toThrow(
    "DB has no database ID",
  );
  const withPlaceholders = config({
    resources: { oauthKv: placeholders.kv },
    identity: { ...exampleIdentity, service: { ...exampleService, database: placeholders.d1 } },
  });
  const finalHost = generateHost(hostTemplate, withPlaceholders);
  const finalIdentity = generateIdentity(identityTemplate, withPlaceholders) ?? {};
  expect(() => assertBound({ host: finalHost, identity: finalIdentity })).not.toThrow();
  expect(substitute(finalHost, { kv: kvId })["kv_namespaces"]).toEqual([
    { binding: "OAUTH_KV", id: kvId },
  ]);
  expect(() => substitute(finalIdentity, { kv: kvId })).toThrow("created resource's ID is missing");
});

const oidcExampleFile = Bun.JSONC.parse(
  await Bun.file(join(root, "packages/operator/bricole.oidc.example.jsonc")).text(),
) as Wrangler;
const oidcIdentity = oidcExampleFile["identity"] as Wrangler;
const oidcFile = (overrides: Wrangler = {}) =>
  parseConfig(JSON.stringify({ ...oidcExampleFile, ...overrides }));
const oidcPinned = () =>
  oidcFile({
    resources: { oauthKv: kvId },
    identity: {
      ...oidcIdentity,
      service: { ...(oidcIdentity["service"] as Wrangler), database: dbId },
    },
  });
const oidcSupplied = (file: Config, flags: Flags, account: AccountState) => ({
  ...input(file, flags, account),
  supplied: new Set(["OIDC_CLIENT_SECRET"]),
});
const oidcIdentityBindings: Binding[] = [
  { type: "d1", name: "DB", id: dbId },
  { type: "plain_text", name: "HOST_ORIGIN", text: "https://bricole.example.com" },
  { type: "plain_text", name: "OIDC_ISSUER", text: "https://idp.example.com/realms/example" },
  { type: "plain_text", name: "OIDC_CLIENT_ID", text: "bricole-host" },
  { type: "secret_text", name: "AUTH_SECRET" },
  { type: "secret_text", name: "OIDC_CLIENT_SECRET" },
];
const oidcInstalled: AccountState = {
  ...installed,
  host: hostDeployed({
    bindings: hostBindings.map((b) => (b.name === "SIGN_IN_PROVIDER" ? { ...b, text: "oidc" } : b)),
  }),
  identity: identityDeployed({
    bindings: oidcIdentityBindings,
    secrets: ["AUTH_SECRET", "OIDC_CLIENT_SECRET"],
  }),
  sender: undefined,
};

test("--new on an OIDC host takes OIDC_CLIENT_SECRET from the shell, and generates the rest as for email", () => {
  const result = planDeploy(oidcSupplied(oidcFile(), fresh, empty));
  expect(result.refusals).toEqual([]);
  expect(uploads(result, "identity")).toEqual([
    "AUTH_SECRET:first deploy",
    "OIDC_CLIENT_SECRET:first deploy",
  ]);
  const step = result.steps.find((s) => s.kind === "deploy" && s.role === "identity");
  const client =
    step?.kind === "deploy" ? step.secrets.find((u) => u.name === "OIDC_CLIENT_SECRET") : undefined;
  expect(client?.need.from).toBe("environment");
  expect(uploads(result, "host")).toEqual([
    "OPERATOR_TOKEN:first deploy",
    "SETUP_CODE:first deploy",
  ]);
});

test("an OIDC install without OIDC_CLIENT_SECRET in the shell is refused with both ways to supply it", () => {
  expect(plan(oidcFile(), fresh, empty).refusals).toEqual([
    "bricole-identity needs the secret OIDC_CLIENT_SECRET: set it in this shell's environment under that name, or on the Worker with bricole-operator wrangler --config ../my-host/bricole.jsonc -- secret put OIDC_CLIENT_SECRET --name bricole-identity.",
  ]);
});

test("an OIDC upgrade needs no shell secret while the Worker holds it, and uploads it when it is missing", () => {
  const file = oidcPinned();
  const held = plan(file, upgrade, oidcInstalled);
  expect(held.refusals).toEqual([]);
  expect(uploads(held, "identity")).toEqual([]);
  const missing = planDeploy(
    oidcSupplied(file, upgrade, {
      ...oidcInstalled,
      identity: identityDeployed({
        bindings: oidcIdentityBindings,
        secrets: ["AUTH_SECRET"],
      }),
    }),
  );
  expect(missing.refusals).toEqual([]);
  expect(uploads(missing, "identity")).toEqual(["OIDC_CLIENT_SECRET:missing"]);
  expect(
    plan(file, upgrade, {
      ...oidcInstalled,
      identity: identityDeployed({ bindings: oidcIdentityBindings, secrets: ["AUTH_SECRET"] }),
    }).refusals,
  ).toEqual([expect.stringMatching(/^bricole-identity needs the secret OIDC_CLIENT_SECRET: /)]);
});

test("a changed issuer or provider is refused without --accept-change, and an unchanged OIDC host is not", () => {
  const file = oidcPinned();
  expect(plan(file, upgrade, oidcInstalled).refusals).toEqual([]);
  const other = (issuer: string) => ({
    ...oidcInstalled,
    identity: identityDeployed({
      bindings: oidcIdentityBindings.map((b) =>
        b.name === "OIDC_ISSUER" ? { ...b, text: issuer } : b,
      ),
      secrets: ["AUTH_SECRET", "OIDC_CLIENT_SECRET"],
    }),
  });
  expect(plan(file, upgrade, other("https://old-idp.example.com")).refusals).toEqual([
    expect.stringMatching(
      /^bricole-identity: OIDC_ISSUER, whose change makes every person a new actor would change from https:\/\/old-idp.example.com to https:\/\/idp.example.com\/realms\/example/,
    ),
  ]);
  expect(plan(file, accepted, other("https://old-idp.example.com")).refusals).toEqual([]);
  // The host that was on email and is now on OIDC changes every person's actor.
  expect(plan(file, upgrade, { ...oidcInstalled, host: hostDeployed() }).refusals).toEqual([
    expect.stringMatching(/^bricole: SIGN_IN_PROVIDER.*from email to oidc/),
  ]);
});

test("every secret an OIDC configuration requires has a source in the provider table", () => {
  expect(() => plan(oidcFile(), fresh, empty)).not.toThrow();
});

test("an OIDC upgrade uploads no client secret while the Worker holds it, ordinary or accepted, whatever the shell holds", () => {
  const file = oidcPinned();
  for (const flags of [upgrade, accepted]) {
    const result = planDeploy(oidcSupplied(file, flags, oidcInstalled));
    expect(result.refusals).toEqual([]);
    expect(uploads(result, "identity")).toEqual([]);
    expect(uploads(result, "host")).toEqual([]);
  }
});

// The Usage page's analytics reader: opt-in through the file's analytics block.
const analytics = {
  token: { secret: "CLOUDFLARE_ANALYTICS_TOKEN" },
  namespaces: { artifacts: "a".repeat(32), directory: "d".repeat(32) },
};

test("an upgrade that adds analytics takes only the token from the shell", () => {
  const result = planDeploy({
    ...input(pinned({ analytics }), upgrade, installed),
    supplied: new Set(["CLOUDFLARE_ANALYTICS_TOKEN"]),
  });
  expect(result.refusals).toEqual([]);
  expect(uploads(result, "host")).toEqual(["CLOUDFLARE_ANALYTICS_TOKEN:missing"]);
  expect(
    resolveSecrets(result, pinned({ analytics }), {
      CLOUDFLARE_ANALYTICS_TOKEN: "cfat_FICTIONAL",
    }).get("host"),
  ).toEqual({ CLOUDFLARE_ANALYTICS_TOKEN: "cfat_FICTIONAL" });
});

test("analytics without the token in the shell is refused; a file without analytics needs nothing", () => {
  expect(plan(pinned({ analytics }), upgrade, installed).refusals).toEqual([
    "bricole needs the secret CLOUDFLARE_ANALYTICS_TOKEN: set it in this shell's environment under that name, or on the Worker with bricole-operator wrangler --config ../my-host/bricole.jsonc -- secret put CLOUDFLARE_ANALYTICS_TOKEN --name bricole.",
  ]);
  expect(uploads(plan(pinned(), upgrade, installed), "host")).toEqual([]);
});

test("verdict and steps follow the release, effective configuration and applied migrations", () => {
  const file = pinned();
  const generated = input(file, upgrade, installed);
  const state = {
    ...installed,
    applied: ["0001_auth.sql"],
    host: hostDeployed({
      tag: generated.release,
      message: generated.message,
      bindings: [
        ...hostBindings.filter((b) => b.type !== "plain_text"),
        { name: "LOADER", type: "worker_loader" },
        { name: "ASSETS", type: "assets" },
        ...Object.entries(generated.host["vars"] as Wrangler).map(([name, value]) =>
          typeof value === "string"
            ? { name, type: "plain_text", text: value }
            : { name, type: "json", json: value },
        ),
      ],
    }),
    identity: identityDeployed({ tag: generated.release, message: generated.message }),
  };
  expect(plan(config(), fresh, empty).verdict).toBe("Ready to install");
  expect(plan(file, upgrade, state)).toMatchObject({ verdict: "Nothing to do", steps: [] });
  expect(plan(file, upgrade, { ...state, applied: [] }).pending).toEqual(["0001_auth.sql"]);
  // The same tag deployed from another commit, as a development bundle of that version would be.
  expect(
    plan(file, upgrade, {
      ...state,
      host: {
        ...state.host,
        message: "bricole-operator deploy of 1111111111111111111111111111111111111111",
      },
    }).verdict,
  ).toBe("Ready to upgrade from host-v0.2.0 to host-v0.2.0");
  expect(
    plan(file, upgrade, { ...state, host: hostDeployed({ tag: "host-v0.1.0" }) }).verdict,
  ).toBe("Ready to upgrade from host-v0.1.0 to host-v0.2.0");
  expect(
    plan(file, upgrade, { ...state, extraRoutes: ["old.example.com/*"] }).steps.length,
  ).toBeGreaterThan(0);
  for (const changed of [
    { host: hostDeployed({ tag: "host-v0.3.0" }) },
    { host: hostDeployed({ bindings: [] }) },
    { routes: [{ pattern: "bricole.example.com", owner: "other" }] },
    { routes: [{ pattern: "bricole.example.com", owner: "(disabled)" }] },
    {
      identity: identityDeployed({
        bindings: [
          ...identityBindings,
          { name: "OLD", type: "durable_object_namespace", class_name: "Old" },
        ],
      }),
    },
    { applied: ["0002_future.sql"] },
  ])
    expect(plan(file, upgrade, { ...state, ...changed })).toMatchObject({
      verdict: "Refused",
      steps: [],
    });
});

test("an installed commit outside the target history refuses deploy", () => {
  const args = input(pinned(), upgrade, { ...installed, host: hostDeployed({ tag: "cafef00" }) });
  expect(planDeploy({ ...args, ancestorOfTarget: () => false })).toMatchObject({
    verdict: "Refused",
    steps: [],
  });
});

/** A plan from an installed bundle over a host whose identity Worker already runs it. */
const fromBundle = (tag: string | undefined, release = "host-v0.1.0") =>
  planDeploy({
    ...input(pinned(), upgrade, {
      ...installed,
      host: hostDeployed({ tag }),
      identity: identityDeployed({
        tag: release,
        message: "bricole-operator deploy of 2222222222222222222222222222222222222222",
      }),
    }),
    release,
    source: "bundle",
  });

test("from a bundle, a deployed release it cannot order is refused, and a describe tag counts as after its release", () => {
  expect(fromBundle("host-v0.2.0-1-gabcdef0").refusals).toEqual([
    "This release is host-v0.1.0 and bricole runs host-v0.2.0-1-gabcdef0. Deploying an older release is refused.",
  ]);
  expect(fromBundle("host-v0.1.0-1-gabcdef0").refusals).toEqual([
    "This release is host-v0.1.0 and bricole runs host-v0.1.0-1-gabcdef0. Deploying an older release is refused.",
  ]);
  for (const tag of ["e38f0cf", undefined])
    expect(fromBundle(tag).refusals).toEqual([
      `bricole runs ${tag ?? "an untagged version"}, which this release (host-v0.1.0) cannot place before itself. Deploy from a checkout of the repository that contains it, or install the @bricole/operator release it came from.`,
    ]);
  // A development bundle's describe tag after the same release cannot be ordered against another.
  expect(fromBundle("host-v0.1.0-1-gabcdef0", "host-v0.1.0-2-g1234567").refusals).toHaveLength(1);
  const newer = fromBundle("host-v0.1.0-1-gabcdef0", "host-v0.2.0");
  expect(newer.refusals).toEqual([]);
  expect(newer.warnings).toEqual([
    "bricole runs host-v0.1.0-1-gabcdef0; this deploy is tagged host-v0.2.0.",
  ]);
});

test("a checkout on another version's tag redeploys over itself, however Git describes that commit", () => {
  for (const [deployed, release] of [
    ["host-v0.1.0-0-gabcdef0", "host-v0.1.0"],
    ["host-v0.1.0", "host-v0.1.0-0-gabcdef0"],
  ] as const) {
    const result = planDeploy({
      ...input(pinned(), upgrade, { ...installed, host: hostDeployed({ tag: deployed }) }),
      release,
      ancestorOfTarget: () => true,
    });
    expect(result.refusals).toEqual([]);
    expect(result.warnings.filter((w) => w.includes(deployed))).toEqual([]);
  }
});

test("a dirty build is never ordered against another release", () => {
  expect(fromBundle("host-v0.1.0-1-gabcdef0-dirty", "host-v0.2.0").refusals).toEqual([
    "bricole runs host-v0.1.0-1-gabcdef0-dirty, which this release (host-v0.2.0) cannot place before itself. Deploy from a checkout of the repository that contains it, or install the @bricole/operator release it came from.",
  ]);
  expect(fromBundle("host-v0.1.0", "host-v0.2.0-dirty").refusals).toHaveLength(1);
});

/** A plan from an installed bundle over a host already at its tag, deployed with `message`. */
const sameTag = (
  message: string | undefined,
  commit = "2222222222222222222222222222222222222222",
) =>
  planDeploy({
    ...input(pinned(), upgrade, {
      ...installed,
      host: hostDeployed({ tag: "host-v0.2.0", ...(message === undefined ? {} : { message }) }),
      identity: identityDeployed({
        tag: "host-v0.2.0",
        message: `bricole-operator deploy of ${commit}`,
      }),
    }),
    source: "bundle",
    commit,
    message: `bricole-operator deploy of ${commit} (release.json 0123456789abcdef)`,
  });
expect(
  sameTag("bricole-operator deploy of 1111111111111111111111111111111111111111").refusals,
).toEqual([
  "bricole runs host-v0.2.0 built from 1111111111111111111111111111111111111111, and this release is host-v0.2.0 built from 2222222222222222222222222222222222222222; their order cannot be told. Deploy from a checkout of the repository that contains the deployed commit.",
]);

test("from a bundle, the same tag from another build is refused; the same clean commit redeploys", () => {
  expect(sameTag(undefined).refusals).toHaveLength(1);
  // Two packs of one dirty HEAD: same commit, different bytes.
  const dirty = "2222222222222222222222222222222222222222-dirty";
  expect(
    sameTag(`bricole-operator deploy of ${dirty} (release.json fedcba9876543210)`, dirty).refusals,
  ).toHaveLength(2);
  expect(
    sameTag("bricole-operator deploy of 2222222222222222222222222222222222222222").refusals,
  ).toEqual([]);
});

test("a shadowed custom domain refuses both install and upgrade with hostname-specific recovery", () => {
  for (const [file, flags, state] of [
    [config(), fresh, empty],
    [pinned(), upgrade, installed],
  ] as const) {
    for (const pattern of [file.domains.host, "www.example.com"]) {
      const result = plan(file, flags, {
        ...state,
        routes: [
          {
            pattern,
            owner: file.worker,
            shadows: [{ pattern: "*.example.com/*", worker: "other" }],
          },
        ],
      });
      expect(result.verdict).toBe("Refused");
      expect(result.steps).toEqual([]);
      expect(result.refusals).toContainEqual(
        expect.stringContaining(`Worker other takes precedence over custom domain ${pattern}`),
      );
      expect(result.refusals.join(" ")).toContain(
        pattern === file.domains.host ? 'hostRoute: "zone-route"' : "another website hostname",
      );
    }
  }
});

test("only a positive auth availability check allows an upgrade, even with --accept-change", async () => {
  const host = "control.example.org";
  expect(
    await checkAuthOrigin(host, async (url) => {
      expect(url).toBe("https://control.example.org/healthz?google");
      return new Response("auth available");
    }),
  ).toBe("available");
  expect(await checkAuthOrigin(host, async () => new Response("ok"))).toBe("unknown");
  expect(
    await checkAuthOrigin(host, async () => {
      throw new Error("offline");
    }),
  ).toBe("unknown");
  expect(await checkAuthOrigin(host, async () => new Response(null, { status: 409 }))).toBe(
    "reserved",
  );
  for (const availability of [undefined, "reserved", "unknown"] as const) {
    const result = plan(googleInstalled, accepted, {
      ...withGoogle,
      host: managedHost(),
      authOrigin: availability,
    });
    expect(result.refusals.join()).toContain("auth slug");
    expect(result.steps).toEqual([]);
  }
});

test("an upgrade cannot add a slug suffix and hide existing workspaces", () => {
  const restricted = accessFile({
    ...managed,
    tenancy: { ...managed.tenancy, slugSuffix: "-pilot" },
    resources: { oauthKv: kvId },
  });
  const result = plan(restricted, accepted, { ...empty, kv: installed.kv, host: managedHost() });
  expect(result.refusals.join()).toContain("MANAGED_SLUG_SUFFIX");
  expect(result.steps).toEqual([]);
});
