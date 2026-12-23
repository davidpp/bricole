// bun tools/proof-organization.ts runs the host and a fictional private identity Worker locally,
// joined by a real RPC service binding. The proof plays the browser's HTTP requests itself and never
// follows a Location header. No code, cookie, state or token is put in a log line or an error.
import {
  ArtifactRevision,
  CliClient,
  cliClientPath,
  cliRedirectUri,
  closeCodes,
  PublishAnswer,
} from "@bricole/protocol";
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { connect } from "node:tls";
import { readJsonc } from "../packages/operator/src/check";
import { parseConfig } from "../packages/operator/src/config";
import { generateHost, relocate } from "../packages/operator/src/generate";
import { local, onePage, proofRun, record } from "./proof";

const root = join(import.meta.dir, "..");
const domain = "hosts.example";
const control = "control." + domain;
const issuer = "https://id.example";
const adapter = "fictional-organization-identity";
const monthlyQuota = { creates: 2, publishes: 5, uploadBytes: 100_000 };
const maxLifetimeMs = 5 * 60_000;
/** How long after its credential's deadline an idle stream may stay open. */
const closeWithinMs = 3_000;
const sessionCookie = "__Host-bricole_session=";

type Kind = "session" | "agent";
type Role = "member" | "creator";
type Workspace = { readonly externalId: string; readonly host: string; readonly audience: string };
type Grant = {
  readonly kind: Kind;
  readonly externalId: string;
  readonly audience: string;
  readonly subject: string;
  readonly state?: string;
  readonly codeExpiresAt: number;
  readonly lifetimeMs: number;
  /** Fields a faulty adapter would answer, which the host must refuse on its own. */
  readonly answer: Readonly<Record<string, unknown>>;
};
type IssueOptions = Partial<Pick<Grant, "lifetimeMs" | "answer" | "codeExpiresAt">>;

const workspace = (slug: string): Workspace => ({
  externalId: "proof-org-" + slug,
  host: slug + "." + domain,
  audience: "https://" + slug + "." + domain,
});
const orchard = workspace("orchard");
const meadow = workspace("meadow");
// One subject belongs to both organizations; two people in one organization share a label.
const shared = "person-shared";
const lookalike = "person-lookalike";
const reader = "person-reader";
const label = "casey@people.example";

const members = new Map<string, Map<string, { label: string; role: Role }>>([
  [
    orchard.externalId,
    new Map([
      [shared, { label, role: "creator" }],
      [lookalike, { label, role: "creator" }],
      [reader, { label: "Fictional reader", role: "member" }],
    ]),
  ],
  [meadow.externalId, new Map([[shared, { label, role: "creator" }]])],
]);
const membersOf = (at: Workspace) => {
  const found = members.get(at.externalId);
  assert.ok(found);
  return found;
};

const codes = new Map<string, Grant>();
const starts = new Map<string, Record<string, unknown>>();
const contractErrors: string[] = [];
let exchanges = 0;

/** The RPC input, or a recorded contract error naming only its fields. */
function fields(input: unknown, expected: readonly string[]): Record<string, string> {
  const sent = record(input) ?? {};
  const names = Object.keys(sent).toSorted().join();
  if (
    names !== expected.toSorted().join() ||
    !Object.values(sent).every((value) => typeof value === "string" && value !== "")
  ) {
    contractErrors.push("RPC input held " + names + ", expected " + expected.toSorted().join());
    throw new Error("Unexpected RPC input.");
  }
  return sent as Record<string, string>;
}

function startSignIn(input: unknown) {
  const sent = fields(input, ["issuer", "audience", "externalId", "callback", "state", "ip"]);
  const url = issuer + "/authorize?request=" + crypto.randomUUID();
  starts.set(url, sent);
  return { url };
}

/** Synchronous from lookup to deletion, so of two concurrent uses only one finds the code. */
function redeem(input: unknown) {
  const kind = record(input)?.["kind"];
  const sent = fields(input, [
    "issuer",
    "audience",
    "externalId",
    "kind",
    "code",
    "ip",
    ...(kind === "session" ? ["state"] : []),
  ]);
  exchanges++;
  const code = sent["code"] ?? "";
  const grant = codes.get(code);
  codes.delete(code);
  if (
    !grant ||
    sent["issuer"] !== issuer ||
    sent["audience"] !== grant.audience ||
    sent["externalId"] !== grant.externalId ||
    sent["kind"] !== grant.kind ||
    sent["state"] !== grant.state ||
    grant.codeExpiresAt <= Date.now()
  )
    return null;
  // Membership is read now, not when the code was issued.
  const member = members.get(grant.externalId)?.get(grant.subject);
  if (!member) return null;
  return {
    issuer,
    audience: grant.audience,
    externalId: grant.externalId,
    subject: grant.subject,
    label: member.label,
    role: member.role,
    expiresAt: Date.now() + grant.lifetimeMs,
    ...grant.answer,
  };
}

