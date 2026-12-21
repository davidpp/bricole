// The parsers' refusals. Each answer below is transcribed from Wrangler 4.162.0's source
// (node_modules/wrangler/wrangler-dist/cli.js, lines cited in account.ts), not observed from an
// account: no call here has run against Cloudflare.
import { expect, test } from "bun:test";
import {
  callEnv,
  parseCreated,
  parseD1,
  parseDeploymentStatus,
  parseKv,
  parseMigrationTag,
  parseSecrets,
  parseSender,
  parseVersion,
  readRoutes,
  shadowingRoutes,
  type Result,
} from "./account";

function routing() {
  const routes = [
    { pattern: "*.example.org/*", zone_name: "example.org" },
    { pattern: "*.example.com/*", zone_name: "example.com" },
  ];
  const org = "a".repeat(32);
  const com = "b".repeat(32);
  const answers = new Map<string, unknown[]>([
    ["/zones?account.id=test&name=example.org", [{ id: org, name: "example.org" }]],
    ["/zones?account.id=test&name=example.com", [{ id: com, name: "example.com" }]],
    [
      `/zones/${org}/workers/routes`,
      [
        { pattern: "example.org/*", script: "other" },
        { pattern: "else.example.org/*", script: "bricole" },
      ],
    ],
    [`/zones/${com}/workers/routes`, [{ pattern: "*.example.com/*", script: "bricole" }]],
    [
      "/accounts/test/workers/domains",
      [
        { hostname: "example.com", service: "other" },
        { hostname: "outside.example.net", service: "other" },
        { hostname: "own.example.org", service: "bricole" },
      ],
    ],
  ]);
  const read = async (path: string) => ({ success: true, result: answers.get(path) });
  return { routes, answers, read, org, com };
}

test("managed preflight reads both zones without claiming the apex or unrelated domains", async () => {
  const { read, answers, routes } = routing();
  expect(await readRoutes(read, "test", "bricole", routes, routes)).toEqual({
    routes: [
      { pattern: "*.example.org/*", owner: undefined },
      { pattern: "*.example.com/*", owner: "bricole" },
    ],
    extraRoutes: ["else.example.org/*", "own.example.org"],
  });
  answers.set("/zones?account.id=test&name=example.org", []);
  await expect(readRoutes(read, "test", "bricole", routes, routes)).rejects.toThrow(
    "Zone example.org was not found",
  );
});

test("promotion checks both new wildcards without claiming the original shared zone", async () => {
  const { read, answers, routes, org } = routing();
  const id = "c".repeat(32);
  const zone = "example.net";
  answers.set("/zones?account.id=test&name=example.net", [{ id, name: zone }]);
  answers.set(`/zones/${id}/workers/routes`, [
    { pattern: "other.example.net/*", script: "unrelated" },
    { pattern: "*-old.example.net/*", script: "bricole" },
  ]);
  const all = [...routes, { pattern: "*-old.example.net/*", zone_name: zone }];
  const check = () => readRoutes(read, "test", "bricole", all, routes);
  expect((await check()).routes.at(-1)?.owner).toBe("bricole");
  answers.set(`/zones/${org}/workers/routes`, [
    { pattern: "new.example.org/*", script: "unrelated" },
  ]);
  await expect(check()).rejects.toThrow("overlaps");
});

