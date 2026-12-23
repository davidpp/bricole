// bun tools/proof-promotion.ts restarts a populated local Worker with its promoted configuration.
// It also rehearses two failed rollouts on the same storage, each recovered by a forward deploy:
// a promotion missing a managed secret, and a rollback to code that predates the registry's schema.
// Last, it turns public websites off, breaks that setting and turns them back on.
import { ArtifactRevision, CliClient, cliClientPath } from "@bricole/protocol";
import { cp, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { readJsonc } from "../packages/operator/src/check";
import { parseConfig } from "../packages/operator/src/config";
import { generateHost, relocate } from "../packages/operator/src/generate";
import { local, onePage, proofActor, proofRun, record } from "./proof";

const domains = { host: "desk.original.example", apps: "original.example", labelSuffix: "-desk" };
const promotion = {
  apps: "apps.example",
  access: { teamDomain: "https://fiction.cloudflareaccess.com", audience: "new-aud" },
};
const originalId = "000000000000000000000000";
const alias = "www.harvest.example";
const hosts = "/operator/hosts";
const artifacts = "/api/artifacts";

/** A page whose server answers one public POST path. */
function pageWithForm(title: string) {
  const { manifest, content } = onePage(title);
  const source = 'export default { fetch() { return new Response("served"); } };';
  const bytes = new TextEncoder().encode(source);
  const digest = "sha256:" + new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const file = { path: "server.js", type: "text/javascript", digest, size: bytes.length };
  return {
    manifest: {
      ...manifest,
      files: [...manifest.files, file],
      server: {
        main: file.path,
        compatibilityDate: "2026-11-18",
        publicPostPaths: ["/submit"],
      },
    },
    content: { ...content, [digest]: { utf8: source } },
  };
}

/**
 * The host as a release before the newest registry migration: a copy of the source that knows one
 * migration fewer. The checkout is never edited, and no published release has to be fetched.
 */
async function olderHost(work: string): Promise<string> {
  const root = join(import.meta.dir, "..");
  const older = join(work, "older");
  const host = join(older, "apps/host");
  await mkdir(host, { recursive: true });
  await cp(join(root, "tsconfig.base.json"), join(older, "tsconfig.base.json"));
  for (const path of ["src", "dist/wrapper", "tsconfig.json", "package.json"])
    await cp(join(root, "apps/host", path), join(host, path), { recursive: true });
  await symlink(join(root, "apps/host/node_modules"), join(host, "node_modules"));
  const store = join(host, "src/hosting/registry-store.ts");
  const current = await Bun.file(store).text();
  const known = 'applyMigrations(storage, migrations, "host registry")';
  if (current.split(known).length !== 2)
    throw new Error("The registry no longer applies its migrations where the rehearsal expects.");
  await Bun.write(
    store,
    current.replace(known, 'applyMigrations(storage, migrations.slice(0, -1), "host registry")'),
  );
  return join(host, "src/worker.ts");
}

async function workerConfig(
  work: string,
  promoted: boolean,
  domain: string,
  fault?: "missing-secret" | "older-release" | "malformed-policy",
  policy: { publicWebsites?: boolean; websites?: Record<string, string> } = {},
) {
  const dir = join(import.meta.dir, "../apps/host");
  const example = await readJsonc(
    join(import.meta.dir, "../packages/operator/bricole.access.example.jsonc"),
  );
  const config = parseConfig(
    JSON.stringify({
      ...example,
      domains,
      ...(policy.websites && { websites: policy.websites }),
      resources: { oauthKv: "1".repeat(32) },
      ...(promoted && {
        tenancy: {
          domain,
          promotion,
          publicWebsites: policy.publicWebsites,
          ...(domain === domains.apps && { trustedApps: true, slugSuffix: "-pilot" }),
        },
      }),
    }),
  );
  const access = config.identity.access;
  if (!access) throw new Error("The proof needs Access settings.");
  const worker = generateHost(await readJsonc(join(dir, "wrangler.jsonc")), config);
  delete worker["account_id"];
  delete worker["routes"];
  delete worker["secrets"];
  if (fault === "malformed-policy")
    worker["vars"] = { ...record(worker["vars"]), MANAGED_PUBLIC_WEBSITES: "off" };
  const path = join(work, (fault ?? (promoted ? "promoted" : "single")) + ".json");
  const relocated = relocate(worker, dir, work);
  if (fault === "older-release") relocated["main"] = await olderHost(work);
  await Bun.write(path, JSON.stringify(relocated));
  return {
    path,
    hostname: promoted ? "control." + domain : domains.host,
    env: {
      HOME: work,
      XDG_CONFIG_HOME: work,
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_LOG_PATH: join(work, "logs"),
      ACCESS_TEAM_DOMAIN: access.teamDomain,
      ACCESS_AUD: access.audience,
      ...(promoted && {
        MANAGED_ACCESS_TEAM_DOMAIN: promotion.access.teamDomain,
        ...(fault !== "missing-secret" && { MANAGED_ACCESS_AUD: promotion.access.audience }),
      }),
    },
  };
}

type Options = {
  token?: string;
  method?: "POST" | "PUT";
  body?: unknown;
  revision?: number;
  origin?: string;
};

for (const domain of ["hosts.example", domains.apps]) {
  const control = "control." + domain;
  const slug = domain === domains.apps ? "meadow-pilot" : "meadow";
  console.log("proof: promoting onto " + domain + " with app zone " + promotion.apps);
  const { work, operatorToken, start, cleanup } = await proofRun();
  try {
    const { url } = await start(await workerConfig(work, false, domain));

    // Only the Host header changes. Never send a credential away from loopback.
    async function expect(host: string, path: string, status: number, options: Options = {}) {
      const { method = "GET", token, body, revision, origin } = options;
      const response = await local(url + path, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Host: host,
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(body !== undefined && { "Content-Type": "application/json" }),
          ...(revision && { "If-Match": `"r${revision}"` }),
          ...(origin && { Origin: origin }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (response.status !== status)
        throw new Error(
          `${method} ${host}${path} answered ${response.status}, expected ${status}.`,
        );
      return response;
    }

    /** Starts a Worker no origin of which becomes healthy, and waits for its refusal instead. */
    async function startRefused(config: Awaited<ReturnType<typeof workerConfig>>) {
      const faulty = start(config).then(
        () => "became healthy",
        () => "did not start",
      );
      for (;;) {
        const answer = await Promise.race([
          faulty,
          local(url + "/healthz", {
            headers: { Host: domains.host },
            signal: AbortSignal.timeout(3000),
          }).then(
            (response) => response.status,
            () => undefined,
          ),
        ]);
        if (answer === 503) return;
        if (typeof answer === "string") throw new Error(`The faulty deployment ${answer}.`);
        await Bun.sleep(200);
      }
    }

    async function populate(hostname: string, suffix: string, apps: string) {
      const { token } = await proofActor({ url, hostname }, operatorToken);
      const title = `Orchard notes on ${hostname}`;
      const created = await expect(hostname, artifacts, 201, {
        method: "POST",
        token,
        body: { title, ...onePage(title) },
      });
      const page = ArtifactRevision.parse(await created.json());
      const path = `${artifacts}/${page.id}`;
      const site = `site-${page.id.slice(4)}${suffix}.${apps}`;
      const release = await expect(hostname, path + "/website", 200, {
        token,
        method: "PUT",
        body: { revision: page.revision },
      });
      if (
        page.url !== `https://${hostname}/a/${page.id}` ||
        record(await release.json())?.["url"] !== `https://${site}`
      )
        throw new Error(`Wrong private or public URL on ${hostname}.`);

      async function check(expected = page) {
        const read = await expect(hostname, path, 200, { token });
        const head = ArtifactRevision.parse(await read.json());
        if (
          head.url !== page.url ||
          head.revision !== expected.revision ||
          head.manifestDigest !== expected.manifestDigest
        )
          throw new Error(`Wrong private revision on ${hostname}.`);
        await expect(hostname, new URL(page.url).pathname, 200, { token });
        const website = await expect(site, "/", 200);
        if (!(await website.text()).includes(title)) throw new Error(`Wrong website on ${site}.`);
      }
      await check();
      return { hostname, token, path, site, page, check };
    }

    async function clientId(host: string) {
      const response = await expect(host, cliClientPath, 200);
      return CliClient.parse(await response.json()).client_id;
    }

    const originalClient = await clientId(domains.host);
    const original = await populate(domains.host, domains.labelSuffix, domains.apps);
    const admin = await proofActor({ url, hostname: domains.host }, operatorToken, {
      label: "Usage admin",
      hostRole: "admin",
    });
    const standalone = await expect(domains.host, "/api/host/usage", 200, admin);
    if (record(await standalone.json())?.["configured"] !== false)
      throw new Error("The standalone proof has no analytics configured.");
    const operator = { token: operatorToken };
    const workspace = `${hosts}/${originalId}`;

    await startRefused(await workerConfig(work, true, domain, "missing-secret"));
    await expect(domains.host, original.path, 503, { token: original.token });
    await expect(domains.host, original.path, 503, {
      token: original.token,
      method: "PUT",
      revision: 1,
      body: onePage("Refused during the failed promotion"),
    });
    await expect(original.site, "/", 503);
    await expect(control, "/healthz", 503);
    await expect(control, workspace, 503, operator);
    console.log(
      "proof: a promotion missing a managed Access secret refused every origin, the original's writes included.",
    );

    await start(await workerConfig(work, true, domain));
    await original.check();
    await expect(domains.host, "/api/host/usage", 403, admin);
    await expect(domains.host, "/usage/artifacts/" + original.page.id, 404);
    const status = await expect(control, workspace, 200, operator);
    const info = record(await status.json());
    if (info?.["id"] !== originalId || info["status"] !== "active" || "slug" in info)
      throw new Error("The original workspace should be active without a slug.");
    console.log(
      "proof: completing the promotion forward kept the original token, private revision, artifact URL and live website.",
    );

    await expect(control, workspace + "/quota", 200, {
      ...operator,
      method: "PUT",
      body: { creates: 0, publishes: 1, uploadBytes: null },
    });
    const update = {
      token: original.token,
      method: "PUT",
      revision: 1,
      body: onePage("Spring"),
    } as const;
    const published = await expect(domains.host, original.path, 200, update);
    const revised = ArtifactRevision.parse(await published.json());
    if (revised.revision !== 2 || revised.manifestDigest === original.page.manifestDigest)
      throw new Error("Promotion did not preserve the original revision history.");
    await expect(domains.host, original.path, 413, {
      ...update,
      revision: 2,
      body: onePage("Summer"),
    });
    const quota = await expect(control, workspace + "/quota", 200, operator);
    if (record(record(await quota.json())?.["used"])?.["publishes"] !== 1)
      throw new Error("The original workspace did not meter the publish.");
    await original.check(revised);

    if (domain === domains.apps) {
      for (const other of [
        "desk",
        "meadow",
        "art-" + original.page.id.slice(4) + domains.labelSuffix,
      ]) {
        await expect(control, hosts, 400, {
          ...operator,
          method: "POST",
          body: { slug: other, externalId: "proof-meadow", ownerSubject: "owner-meadow" },
        });
      }
      await expect("meadow." + domain, "/healthz", 404);
    }
    const reserve = {
      ...operator,
      method: "POST",
      body: { slug, externalId: "proof-meadow", ownerSubject: "owner-meadow" },
    } as const;
    const registration = await expect(control, hosts, 201, reserve);
    const reservation = record(await registration.json());
    const id = reservation?.["id"];
    if (
      typeof id !== "string" ||
      !/^[a-f0-9]{24}$/.test(id) ||
      id === originalId ||
      reservation?.["ownerIssuer"] !== promotion.access.teamDomain
    )
      throw new Error("Expected a new host ID and the managed Access issuer.");
    const tenant = await populate(`${slug}.${domain}`, "-" + id, promotion.apps);
    const tenantClient = await clientId(tenant.hostname);
    async function checkIsolation() {
      await expect(`site-${original.page.id.slice(4)}-${originalId}.${promotion.apps}`, "/", 404);
      await expect(control, workspace, 401, { token: original.token });
      if (
        (await clientId(domains.host)) !== originalClient ||
        (await clientId(tenant.hostname)) !== tenantClient ||
        tenantClient === originalClient
      )
        throw new Error("Promotion lost or shared the original CLI client.");
      const frame = `art-${original.page.id.slice(4)}${domains.labelSuffix}.${domains.apps}`;
      await expect(frame, "/", 401, { token: tenant.token });
      for (const [own, other] of [
        [original, tenant],
        [tenant, original],
      ] as const) {
        await expect(other.hostname, own.path, 401, { token: own.token });
        await expect(other.hostname, own.path, 404, { token: other.token });
      }
    }
    await checkIsolation();
    console.log(
      "proof: the original accepted one publish under quota; the new host has separate artifacts and tokens.",
    );

    const change = { ...operator, method: "POST" } as const;
    await expect(control, workspace + "/suspend", 200, change);
    await expect(domains.host, original.path, 404, { token: original.token });
    await expect(original.site, "/", 404);
    await tenant.check();
    await expect(control, workspace + "/resume", 200, change);
    await original.check(revised);
    console.log(
      "proof: suspending the original blocked only its own private and public reads; resume restored both.",
    );

    // A suspension must outlive the failed rollout: recovery may not readmit anyone.
    const tenantWorkspace = `${hosts}/${id}`;
    await expect(control, tenantWorkspace + "/suspend", 200, change);
    async function registryState() {
      const paths = [workspace, tenantWorkspace].flatMap((path) => [path, path + "/quota"]);
      const answers = [];
      for (const path of paths)
        answers.push(await (await expect(control, path, 200, operator)).json());
      return answers;
    }
    const before = await registryState();

    await start(await workerConfig(work, true, domain, "older-release"));
    // The control health check never opens the registry, so it stays ok through this failure.
    await expect(control, "/healthz", 200);
    await expect(domains.host, "/healthz", 503);
    await expect(control, workspace, 503, operator);
    await expect(control, hosts, 503, reserve);
    for (const each of [original, tenant]) {
      await expect(each.hostname, each.path, 503, { token: each.token });
      await expect(each.site, "/", 503);
    }
    await expect(domains.host, original.path, 503, { ...update, revision: 2 });
    console.log(
      "proof: code older than the registry refused every workspace while the control health check stayed ok.",
    );

    await start(await workerConfig(work, true, domain));
    if (!Bun.deepEquals(await registryState(), before))
      throw new Error("Recovery changed a reservation, status or quota.");
    const retry = await expect(control, hosts, 200, reserve);
    if (record(await retry.json())?.["id"] !== id)
      throw new Error("Recovery lost the external ID's reservation.");
    await original.check(revised);
    await expect(tenant.hostname, tenant.path, 404, { token: tenant.token });
    await expect(tenant.site, "/", 404);
    await expect(control, tenantWorkspace + "/resume", 200, change);
    await tenant.check();
    await checkIsolation();
    console.log(
      "proof: returning to the current release recovered both workspaces with the same registry, suspension, quotas, revisions, tokens and isolation.",
    );

    // The policy does not depend on which zones are shared, so one of the two runs covers it.
    if (domain === domains.apps) continue;
    const websites = { [alias]: original.page.id };
    await expect(control, workspace + "/quota", 200, {
      ...operator,
      method: "PUT",
      body: { creates: null, publishes: null, uploadBytes: null },
    });
    type Populated = typeof original;
    async function publish(each: Populated, revision: number, title: string) {
      await expect(each.hostname, each.path, 200, {
        token: each.token,
        method: "PUT",
        revision,
        body: pageWithForm(title),
      });
      return revision + 1;
    }
    const release = (each: Populated, revision: number | null, answer: number) =>
      expect(each.hostname, each.path + "/website", answer, {
        token: each.token,
        method: "PUT",
        body: { revision },
      });
    async function serves(site: string, title: string) {
      const page = await expect(site, "/", 200);
      const form = await expect(site, "/submit", 200, {
        method: "POST",
        origin: "https://" + site,
      });
      if (!(await page.text()).includes(title) || (await form.text()) !== "served")
        throw new Error(`Wrong website on ${site}.`);
    }
    async function offline(site: string) {
      await expect(site, "/", 404);
      await expect(site, "/submit", 404, { method: "POST", origin: "https://" + site });
    }
    async function liveRevision(each: Populated) {
      const read = await expect(each.hostname, each.path + "/website", 200, { token: each.token });
      return record(await read.json())?.["liveRevision"];
    }
    const originalLive = await publish(original, 2, "Autumn");
    const tenantLive = await publish(tenant, 1, "Autumn");
    await release(original, originalLive, 200);
    await release(tenant, tenantLive, 200);
    await serves(original.site, "Autumn");
    await serves(tenant.site, "Autumn");

    await start(
      await workerConfig(work, true, domain, undefined, { publicWebsites: false, websites }),
    );
    for (const site of [original.site, alias, tenant.site]) await offline(site);
    const originalHead = await publish(original, originalLive, "Winter");
    const tenantHead = await publish(tenant, tenantLive, "Winter");
    for (const [each, live, head] of [
      [original, originalLive, originalHead],
      [tenant, tenantLive, tenantHead],
    ] as const) {
      await expect(each.hostname, new URL(each.page.url).pathname, 200, { token: each.token });
      await release(each, head, 403);
      if ((await liveRevision(each)) !== live)
        throw new Error("Turning websites off changed a released revision.");
    }
    await release(tenant, null, 200);
    if ((await liveRevision(tenant)) !== null)
      throw new Error("An owner could not take a website offline.");
    console.log(
      "proof: with public websites off, no site or alias answered a GET or POST and releases were refused; private reads, publishes and taking a site offline worked.",
    );

    await startRefused(await workerConfig(work, true, domain, "malformed-policy", { websites }));
    for (const site of [original.site, alias, tenant.site]) await expect(site, "/", 503);
    await expect(original.hostname, original.path, 503, { token: original.token });
    await expect(control, "/healthz", 503);
    console.log("proof: an unreadable public website policy refused every origin.");

    await start(
      await workerConfig(work, true, domain, undefined, { publicWebsites: true, websites }),
    );
    for (const site of [original.site, alias]) await serves(site, "Autumn");
    await offline(tenant.site);
    await release(tenant, tenantHead, 200);
    await serves(tenant.site, "Winter");
    console.log(
      "proof: turning public websites on restored the original's released revision and alias, not the site its owner took offline.",
    );
  } finally {
    await cleanup();
  }
}