function issue(
  at: Workspace,
  subject: string,
  kind: Kind,
  state?: string,
  options: IssueOptions = {},
): string {
  const code = crypto.randomUUID() + crypto.randomUUID();
  codes.set(code, {
    kind,
    externalId: at.externalId,
    audience: at.audience,
    subject,
    ...(state === undefined ? {} : { state }),
    codeExpiresAt: options.codeExpiresAt ?? Date.now() + 60_000,
    lifetimeMs: options.lifetimeMs ?? 4 * 60_000,
    answer: options.answer ?? {},
  });
  return code;
}

async function workerConfig(work: string, port: number, provisioningToken: string) {
  const dir = join(root, "apps/host");
  const example = await readJsonc(join(root, "packages/operator/bricole.access.example.jsonc"));
  const config = parseConfig(
    JSON.stringify({
      ...example,
      domains: { host: control, apps: "apps.example" },
      tenancy: {
        domain,
        monthlyQuota,
        appRunsPerMinute: 2,
        publicWebsites: false,
        organization: { issuer, worker: adapter },
      },
    }),
  );
  const access = config.identity.access;
  assert.ok(access);
  const worker = generateHost(await readJsonc(join(dir, "wrangler.jsonc")), config);
  const services = worker["services"];
  assert.ok(
    Array.isArray(services) &&
      services
        .map(record)
        .some(
          (each) => each?.["binding"] === "ORGANIZATION_IDENTITY" && each["service"] === adapter,
        ),
    "The operator generated no ORGANIZATION_IDENTITY service binding.",
  );
  const vars = record(worker["vars"]);
  assert.equal(vars?.["MANAGED_ORGANIZATION_ISSUER"], issuer);
  assert.ok(vars && !("MANAGED_ORGANIZATION" in vars) && !("MANAGED_ORGANIZATION_ID" in vars));
  delete worker["account_id"];
  delete worker["routes"];
  delete worker["secrets"];
  // Wrangler watches the input tree. Keep the fixture's logs, registry and changing Worker
  // state outside it so a rebuild cannot sever the idle connection under test.
  const inputs = join(work, "inputs");
  const path = join(inputs, "host.json");
  await Bun.write(path, JSON.stringify(relocate(worker, dir, inputs)));

  // The adapter exists only in the run's folder. It relays each RPC to this process, whose
  // memberships and codes the proof changes directly.
  const main = join(inputs, "organization.mjs");
  await Bun.write(
    main,
    `import { WorkerEntrypoint } from "cloudflare:workers";
const ask = async (path, input) => {
  const response = await fetch("http://127.0.0.1:${port}" + path, {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new Error("The fictional provider refused the RPC input.");
  return response.json();
};
export default class extends WorkerEntrypoint {
  fetch() { return new Response(null, { status: 404 }); }
  start(input) { return ask("/start", input); }
  exchange(input) { return ask("/exchange", input); }
}
`,
  );
  const identityPath = join(inputs, "organization.json");
  await Bun.write(
    identityPath,
    JSON.stringify({ name: adapter, main, compatibility_date: worker["compatibility_date"] }),
  );
  return {
    path,
    identityPath,
    hostname: control,
    env: {
      HOME: work,
      XDG_CONFIG_HOME: work,
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_LOG_PATH: join(work, "logs"),
      ACCESS_TEAM_DOMAIN: access.teamDomain,
      ACCESS_AUD: access.audience,
      PROVISIONING_TOKEN: provisioningToken,
    },
  };
}

type Send = {
  readonly method?: string;
  readonly token?: string;
  readonly cookie?: string;
  readonly origin?: string;
  readonly json?: unknown;
  readonly form?: Record<string, string>;
  readonly headers?: Record<string, string>;
};

const startsSession = (response: Response) =>
  response.headers
    .getSetCookie()
    .some((line) => line.startsWith(sessionCookie) && !line.startsWith(sessionCookie + ";"));

const expiry = (value: unknown) => {
  const at = typeof value === "string" ? Date.parse(value) : value;
  assert.ok(typeof at === "number" && Number.isSafeInteger(at), "Invalid expiresAt.");
  return at;
};

type ClientProbe = (fixture: {
  url: string;
  organizations: readonly [string, string];
  authorize: (host: string, lifetimeMs?: number) => Promise<{ token: string; expiresAt: number }>;
}) => Promise<void>;