test("shared-zone preflight checks the whole suffix and exact claims but leaves peers alone", async () => {
  const { read, answers, org } = routing();
  const claims = ["control", "*-pilot", "auth"].map((label) => ({
    pattern: label + ".example.org/*",
    zone_name: "example.org",
  }));
  // The original wildcard can already supply the scoped routes.
  const all = [{ pattern: "*.example.org/*", zone_name: "example.org" }];
  const check = () => readRoutes(read, "test", "bricole", all, claims);
  const path = "/zones/" + org + "/workers/routes";
  const peers = [
    { pattern: "*-desk.example.org/*", script: "other" },
    { pattern: "www.example.org/*", script: null },
  ];
  answers.set(path, peers);
  await check();
  for (const pattern of [
    "*.example.org/*",
    "*lot.example.org/x",
    "*-new-pilot.example.org/*",
    "control.example.org/*",
    "https://AUTH.example.org/x",
    "alice-pilot.example.org/x",
  ]) {
    answers.set(path, [...peers, { pattern, script: null }]);
    await expect(check()).rejects.toThrow("overlaps");
  }
  answers.set(path, peers);
  for (const hostname of ["control.example.org", "alice-pilot.example.org"]) {
    answers.set("/accounts/test/workers/domains", [{ hostname, service: "other" }]);
    await expect(check()).rejects.toThrow("overlaps");
  }
});

test("managed preflight refuses overlapping foreign and disabled routes in either zone", async () => {
  const { read, answers, routes, org, com } = routing();
  for (const [id, pattern, script] of [
    [org, "https://CONTROL.example.org/api/*", "other"],
    [org, "tenant.example.org/private/*", null],
    [org, "*.example.org/*", "other"],
    [com, "view-abc.example.com/*", "other"],
    [com, "*-abc.example.com/path", undefined],
    [com, "*example.com/*", "other"],
  ] as const) {
    const path = `/zones/${id}/workers/routes`;
    answers.set(path, [{ pattern, script }]);
    await expect(readRoutes(read, "test", "bricole", routes, routes)).rejects.toThrow(
      `${pattern} (${script ?? "disabled"}) overlaps`,
    );
    answers.set(path, []);
  }
});

test("managed preflight refuses a wildcard over another Worker's custom domain in either zone", async () => {
  const { read, answers, routes } = routing();
  for (const hostname of ["tenant.example.org", "site-abc.example.com"]) {
    answers.set("/accounts/test/workers/domains", [{ hostname, service: "other" }]);
    await expect(readRoutes(read, "test", "bricole", routes, routes)).rejects.toThrow(
      `Custom domain ${hostname} on Worker other`,
    );
  }
});

test("single-host preflight still checks exact wildcard ownership and only lists its own domains", async () => {
  const { read, answers, routes, com } = routing();
  answers.delete("/accounts/test/workers/domains");
  answers.set("/accounts/test/workers/domains?service=bricole", []);
  answers.set(`/zones/${com}/workers/routes`, [
    { pattern: "other.example.com/*", script: "other" },
    { pattern: "*.example.com/*", script: "existing" },
  ]);
  expect(await readRoutes(read, "test", "bricole", routes.slice(1), [])).toEqual({
    routes: [{ pattern: "*.example.com/*", owner: "existing" }],
    extraRoutes: [],
  });
});

const args = ["deployments", "status"];
const out = (code: number, stdout: string, failure?: Result["failure"], stderr = ""): Result => ({
  code,
  stdout,
  stderr,
  failure,
});
const versionId = "11111111-2222-4333-8444-555555555555";

test("a Worker is absent only on Wrangler's structured failure with code 10007, never on the text alone", () => {
  expect(
    parseDeploymentStatus(args, "bricole", out(1, "", { code: 10007, message: "not found" })),
  ).toEqual({ state: "absent" });
  expect(() =>
    parseDeploymentStatus(args, "bricole", out(1, "", undefined, "something [code: 10007]")),
  ).toThrow("failed");
  expect(() =>
    parseDeploymentStatus(args, "bricole", out(1, "", { code: 10000, message: "Authentication" })),
  ).toThrow("failed");
});

test("a Worker with no deployments is undeployed, from Wrangler's own message for that Worker", () => {
  const failure = { message: "The Worker bricole has no deployments." };
  expect(parseDeploymentStatus(args, "bricole", out(1, "", failure))).toEqual({
    state: "undeployed",
  });
  expect(() => parseDeploymentStatus(args, "other", out(1, "", failure))).toThrow("failed");
});

const status = (versions: unknown) => out(0, JSON.stringify({ versions }));

