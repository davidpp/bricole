// bun tools/proof-managed.ts exercises the public HTTP surfaces of one local Worker.
import { ArtifactRevision, CliClient, cliClientPath } from "@bricole/protocol";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readJsonc } from "../packages/operator/src/check";
import { parseConfig } from "../packages/operator/src/config";
import { generateHost, relocate } from "../packages/operator/src/generate";
import { connectMcp, local, onePage, proofActor, proofRun, record, rpcAnswer } from "./proof";

const monthlyQuota = { creates: 2, publishes: 1, uploadBytes: 1000 };
const domain = "hosts.example";
const control = `control.${domain}`;

async function workerConfig(work: string, apps: string) {
  const dir = join(import.meta.dir, "../apps/host");
  const example = await readJsonc(
    join(import.meta.dir, "../packages/operator/bricole.access.example.jsonc"),
  );
  const config = parseConfig(
    JSON.stringify({
      ...example,
      tenancy: {
        domain,
        monthlyQuota,
        ...(apps === domain ? { trustedApps: true } : { appRunsPerMinute: 1 }),
      },
      domains: { host: control, apps },
    }),
  );
  const access = config.identity.access;
  if (!access) throw new Error("The proof needs Access settings.");
  const worker = generateHost(await readJsonc(join(dir, "wrangler.jsonc")), config);
  // Local Wrangler gets its secrets from the run's environment, never an account.
  delete worker["account_id"];
  delete worker["routes"];
  delete worker["secrets"];
  const path = join(work, "wrangler.json");
  await Bun.write(path, JSON.stringify(relocate(worker, dir, work)));
  return {
    path,
    hostname: control,
    env: {
      HOME: work,
      XDG_CONFIG_HOME: work,
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_LOG_PATH: join(work, "logs"),
      ACCESS_TEAM_DOMAIN: access.teamDomain,
      ACCESS_AUD: access.audience,
    },
  };
}

type RequestOptions = {
  method?: "POST" | "PUT" | "DELETE";
  revision?: number;
  origin?: string;
  body?: unknown;
  token?: string;
};

const create = (token: string, body: unknown) => ({ method: "POST", token, body }) as const;

// Each workspace is reserved once and retried once, and both requests are recorded.
const provisioned = (host: string) =>
  [0, 1].map(() => ({ action: "host.provision", host, result: "succeeded" }));