async function prove(
  url: string,
  operatorToken: string,
  provisioningToken: string,
  hostLog: string,
  probe?: ClientProbe,
) {
  // No request, including a redirect, may leave loopback. The host throttles sign-ins by client
  // address, so requests come from several fictional ones.
  let requests = 0;
  const send = (host: string, path: string, options: Send = {}) => {
    const { method = "GET", token, cookie, origin, json, form } = options;
    const body = form
      ? new URLSearchParams(form)
      : json === undefined
        ? null
        : JSON.stringify(json);
    return local(url + path, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Host: host,
        "CF-Connecting-IP": "203.0.113." + (1 + (Math.floor(requests++ / 20) % 250)),
        ...(token === undefined ? {} : { Authorization: "Bearer " + token }),
        ...(cookie === undefined ? {} : { Cookie: cookie }),
        ...(origin === undefined ? {} : { Origin: origin }),
        ...(json === undefined ? {} : { "Content-Type": "application/json" }),
        ...options.headers,
      },
      ...(body === null ? {} : { body }),
    });
  };
  const expect = async (
    what: string,
    status: number,
    host: string,
    path: string,
    options: Send = {},
  ) => {
    const response = await send(host, path, options);
    assert.equal(response.status, status, what + " answered " + response.status);
    return response;
  };
  const refused = (what: string, response: Response) => {
    assert.ok(
      response.status >= 400 && response.status < 500 && response.status !== 429,
      what + " answered " + response.status,
    );
    assert.ok(!startsSession(response), what + " started a session");
  };
  /** The host must refuse this request itself, before spending a code at the adapter. */
  const withoutAdapter = async (what: string, request: () => Promise<Response>) => {
    const before = exchanges;
    refused(what, await request());
    assert.equal(exchanges, before, what + " reached the adapter");
  };

  // Provisioning.
  const hosts = "/operator/hosts";
  const provision = async (at: Workspace, token: string) => {
    const json = {
      externalId: at.externalId,
      slug: at.host.split(".")[0],
      organization: { issuer },
      originLabel: "slug",
    };
    const caller = { method: "POST", token };
    await expect("Another issuer", 400, control, hosts, {
      ...caller,
      json: { ...json, organization: { issuer: "https://other.example" } },
    });
    const made = await expect("Provisioning", 201, control, hosts, { ...caller, json });
    const id = record(await made.json())?.["id"];
    assert.ok(typeof id === "string");
    const again = await expect("Provisioning again", 200, control, hosts, { ...caller, json });
    assert.equal(record(await again.json())?.["id"], id);
    return id;
  };
  const orchardId = await provision(orchard, provisioningToken);
  const meadowId = await provision(meadow, operatorToken);
  assert.notEqual(meadowId, orchardId);

  // Both the reservation and the idempotent retry must identify the credential used.
  const audit = "/operator/audit";
  for (const path of [hosts, audit])
    await expect("A provisioner reading " + path, 403, control, path, { token: provisioningToken });
  const log = await expect("The operator's audit", 200, control, audit, { token: operatorToken });
  const entries = record(await log.json())?.["entries"];
  assert.ok(Array.isArray(entries));
  const successful = entries.map(record).filter((entry) => entry?.["result"] === "succeeded");
  assert.deepEqual(
    successful.map((entry) => [entry?.["action"], entry?.["host"], entry?.["role"]]),
    [
      ["host.provision", meadowId, "operator"],
      ["host.provision", meadowId, "operator"],
      ["host.provision", orchardId, "provisioner"],
      ["host.provision", orchardId, "provisioner"],
    ],
  );
  console.log("proof: two organization workspaces were provisioned under the configured issuer.");

  // The provisioning token reserves and finds organizations, and nothing else.
  const scoped = { method: "POST", token: provisioningToken };
  const lookup = hosts + "/lookup";
  const found = await expect("A provisioner's lookup", 200, control, lookup, {
    ...scoped,
    json: { externalId: orchard.externalId },
  });
  assert.deepEqual(await found.json(), {
    id: orchardId,
    externalId: orchard.externalId,
    slug: orchard.host.split(".")[0],
    status: "active",
  });
  const personal = {
    externalId: "proof-personal",
    slug: "grove",
    ownerSubject: "fictional-access-subject",
  };
  await expect("A provisioner's personal host", 403, control, hosts, { ...scoped, json: personal });
  await expect("The operator's personal host", 201, control, hosts, {
    method: "POST",
    token: operatorToken,
    json: personal,
  });
  await expect("A provisioner finding a personal host", 404, control, lookup, {
    ...scoped,
    json: { externalId: personal.externalId },
  });
  for (const [method, path] of [
    ["GET", "/" + orchardId],
    ["POST", "/" + orchardId + "/suspend"],
    ["POST", "/" + orchardId + "/resume"],
    ["GET", "/" + orchardId + "/quota"],
    ["DELETE", "/" + orchardId + "/quota"],
    ["GET", "/" + orchardId + "/invitations"],
  ] as const)
    await expect("A provisioner's " + method + " " + path, 403, control, hosts + path, {
      method,
      token: provisioningToken,
    });
  for (const path of ["/admin/actors", "/api/artifacts"])
    await expect("A provisioner at " + path, 401, orchard.host, path, { token: provisioningToken });
  console.log("proof: the provisioning token reached organization reservation and lookup only.");

  // Agent exchange.
  const exchange = (at: Workspace, code: string) =>
    send(at.host, "/auth/organization/exchange", { method: "POST", token: code });
  const agent = async (at: Workspace, subject: string, options?: IssueOptions) => {
    const code = issue(at, subject, "agent", undefined, options);
    const response = await exchange(at, code);
    assert.equal(response.status, 200, "The agent exchange answered " + response.status);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.ok(!startsSession(response), "The agent exchange started a browser session.");
    const body = record(await response.json());
    assert.deepEqual(Object.keys(body ?? {}).toSorted(), ["expiresAt", "token"]);
    const token = body?.["token"];
    assert.ok(typeof token === "string" && token !== "" && token !== code);
    const expiresAt = expiry(body?.["expiresAt"]);
    const lifetime = options?.lifetimeMs ?? maxLifetimeMs;
    assert.ok(
      expiresAt > Date.now() && expiresAt <= Date.now() + lifetime,
      "The agent token outlives its admission.",
    );
    return { code, token, expiresAt };
  };

  if (probe) {
    await probe({
      url,
      organizations: [orchard.host, meadow.host],
      async authorize(host, lifetimeMs) {
        const target = [orchard, meadow].find((item) => item.host === host);
        assert.ok(target, "Unknown fictional workspace.");
        const { token, expiresAt } = await agent(
          target,
          shared,
          lifetimeMs === undefined ? {} : { lifetimeMs },
        );
        return { token, expiresAt };
      },
    });
    return;
  }

  // Browser exchange.
  const begin = async (at: Workspace) => {
    const response = await send(at.host, "/auth/oidc?next=%2Fsettings", {
      headers: { Accept: "text/html" },
    });
    assert.ok([302, 303].includes(response.status), "Sign-in start answered " + response.status);
    const sent = starts.get(response.headers.get("location") ?? "");
    assert.ok(sent, "Sign-in did not redirect to the URL the adapter returned.");
    assert.equal(sent["issuer"], issuer);
    assert.equal(sent["audience"], at.audience);
    assert.equal(sent["externalId"], at.externalId);
    assert.equal(sent["callback"], at.audience + "/auth/organization/callback");
    const state = sent["state"];
    assert.ok(typeof state === "string" && state.length >= 22, "The state is too short.");
    const lines = response.headers.getSetCookie();
    assert.ok(lines.length > 0, "Sign-in start set no flow cookie.");
    // The provider returns with a cross-site POST, which carries only a SameSite=None cookie.
    for (const line of lines)
      assert.ok(
        line.startsWith("__Host-") &&
          /; Secure/i.test(line) &&
          /; HttpOnly/i.test(line) &&
          /; SameSite=None/i.test(line) &&
          !/; Domain=/i.test(line),
        "The flow cookie has the wrong attributes.",
      );
    return { state, cookie: lines.map((line) => line.split(";")[0]).join("; ") };
  };
  type Flow = { readonly state: string; readonly cookie: string };
  const finish = (at: Workspace, flow: Partial<Flow>, code: string, origin = issuer) =>
    send(at.host, "/auth/organization/callback", {
      method: "POST",
      origin,
      form: { code, state: flow.state ?? "" },
      headers: { Accept: "text/html" },
      ...(flow.cookie === undefined ? {} : { cookie: flow.cookie }),
    });
  const browser = async (at: Workspace, subject: string, options?: IssueOptions) => {
    const flow = await begin(at);
    const code = issue(at, subject, "session", flow.state, options);
    return { flow, code, response: await finish(at, flow, code) };
  };
  const session = (response: Response) => {
    assert.equal(response.status, 303, "The browser callback answered " + response.status);
    assert.equal(response.headers.get("location"), "/settings");
    const line = response.headers.getSetCookie().find((each) => each.startsWith(sessionCookie));
    assert.ok(
      line && /; Secure/i.test(line) && /; HttpOnly/i.test(line) && !/; Domain=/i.test(line),
      "The callback set no host-only session cookie.",
    );
    const age = Number(/; Max-Age=(\d+)/i.exec(line)?.[1]);
    assert.ok(age > 0 && age <= maxLifetimeMs / 1000, "The session cookie outlives five minutes.");
    return line.split(";")[0] ?? "";
  };

  const signedIn = await browser(orchard, shared);
  const cookie = session(signedIn.response);
  await expect("Settings with the session", 200, orchard.host, "/settings", {
    cookie,
    headers: { Accept: "text/html" },
  });
  const replayed = await finish(orchard, signedIn.flow, signedIn.code);
  assert.equal(replayed.status, 403, "A replayed browser code answered " + replayed.status);
  assert.ok(!startsSession(replayed));

  const mine = await begin(orchard);
  const theirs = await begin(orchard);
  assert.notEqual(mine.state, theirs.state);
  await withoutAdapter("A callback without its flow cookie", () =>
    finish(orchard, { state: mine.state }, issue(orchard, shared, "session", mine.state)),
  );
  await withoutAdapter("A callback in another browser", () =>
    finish(
      orchard,
      { state: theirs.state, cookie: mine.cookie },
      issue(orchard, shared, "session", theirs.state),
    ),
  );
  for (const origin of ["https://other.example", orchard.audience])
    await withoutAdapter("A callback from another origin", async () => {
      const flow = await begin(orchard);
      return finish(orchard, flow, issue(orchard, shared, "session", flow.state), origin);
    });
  const swapped = await begin(orchard);
  const wrongState = await finish(
    orchard,
    swapped,
    issue(orchard, shared, "session", theirs.state),
  );
  assert.equal(wrongState.status, 403, "A code for another state answered " + wrongState.status);
  console.log(
    "proof: the browser exchange bound state, cookie and Origin, and its code worked once.",
  );

  const denied = async (what: string, response: Response | Promise<Response>) => {
    const answer = await response;
    assert.equal(answer.status, 403, what + " answered " + answer.status);
    assert.ok(!startsSession(answer), what + " started a session");
  };

  const a = await agent(orchard, shared);
  const b = await agent(meadow, shared);
  await denied("A replayed agent code", exchange(orchard, a.code));
  const raced = issue(orchard, shared, "agent");
  const race = await Promise.all([exchange(orchard, raced), exchange(orchard, raced)]);
  assert.deepEqual(race.map((each) => each.status).toSorted(), [200, 403]);
  await denied("Another workspace's code", exchange(meadow, issue(orchard, shared, "agent")));
  const flow = await begin(orchard);
  await denied(
    "An agent code in a browser",
    finish(orchard, flow, issue(orchard, shared, "agent")),
  );
  await denied(
    "A browser code from an agent",
    exchange(orchard, issue(orchard, shared, "session", flow.state)),
  );
  await denied(
    "An expired code",
    exchange(orchard, issue(orchard, shared, "agent", undefined, { codeExpiresAt: 1 })),
  );
  await denied("An unknown code", exchange(orchard, crypto.randomUUID()));

  const exchangePath = "/auth/organization/exchange";
  const malformed: [string, string, Send][] = [
    ["An exchange with a query", exchangePath + "?next=%2F", {}],
    ["An exchange with a body", exchangePath, { json: {} }],
    ["An exchange with an Origin", exchangePath, { origin: orchard.audience }],
  ];
  for (const [what, path, options] of malformed)
    await withoutAdapter(what, () =>
      send(orchard.host, path, {
        method: "POST",
        token: issue(orchard, shared, "agent"),
        ...options,
      }),
    );
  await withoutAdapter("An exchange without a code", () =>
    send(orchard.host, exchangePath, { method: "POST" }),
  );

  // The host checks the adapter's answer rather than trusting the binding.
  const faults: [string, Record<string, unknown>][] = [
    ["issuer", { issuer: "https://other.example" }],
    ["audience", { audience: meadow.audience }],
    ["external ID", { externalId: meadow.externalId }],
    ["admin role", { role: "admin" }],
    ["past expiry", { expiresAt: Date.now() - 1000 }],
    ["fractional expiry", { expiresAt: Date.now() + 60_000.5 }],
    ["extra field", { email: label }],
  ];
  for (const [what, answer] of faults)
    await denied(
      "An admission with a wrong " + what,
      exchange(orchard, issue(orchard, shared, "agent", undefined, { answer })),
    );
  await denied(
    "A browser admission as admin",
    (await browser(orchard, shared, { answer: { role: "admin" } })).response,
  );
  // An adapter answering more than five minutes is either refused or cut to five.
  const long = await exchange(
    orchard,
    issue(orchard, shared, "agent", undefined, { lifetimeMs: 60 * 60_000 }),
  );
  if (long.status === 200)
    assert.ok(expiry(record(await long.json())?.["expiresAt"]) <= Date.now() + maxLifetimeMs);
  else assert.equal(long.status, 403, "An hour-long admission answered " + long.status);
  console.log(
    "proof: agent codes worked once, only for their own workspace and kind, and faulty admissions were refused.",
  );

  // Artifacts and isolation.
  const create = (at: Workspace, token: string, title: string) =>
    send(at.host, "/api/artifacts", {
      method: "POST",
      token,
      json: { title, ...onePage(title), requestKey: crypto.randomUUID() },
    });
  const created = async (at: Workspace, token: string, title: string) => {
    const response = await create(at, token, title);
    assert.equal(response.status, 201, "Creating an artifact answered " + response.status);
    const page = ArtifactRevision.parse(await response.json());
    assert.equal(page.url, at.audience + "/a/" + page.id);
    return { page, path: "/api/artifacts/" + page.id };
  };
  const first = await created(orchard, a.token, "Fictional orchard page");
  const other = await created(meadow, b.token, "Fictional meadow page");
  await expect("A creator releasing a public website", 403, orchard.host, first.path + "/website", {
    method: "PUT",
    token: a.token,
    json: { revision: first.page.revision },
  });
  const read = await expect("The agent's read", 200, orchard.host, first.path, { token: a.token });
  assert.equal(ArtifactRevision.parse(await read.json()).manifestDigest, first.page.manifestDigest);
  // The browser and the agent of one subject are one actor, so the session reads it too.
  await expect("The same person's browser read", 200, orchard.host, first.path, { cookie });
  await expect("An anonymous read", 401, orchard.host, first.path);
  await expect("Orchard's token at meadow", 401, meadow.host, other.path, { token: a.token });
  await expect("Meadow's token at orchard", 401, orchard.host, first.path, { token: b.token });
  await expect("Orchard's session at meadow", 401, meadow.host, other.path, { cookie });
  await expect("Orchard's artifact at meadow", 404, meadow.host, first.path, { token: b.token });

  // The same label is not the same person.
  const twin = await agent(orchard, lookalike);
  await expect("A lookalike's read", 404, orchard.host, first.path, { token: twin.token });
  const low = await agent(orchard, reader);
  const memberCreate = await create(orchard, low.token, "Not allowed");
  assert.equal(memberCreate.status, 403, "A member's create answered " + memberCreate.status);
  console.log(
    "proof: agents created and read artifacts in their own workspace only; a shared label linked nobody.",
  );

  // Workspace access: a coworker without a grant gets in, only as far as the owner allows.
  const access = first.path + "/workspace-access";
  const allow = (role: string | null, token = a.token) =>
    send(orchard.host, access, { method: "PUT", token, json: { role } });
  const coworker = { token: low.token };
  const readerCookie = session((await browser(orchard, reader)).response);
  const sharedPage = "/a/" + first.page.id;
  const asPerson = { cookie: readerCookie, headers: { Accept: "text/html" } };
  await expect("A coworker's read before access", 404, orchard.host, first.path, coworker);
  await expect("A coworker's page before access", 404, orchard.host, sharedPage, asPerson);
  assert.equal((await allow("viewer", low.token)).status, 404, "A coworker let themselves in.");
  assert.equal((await allow("editor")).status, 400, "The workspace was offered publishing.");
  assert.equal(
    (await allow("viewer")).status,
    200,
    "The owner could not open it to the workspace.",
  );
  await expect("A coworker's read", 200, orchard.host, first.path, coworker);
  await expect("A coworker's page", 200, orchard.host, sharedPage, asPerson);
  await expect("A viewer's comment history", 403, orchard.host, first.path + "/comments", coworker);
  assert.equal((await allow(null, low.token)).status, 403, "A viewer changed workspace access.");
  await expect("Another workspace's read", 404, meadow.host, first.path, { token: b.token });
  await expect("An anonymous read of a shared page", 401, orchard.host, first.path);
  assert.equal((await allow("contributor")).status, 200);
  await expect("A contributor's comments", 200, orchard.host, first.path + "/comments", coworker);
  assert.equal((await allow(null)).status, 200);
  await expect("A coworker's read after access", 404, orchard.host, first.path, coworker);
  await expect("A coworker's page after access", 404, orchard.host, sharedPage, asPerson);
  console.log(
    "proof: workspace access let a coworker in without a grant, only as far as the owner allowed, and ended on their next request.",
  );

  // Nothing local extends or raises an admission.
  const roster = async (at: Workspace) => {
    const response = await expect("The operator's roster", 200, at.host, "/admin/actors", {
      token: operatorToken,
    });
    const actors = record(await response.json())?.["actors"];
    assert.ok(Array.isArray(actors));
    return actors.map((each: unknown) => record(each) ?? {});
  };
  const people = await roster(orchard);
  assert.equal(people.length, 3, "Orchard has " + people.length + " actors, expected 3");
  const others = await roster(meadow);
  assert.equal(others.length, 1, "Meadow has " + others.length + " actors, expected 1");
  for (const actor of [...people, ...others])
    assert.notEqual(actor["hostRole"], "admin", "An organization member became admin.");
  const memberId = people.find((each) => each["label"] === "Fictional reader")?.["id"];
  assert.ok(typeof memberId === "string");
  for (const [who, prefix, credential] of [
    ["The operator", "/admin/actors/", { token: operatorToken }],
    ["An agent", "/api/host/actors/", { token: a.token }],
    ["A browser", "/api/host/actors/", { cookie, origin: orchard.audience }],
  ] as const) {
    refused(
      who + " minting a local token",
      await send(orchard.host, prefix + memberId + "/tokens", { method: "POST", ...credential }),
    );
    refused(
      who + " raising a role",
      await send(orchard.host, prefix + memberId + "/role", {
        method: "PUT",
        json: { role: "admin" },
        ...credential,
      }),
    );
  }
  refused(
    "Claiming setup",
    await send(orchard.host, "/setup", { cookie, headers: { Accept: "text/html" } }),
  );
  const client = await send(orchard.host, cliClientPath);
  if (client.ok) {
    const query = new URLSearchParams({
      response_type: "code",
      client_id: CliClient.parse(await client.json()).client_id,
      redirect_uri: cliRedirectUri,
      scope: "bricole:read",
      state: crypto.randomUUID(),
      resource: orchard.audience + "/api",
      code_challenge: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
      code_challenge_method: "S256",
    });
    refused(
      "OAuth consent",
      await send(orchard.host, "/oauth/authorize?" + query, {
        cookie,
        headers: { Accept: "text/html" },
      }),
    );
  } else refused("The OAuth client route", client);
  console.log("proof: no local token, role change, setup claim or OAuth consent was available.");

  // Quota: the deployment's two creates are shared by every actor of one workspace.
  await created(orchard, twin.token, "Second fictional page");
  const again = await agent(orchard, shared);
  const over = await create(orchard, again.token, "Over quota");
  assert.equal(over.status, 413, "A create over quota answered " + over.status);
  await created(meadow, b.token, "Meadow still creates");
  console.log("proof: one workspace spent its quota, a fresh exchange did not reset it.");

  // Suspension.
  const operator = { method: "POST", token: operatorToken };
  await expect("Suspending", 200, control, hosts + "/" + orchardId + "/suspend", operator);
  await expect("A suspended read", 404, orchard.host, first.path, { token: a.token });
  await expect("A suspended session", 404, orchard.host, "/settings", { cookie });
  await expect("A suspended sign-in", 404, orchard.host, "/auth/oidc");
  await withoutAdapter("A suspended exchange", () =>
    exchange(orchard, issue(orchard, shared, "agent")),
  );
  await expect("Meadow during suspension", 200, meadow.host, other.path, { token: b.token });
  await expect("Resuming", 200, control, hosts + "/" + orchardId + "/resume", operator);
  const resumed = await agent(orchard, shared);
  await expect("A read after resuming", 200, orchard.host, first.path, { token: resumed.token });
  console.log("proof: suspension stopped one workspace's reads, sign-in and exchange only.");

  /**
   * An agent's event stream that only listens, and the first frame the host sends on it. It reads
   * the frames itself: the local runtime keeps a hibernating socket's connection open for ten
   * seconds after its close frame, and a WebSocket client reports the close only after that.
   */
  const listen = async (at: Workspace, path: string, token: string) => {
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
    const accepted = new Bun.CryptoHasher("sha1")
      .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");
    const opened = Promise.withResolvers<boolean>();
    type Frame = { first: number; code: number; reason: string; at: number };
    const frame = Promise.withResolvers<Frame | "lost">();
    const { hostname, port } = new URL(url);
    const socket = connect({ host: hostname, port: Number(port), rejectUnauthorized: false }, () =>
      socket.write(
        [
          "GET " + path + " HTTP/1.1",
          "Host: " + at.host,
          "Authorization: Bearer " + token,
          "Connection: Upgrade",
          "Upgrade: websocket",
          "Sec-WebSocket-Version: 13",
          "Sec-WebSocket-Key: " + key,
          "\r\n",
        ].join("\r\n"),
      ),
    );
    const lost = () => {
      opened.resolve(false);
      frame.resolve("lost");
    };
    socket.on("error", lost);
    socket.on("close", lost);
    let upgraded = false;
    let received = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      if (!upgraded) {
        const end = received.indexOf("\r\n\r\n");
        if (end === -1) return;
        const head = received.subarray(0, end).toString().split("\r\n");
        received = received.subarray(end + 4);
        upgraded = true;
        opened.resolve(
          (head[0] ?? "").startsWith("HTTP/1.1 101 ") &&
            head.some((line) => /^sec-websocket-accept: /i.test(line) && line.endsWith(accepted)),
        );
      }
      // A close frame is a control frame, so its length always fits the second byte.
      const length = received[1];
      if (length === undefined || received.length < 2 + length) return;
      const code = length < 2 ? 0 : received.readUInt16BE(2);
      const reason = received.subarray(4, 2 + length).toString();
      frame.resolve({ first: received[0] ?? 0, code, reason, at: Date.now() });
    });
    const open = await Promise.race([opened.promise, Bun.sleep(5_000).then(() => false)]);
    assert.ok(open, "The event stream's upgrade was not accepted.");
    return { socket, frame: frame.promise };
  };

  // A create provisions nothing, so the event stream's binding arrives with a publish.
  const page = onePage("Fictional orchard page");
  const published = await expect("Publishing live updates", 200, orchard.host, first.path, {
    method: "PUT",
    token: resumed.token,
    headers: { "If-Match": '"r' + first.page.revision + '"' },
    json: { ...page, manifest: { ...page.manifest, bindings: ["live"] } },
  });
  const { revision } = PublishAnswer.parse(await published.json());

  // Offboarding: fresh exchanges fail at once, and what was issued dies at its own expiry.
  const lifetimeMs = 15_000;
  const brief = await agent(orchard, shared, { lifetimeMs });
  const briefCookie = session((await browser(orchard, shared, { lifetimeMs })).response);
  const issuedBy = Date.now() + lifetimeMs;
  const minted = await send(orchard.host, first.path + "/publish-credentials", {
    method: "POST",
    token: brief.token,
  });
  let credential: string | undefined;
  if (minted.ok) {
    const body = record(await minted.json());
    assert.ok(typeof body?.["credential"] === "string");
    credential = body["credential"];
    assert.ok(
      expiry(body["expiresAt"]) <= brief.expiresAt,
      "A publish credential outlives the token that minted it.",
    );
  } else refused("Minting a publish credential", minted);
  await expect("A brief token", 200, orchard.host, first.path, { token: brief.token });
  await expect("A brief session", 200, orchard.host, first.path, { cookie: briefCookie });
  const eventsPath = "/a/" + first.page.id + "/events";
  const stream = await listen(orchard, eventsPath, brief.token);

  const early = issue(orchard, shared, "agent");
  const leaving = await begin(orchard);
  membersOf(orchard).delete(shared);
  await denied("A removed member's earlier code", exchange(orchard, early));
  await denied("A removed member's agent", exchange(orchard, issue(orchard, shared, "agent")));
  await denied(
    "A removed member's browser",
    finish(orchard, leaving, issue(orchard, shared, "session", leaving.state)),
  );
  await expect("Their other organization", 200, meadow.host, other.path, {
    token: (await agent(meadow, shared)).token,
  });

  // Nothing is sent or published on the stream, so only the host's own timer can end it.
  const ended = await Promise.race([
    stream.frame,
    Bun.sleep(Math.max(0, brief.expiresAt - Date.now()) + closeWithinMs).then(() => undefined),
  ]);
  stream.socket.destroy();
  assert.ok(ended, "The host sent no close within " + closeWithinMs + " ms of the deadline.");
  assert.ok(ended !== "lost", "The idle stream's connection dropped without a close frame.");
  assert.equal(ended.first, 0x88, "The idle stream's first frame was not a whole close frame.");
  assert.equal(ended.code, closeCodes.credentialEnded, "The idle stream closed with " + ended.code);
  assert.notEqual(ended.reason, "", "The host did not say why the stream closed.");
  const late = ended.at - brief.expiresAt;
  assert.ok(late >= 0, "The idle stream closed " + -late + " ms before its deadline.");
  assert.ok(late <= closeWithinMs, "The idle stream closed " + late + " ms late.");
  await expect("The expired token's event stream", 401, orchard.host, eventsPath, {
    token: brief.token,
  });
  console.log(
    "proof: an idle agent WebSocket stayed open until its credential's deadline, and the host closed it with " +
      ended.code +
      " " +
      late +
      " ms after.",
  );

  await Bun.sleep(Math.max(0, issuedBy - Date.now()) + 1000);
  await expect("An expired token", 401, orchard.host, first.path, { token: brief.token });
  await expect("An expired session", 401, orchard.host, first.path, { cookie: briefCookie });
  if (credential !== undefined)
    await expect("An expired publish credential", 401, orchard.host, first.path, {
      method: "PUT",
      token: credential,
      headers: { "If-Match": '"r' + revision + '"' },
      json: onePage("Too late"),
    });
  console.log(
    "proof: removal refused every fresh exchange, and the issued token, session and publish credential ended on time.",
  );
  const logged = await Bun.file(hostLog).text();
  for (const secret of [
    brief.token,
    briefCookie.slice(sessionCookie.length),
    credential,
    provisioningToken,
  ])
    assert.ok(secret === undefined || !logged.includes(secret), "The host logged a credential.");
}