test("the active version is one UUID at 100%; a split or a malformed ID is refused", () => {
  expect(
    parseDeploymentStatus(args, "bricole", status([{ version_id: versionId, percentage: 100 }])),
  ).toEqual({ state: "deployed", version: versionId });
  expect(() =>
    parseDeploymentStatus(
      args,
      "bricole",
      status([
        { version_id: versionId, percentage: 90 },
        { version_id: versionId, percentage: 10 },
      ]),
    ),
  ).toThrow("gradual deployment");
  expect(() =>
    parseDeploymentStatus(args, "bricole", status([{ version_id: "v-1", percentage: 100 }])),
  ).toThrow("UUID");
  expect(() => parseDeploymentStatus(args, "bricole", out(0, "not json"))).toThrow(
    "did not answer JSON",
  );
});

const view = (bindings: unknown, tag: unknown = "host-v0.1.0") =>
  out(0, JSON.stringify({ annotations: { "workers/tag": tag }, resources: { bindings } }));

test("a version's bindings must each carry a type and a name used once", () => {
  const kv = { type: "kv_namespace", name: "OAUTH_KV", namespace_id: "x" };
  expect(parseVersion(args, view([kv]))).toEqual({ tag: "host-v0.1.0", bindings: [kv] });
  expect(() => parseVersion(args, view([kv, kv]))).toThrow("name used once");
  expect(() => parseVersion(args, view([{ name: "X" }]))).toThrow("name used once");
  expect(() => parseVersion(args, view([kv], 7))).toThrow("workers/tag");
});

const list = (items: unknown) => out(0, JSON.stringify(items));

test("secrets are secret_text entries, each name once", () => {
  expect(parseSecrets(args, list([{ name: "OPERATOR_TOKEN", type: "secret_text" }]))).toEqual([
    "OPERATOR_TOKEN",
  ]);
  expect(() => parseSecrets(args, list([{ name: "OPERATOR_TOKEN" }]))).toThrow("secret_text");
  expect(() =>
    parseSecrets(
      args,
      list([
        { name: "A", type: "secret_text" },
        { name: "A", type: "secret_text" },
      ]),
    ),
  ).toThrow("once");
});

test("KV and D1 lists refuse malformed or repeated identifiers", () => {
  const kvId = "fedcba9876543210fedcba9876543210";
  expect(parseKv(args, list([{ id: kvId, title: "bricole-oauth" }]))).toEqual([
    { id: kvId, title: "bricole-oauth" },
  ]);
  expect(() => parseKv(args, list([{ id: "short", title: "t" }]))).toThrow("32 hex");
  expect(() =>
    parseKv(
      args,
      list([
        { id: kvId, title: "a" },
        { id: kvId, title: "b" },
      ]),
    ),
  ).toThrow("once");
  expect(() => parseD1(args, list([{ uuid: "not-a-uuid", name: "db" }]))).toThrow("uuid");
  expect(() =>
    parseD1(
      args,
      list([
        { uuid: versionId, name: "db" },
        { uuid: "22222222-2222-4333-8444-555555555555", name: "db" },
      ]),
    ),
  ).toThrow("once");
});

const settings = (domain: string, enabled: string) =>
  out(
    0,
    `Email Sending for ${domain}:\n  Enabled:            ${enabled}\n  Tag:                t\n`,
  );

test("the sender sends only when Wrangler names this domain and prints Enabled: true once", () => {
  const domain = "notify.example.com";
  expect(parseSender(args, domain, settings(domain, "true"))).toBe(true);
  expect(parseSender(args, domain, settings(domain, "false"))).toBe(false);
  expect(() => parseSender(args, domain, settings("other.example.com", "true"))).toThrow(
    "Email Sending for notify.example.com:",
  );
  expect(
    parseSender(
      args,
      domain,
      out(1, "", {
        message:
          "No sending subdomain found for `notify.example.com`. Run `wrangler email sending list notify.example.com` to see configured subdomains.",
      }),
    ),
  ).toBe(false);
  expect(() =>
    parseSender(
      args,
      domain,
      out(1, "", { message: "Could not find a zone for `notify.example.com`." }),
    ),
  ).toThrow("failed");
});