async function prove(url: string, operatorToken: string, apps: string) {
  // Only the Host header varies. No request, including a redirect, may leave loopback.
  async function send(host: string, path: string, options: RequestOptions) {
    const { token, method = "GET", body } = options;
    return local(url + path, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Host: host,
        ...(options.origin && { Origin: options.origin }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.revision ? { "If-Match": `"r${options.revision}"` } : {}),
        ...(body
          ? {
              "Content-Type":
                body instanceof Uint8Array ? "application/octet-stream" : "application/json",
            }
          : {}),
      },
      ...(body ? { body: body instanceof Uint8Array ? body : JSON.stringify(body) } : {}),
    });
  }
  async function expect(host: string, path: string, status: number, options: RequestOptions = {}) {
    const response = await send(host, path, options);
    const { method = "GET" } = options;
    if (response.status !== status)
      throw new Error(`${method} ${host}${path} answered ${response.status}, expected ${status}.`);
    return response;
  }

  const operator = { method: "POST", token: operatorToken } as const;
  const hosts = "/operator/hosts";

  if (apps === domain) {
    for (const slug of ["art-river", "site-river", "view-river"]) {
      await expect(control, hosts, 400, {
        ...operator,
        body: { slug, externalId: slug, ownerSubject: "owner" },
      });
      await expect(slug + "." + domain, "/healthz", 404);
    }
  }
  async function provision(slug: string) {
    const body = {
      ...(slug === "orchard" && { originLabel: "slug" }),
      slug,
      externalId: `proof-${slug}`,
      ownerSubject: `owner-${slug}`,
    };
    const register = async (status: number) => {
      const response = await expect(control, hosts, status, { ...operator, body });
      const host = record(await response.json());
      const id = host?.["id"];
      if (
        typeof id !== "string" ||
        !/^[0-9a-f]{24}$/.test(id) ||
        host?.["slug"] !== slug ||
        host["status"] !== "active"
      )
        throw new Error(`Invalid registration for ${slug}.`);
      return id;
    };
    const id = await register(201);
    const recovered = await expect(control, hosts + "/lookup", 200, {
      ...operator,
      body: { externalId: body.externalId },
    });
    if (record(await recovered.json())?.["id"] !== id)
      throw new Error("External ID resolved to a different reservation.");
    if ((await register(200)) !== id) throw new Error(`Retry changed ${slug}'s host ID.`);
    return {
      id,
      slug,
      externalId: body.externalId,
      suffix: body.originLabel ? slug : id,
      hostname: `${slug}.${domain}`,
    };
  }

  async function publish({
    id,
    hostname,
    suffix,
  }: {
    id: string;
    hostname: string;
    suffix: string;
  }) {
    const { token } = await proofActor({ url, hostname }, operatorToken);
    const title = `Fictional page for ${hostname}`;
    const createBody = { title, ...onePage(title), requestKey: crypto.randomUUID() };
    const created = await expect(hostname, "/api/artifacts", 201, {
      token,
      method: "POST",
      body: createBody,
    });
    const page = ArtifactRevision.parse(await created.json());
    const path = `/api/artifacts/${page.id}`;
    if (page.url !== `https://${hostname}/a/${page.id}`)
      throw new Error(`Wrong artifact URL for ${hostname}.`);

    async function readPage() {
      const response = await expect(hostname, path, 200, { token });
      const head = ArtifactRevision.parse(await response.json());
      if (
        head.id !== page.id ||
        head.title !== title ||
        head.manifestDigest !== page.manifestDigest
      )
        throw new Error(`Wrong private page for ${hostname}.`);
    }
    await readPage();
    await expect(hostname, path, 401);

    const label = `site-${page.id.slice(4)}`;
    const site = `${label}-${suffix}.${apps}`;
    await expect(site, "/", 404);
    const release = await expect(hostname, path + "/website", 200, {
      token,
      method: "PUT",
      body: { revision: page.revision },
    });
    if (record(await release.json())?.["url"] !== `https://${site}`)
      throw new Error(`Wrong website URL for ${hostname}.`);
    async function readSite() {
      const response = await expect(site, "/", 200);
      if (!(await response.text()).includes(title))
        throw new Error(`Wrong website for ${hostname}.`);
    }
    await readSite();
    return { id, hostname, suffix, token, path, label, site, readPage, readSite, createBody };
  }

  await expect(`unknown.${domain}`, "/api", 404);
  await expect(control, hosts, 401, { method: "POST" });
  const first = await provision("orchard");
  const second = await provision("meadow");
  if (first.id === second.id) throw new Error("Both hosts received the same ID.");
  console.log(
    "proof: unknown host and unauthenticated provisioning refused; two hosts created and retried.",
  );

  // Follow one page at a time so the proof crosses every cursor boundary.
  async function pages(path: string, key: "hosts" | "entries", limit: number) {
    const items: Record<string, unknown>[] = [];
    for (let cursor = ""; ;) {
      const query = `?limit=${limit}` + (cursor && `&cursor=${cursor}`);
      const response = await expect(control, path + query, 200, { token: operatorToken });
      const page = record(await response.json());
      const rows = page?.[key];
      if (!Array.isArray(rows) || rows.length > limit) throw new Error(`Invalid page of ${key}.`);
      for (const row of rows) {
        const item = record(row);
        assert.ok(item, "Expected a record in " + key);
        items.push(item);
      }
      const next = page?.["nextCursor"];
      if (next === null) return items;
      if (
        typeof next !== "string" ||
        next === cursor ||
        rows.length !== limit ||
        items.length > 100
      )
        throw new Error(`The ${key} traversal did not advance.`);
      cursor = next;
    }
  }
  async function checkInventory(suspended?: string) {
    const expected = [first, second]
      .map(({ id, slug, externalId }) => ({
        id,
        slug,
        externalId,
        status: id === suspended ? "suspended" : "active",
      }))
      .toSorted((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(await pages(hosts, "hosts", 1), expected);
  }
  await checkInventory();

  async function client(hostname: string) {
    const metadata = await expect(hostname, "/.well-known/oauth-authorization-server", 200);
    if (record(await metadata.json())?.["issuer"] !== `https://${hostname}`)
      throw new Error("The OAuth issuer did not match the personal host.");
    const response = await expect(hostname, cliClientPath, 200);
    return CliClient.parse(await response.json()).client_id;
  }
  const firstClient = await client(first.hostname);
  if (
    firstClient === (await client(second.hostname)) ||
    firstClient !== (await client(first.hostname))
  )
    throw new Error("OAuth client registration was shared or unstable.");
  console.log(
    "proof: each personal host announced its own issuer and registered a distinct CLI client.",
  );

  const a = await publish(first);
  const b = await publish(second);
  for (const [own, other] of [
    [a, b],
    [b, a],
  ] as const) {
    await expect(other.hostname, own.path, 401, { token: own.token });
    await expect(other.hostname, own.path, 404, { token: other.token });
    await expect(`${own.label}-${other.suffix}.${apps}`, "/", 404);
    await expect(`${own.label}.${apps}`, "/", 404);
  }
  console.log(
    "proof: two private artifacts and generated websites served only on their own hosts.",
  );

  await expect(`${a.label}-${a.id}.${apps}`, "/", 404);
  await expect(`${b.label}-${b.hostname.split(".")[0]}.${apps}`, "/", 404);
  const quota = `${hosts}/${a.id}/quota`;
  const readQuota = async (path = quota) => {
    const response = await expect(control, path, 200, { token: operatorToken });
    return record(await response.json());
  };
  const setQuota = async (body: unknown, status = 200) =>
    expect(control, quota, status, { method: "PUT", token: operatorToken, body });
  await expect(control, quota, 401, { token: a.token });
  await expect(control, `${hosts}/${"0".repeat(24)}/quota`, 404, { token: operatorToken });
  await setQuota({ creates: 10 }, 400);
  await setQuota({ ...monthlyQuota, creates: -1 }, 400);
  const initial = await readQuota();
  const size = a.createBody.manifest.files.reduce((sum, file) => sum + file.size, 0);
  if (
    initial?.["source"] !== "deployment" ||
    record(initial["limits"])?.["creates"] !== 2 ||
    record(initial["used"])?.["uploadBytes"] !== size
  )
    throw new Error("The managed quota did not count the first inline upload.");

  // Two unrelated principals race for the one remaining create. The artifact listing
  // may not even have arrived when the second request reaches the directory.
  const other = await proofActor({ url, hostname: a.hostname }, operatorToken);
  const attempts = await Promise.all(
    [a.token, other.token].map((token) =>
      send(a.hostname, "/api/artifacts", create(token, { title: "Final slot" })),
    ),
  );
  if (
    attempts
      .map((r) => r.status)
      .toSorted()
      .join() !== "201,413"
  )
    throw new Error("Concurrent actors did not share the final create.");
  const retry = await expect(a.hostname, "/api/artifacts", 201, create(a.token, a.createBody));
  if (ArtifactRevision.parse(await retry.json()).id !== a.path.split("/").at(-1))
    throw new Error("Retry under quota returned another artifact.");
  const post = await connectMcp(url + "/mcp", other.token, a.hostname);
  const denied = await post({
    id: 2,
    method: "tools/call",
    params: { name: "create_artifact", arguments: { title: "No extra slot" } },
  });
  const result = record((await rpcAnswer(denied, 2, 15000))?.["result"]);
  if (
    result?.["isError"] !== true ||
    record(result["structuredContent"])?.["error"] !== "too-large"
  )
    throw new Error("MCP did not honor the HTTP create budget.");
  await a.readPage();
  await a.readSite();
  await expect(b.hostname, "/api/artifacts", 201, create(b.token, { title: "Other tenant" }));
  await setQuota({ creates: null, publishes: 1, uploadBytes: size + 3 });
  const raw = new TextEncoder().encode("abc");
  const digest = "sha256:" + new Bun.CryptoHasher("sha256").update(raw).digest("hex");
  const upload = { token: a.token, method: "PUT", body: raw } as const;
  const blobPath = a.path + "/blobs/" + digest;
  const update = {
    token: a.token,
    method: "PUT",
    revision: 1,
    body: onePage("New version"),
  } as const;
  await expect(a.hostname, a.path, 413, update);
  const byDigest = {
    entry: "index.html",
    files: [{ path: "index.html", type: "text/html", digest, size: raw.length }],
  };
  const next = { ...update, body: { title: "Renamed", manifest: byDigest } };
  await expect(a.hostname, a.path, 422, next);
  await expect(a.hostname, blobPath, 201, upload);
  await expect(a.hostname, blobPath, 413, upload);
  await expect(
    a.hostname,
    "/api/artifacts",
    413,
    create(a.token, { title: "Over", ...onePage("Over") }),
  );
  await expect(a.hostname, a.path, 200, next);
  await expect(a.hostname, a.path, 200, next);
  await expect(a.hostname, a.path, 413, { ...next, revision: 2 });
  const changed = await readQuota();
  const used = record(changed?.["used"]);
  if (
    changed?.["source"] !== "workspace" ||
    used?.["creates"] !== 2 ||
    used["publishes"] !== 1 ||
    used["uploadBytes"] !== size + 3
  )
    throw new Error("An override, refusal or replay changed the wrong counter.");
  // An unfinished reservation may retry with a different bundle, but cannot bypass the byte cap.
  const reserved = { title: "Unfinished", requestKey: crypto.randomUUID() };
  await expect(
    a.hostname,
    "/api/artifacts",
    422,
    create(other.token, {
      ...reserved,
      manifest: byDigest,
    }),
  );
  await expect(
    a.hostname,
    "/api/artifacts",
    413,
    create(other.token, {
      ...reserved,
      ...onePage("Different retry"),
    }),
  );
  await expect(a.hostname, "/api/artifacts", 201, create(other.token, reserved));
  await expect(control, quota, 200, { method: "DELETE", token: operatorToken });
  await expect(
    a.hostname,
    "/api/artifacts",
    413,
    create(other.token, { title: "Back to default" }),
  );
  const restored = await readQuota();
  if (restored?.["source"] !== "deployment" || record(restored["used"])?.["creates"] !== 3)
    throw new Error("Removing the override reset usage.");
  console.log(
    "proof: workspace quotas isolated concurrent actors, HTTP/MCP, retries and byte uploads.",
  );

  await expect(control, `${hosts}/${a.id}/suspend`, 200, operator);
  await checkInventory(a.id);
  await expect(a.hostname, a.path, 404, { token: a.token });
  await expect(a.site, "/", 404);
  await expect(a.hostname, cliClientPath, 404);
  await expect(a.hostname, "/mcp", 404, { method: "POST", token: a.token });
  await b.readPage();
  await b.readSite();
  await expect(control, `${hosts}/${a.id}/resume`, 200, operator);
  await expect(a.hostname, a.path, 200, { token: a.token });
  await a.readSite();
  console.log(
    "proof: suspension blocked private and website reads on one host only; resume restored both.",
  );
  await setQuota({ ...monthlyQuota, publishes: null, uploadBytes: null, appRuns: 1 });
  for (const [workspace, revision] of [
    [a, 2],
    [b, 1],
  ] as const) {
    const title = "Test public runtime";
    const pageFiles = onePage(title);
    const source = 'export default { fetch() { return new Response("served"); } };';
    const bytes = new TextEncoder().encode(source);
    const serverDigest = "sha256:" + new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    pageFiles.manifest.files.push({
      path: "server.js",
      type: "text/javascript",
      digest: serverDigest,
      size: bytes.length,
    });
    pageFiles.content[serverDigest] = { utf8: source };
    const server = {
      main: "server.js",
      compatibilityDate: "2026-11-18",
      publicPostPaths: ["/submit"],
    };

    const { hostname, path, token } = workspace;
    await expect(hostname, path, 200, {
      token,
      method: "PUT",
      revision,
      body: { ...pageFiles, manifest: { ...pageFiles.manifest, server } },
    });
    await expect(hostname, path + "/website", 200, {
      token,
      method: "PUT",
      body: { revision: revision + 1 },
    });
  }
  const submit = (site: string) =>
    send(site, "/submit", { method: "POST", origin: "https://" + site });

  const chargedRuns = async (id: string) =>
    record((await readQuota(`${hosts}/${id}/quota`))?.["used"])?.["appRuns"];
  const responses = await Promise.all([submit(a.site), submit(a.site)]);
  assert.deepEqual(responses.map(({ status }) => status).toSorted(), [200, 503]);
  assert.equal(await chargedRuns(a.id), 1, "Only the admitted request should cost a run.");
  await expect(a.site, "/", 200);

  const firstRunB = await submit(b.site);
  assert.equal(firstRunB.status, 200, "A's run limit should not block B.");
  assert.equal(await firstRunB.text(), "served");
  assert.equal(await chargedRuns(b.id), 1);
  if (apps !== domain) {
    // B has no monthly ceiling. If the clock just crossed a UTC minute, fill the new minute.
    let nextRunB = await submit(b.site);
    let admitted = 1;
    if (nextRunB.status === 200) {
      assert.equal(await nextRunB.text(), "served");
      admitted++;
      assert.equal(await chargedRuns(b.id), admitted);
      nextRunB = await submit(b.site);
    }
    assert.equal(nextRunB.status, 503, "B's minute limit should refuse a second run.");
    assert.equal(await chargedRuns(b.id), admitted, "A refused run must not cost a monthly run.");
    await expect(b.site, "/", 200);
    console.log("proof: B's minute limit refused a run without charging or blocking static reads.");
  }
  console.log(
    "proof: one concurrent website POST admitted, one refused, other tenant and static reads unaffected.",
  );

  const auditPath = "/operator/audit";
  for (const path of [hosts, auditPath]) {
    await expect(control, path, 401);
    await expect(control, path, 401, { token: a.token });
    await expect(control, path + "?limit=101", 400, { token: operatorToken });
    await expect(a.hostname, path, 404, { token: operatorToken });
  }
  const entries = await pages(auditPath, "entries", 3);
  const refused = { action: "host.provision", host: null, result: "refused" };
  const trail = [
    ...(apps === domain ? [refused, refused, refused] : []),
    ...provisioned(a.id),
    ...provisioned(b.id),
    ...["quota.replace", "quota.reset", "host.suspend", "host.resume", "quota.replace"].map(
      (action) => ({ action, host: a.id, result: "succeeded" }),
    ),
  ].toReversed();
  assert.deepEqual(
    entries.map(({ action, host, result: outcome }) => ({ action, host, result: outcome })),
    trail,
    "The audit trail must match the control changes in reverse order.",
  );
  assert.ok(entries.every((entry) => entry["role"] === "operator"));
  if (/orchard|meadow|river|owner|proof|example/.test(JSON.stringify(entries)))
    throw new Error("The audit trail kept a name or request detail.");
  console.log(
    "proof: only the operator token paged the full inventory and an audit trail without request details.",
  );
}

for (const apps of ["apps.example", domain]) {
  console.log("proof: managed workspace zone " + domain + ", app zone " + apps);
  const { work, operatorToken, start, cleanup } = await proofRun();
  try {
    const { url } = await start(await workerConfig(work, apps));
    await prove(url, operatorToken, apps);
  } finally {
    await cleanup();
  }
}