/** Run once per process: the fictional provider shares membership and single-use codes for the run. */
export async function withOrganizations(probe?: ClientProbe) {
  const fixture = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      try {
        const input: unknown = await request.json();
        const { pathname } = new URL(request.url);
        if (pathname === "/start") return Response.json(startSignIn(input));
        if (pathname === "/exchange") return Response.json(redeem(input));
        return new Response(null, { status: 404 });
      } catch {
        return new Response(null, { status: 400 });
      }
    },
  });
  const { work, operatorToken, start, cleanup } = await proofRun();
  try {
    assert.ok(fixture.port);
    const provisioningToken = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
      "base64url",
    );
    const config = await workerConfig(work, fixture.port, provisioningToken);
    const { url } = await start(config);
    await prove(url, operatorToken, provisioningToken, join(work, "wrangler.log"), probe);
    assert.deepEqual(contractErrors, []);
    if (probe) return;

    // One value for both secrets would make every provisioning caller the operator.
    const misconfigured = await start({
      ...config,
      env: { ...config.env, PROVISIONING_TOKEN: operatorToken },
    });
    for (const [host, path] of [
      [control, "/operator/hosts/lookup"],
      [orchard.host, "/admin/actors"],
    ] as const) {
      const response = await local(misconfigured.url + path, {
        method: path.startsWith("/admin") ? "GET" : "POST",
        headers: { Host: host, Authorization: "Bearer " + operatorToken },
        signal: AbortSignal.timeout(15_000),
      });
      assert.equal(response.status, 404, path + " answered " + response.status);
    }
    console.log("proof: equal operator and provisioning tokens turned the operator routes off.");
  } catch (error) {
    for (const problem of contractErrors) console.error("proof: " + problem);
    throw error;
  } finally {
    fixture.stop(true);
    await cleanup();
  }
}

if (import.meta.main) await withOrganizations();