test("a created resource's ID is the one its creation printed, once and in shape", () => {
  // createdResourceConfig prints the binding snippet as JSON for a .json configuration.
  const kv = `Creating namespace with title "bricole-oauth"\nSuccess!\nTo access your new KV Namespace in your Worker, add the following snippet to your configuration file:\n{\n  "kv_namespaces": [\n    {\n      "binding": "bricole_oauth",\n      "id": "fedcba9876543210fedcba9876543210"\n    }\n  ]\n}\n`;
  expect(parseCreated(["kv"], out(0, kv), "id")).toBe("fedcba9876543210fedcba9876543210");
  expect(() => parseCreated(["kv"], out(0, kv.replace("fedcba98", "zz")), "id")).toThrow(
    "expected shape",
  );
  expect(() => parseCreated(["kv"], out(0, `${kv}${kv}`), "id")).toThrow("expected shape");
  const d1 = `Successfully created DB 'bricole-identity'\n{\n  "d1_databases": [\n    {\n      "binding": "bricole_identity",\n      "database_name": "bricole-identity",\n      "database_id": "${versionId}"\n    }\n  ]\n}\n`;
  expect(parseCreated(["d1"], out(0, d1), "database_id")).toBe(versionId);
});

const meta = (script: unknown) => ({
  success: true,
  result: { default_environment: { script } },
});

test("the migration tag is read from the service metadata, null when the Worker has none", () => {
  expect(parseMigrationTag(meta({ migration_tag: "v4" }))).toBe("v4");
  expect(parseMigrationTag(meta({}))).toBeNull();
  expect(() => parseMigrationTag({ success: false })).toThrow("default_environment.script");
  expect(() => parseMigrationTag(meta({ migration_tag: 4 }))).toThrow("not a string");
});

test("every call runs with sanitised logs, no log file, the default level and no secret in its environment", () => {
  const saved = { ...process.env };
  try {
    process.env["WRANGLER_LOG"] = "debug";
    process.env["WRANGLER_LOG_PATH"] = "/tmp/elsewhere";
    process.env["OPERATOR_TOKEN"] = "fictional";
    delete process.env["CLOUDFLARE_ACCOUNT_ID"];
    const env = callEnv("0123456789abcdef0123456789abcdef", undefined);
    expect(env).toMatchObject({
      WRANGLER_LOG_SANITIZE: "true",
      WRANGLER_WRITE_LOGS: "false",
      WRANGLER_LOG: "log",
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    });
    expect(env["WRANGLER_LOG_PATH"]).toBeUndefined();
    expect(env["OPERATOR_TOKEN"]).toBeUndefined();
    expect(env["WRANGLER_OUTPUT_FILE_PATH"]).toBeUndefined();
  } finally {
    process.env = saved;
  }
});

test("custom domains match hostnames on foreign routes, including routes limited to a path", () => {
  const routes = [
    { pattern: "*.example.org/*", script: "other" },
    { pattern: "https://SHOP.example.org/images/*", script: "images" },
    { pattern: "*hop.example.org/*", script: "suffix" },
    { pattern: "shop.example.org/*", script: "shop" },
    { pattern: "*example.org/*", script: null },
  ];
  expect(shadowingRoutes("shop.example.org", "shop", routes)).toEqual([
    { pattern: "*.example.org/*", worker: "other" },
    { pattern: "https://SHOP.example.org/images/*", worker: "images" },
    { pattern: "*hop.example.org/*", worker: "suffix" },
  ]);
  expect(shadowingRoutes("shop.example.net", "shop", routes)).toEqual([]);
  expect(shadowingRoutes("example.org", "shop", routes)).toEqual([]);
});
