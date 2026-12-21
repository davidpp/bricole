// bun tools/proof-promotion.ts restarts a populated local Worker with its promoted configuration.
import { ArtifactRevision, CliClient, cliClientPath } from "@bricole/protocol";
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
const hosts = "/operator/hosts";
const artifacts = "/api/artifacts";

async function workerConfig(work: string, promoted: boolean, domain: string) {
  const dir = join(import.meta.dir, "../apps/host");
  const example = await readJsonc(
    join(import.meta.dir, "../packages/operator/bricole.access.example.jsonc"),
  );
  const config = parseConfig(
    JSON.stringify({
      ...example,
      domains,
      resources: { oauthKv: "1".repeat(32) },
      ...(promoted && {
        tenancy: {
          domain,
          promotion,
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
  const path = join(work, promoted ? "promoted.json" : "single.json");
  await Bun.write(path, JSON.stringify(relocate(worker, dir, work)));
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
        MANAGED_ACCESS_AUD: promotion.access.audience,
      }),
    },
  };
}

type Options = { token?: string; method?: "POST" | "PUT"; body?: unknown; revision?: number };

for (const domain of ["hosts.example", domains.apps]) {
  const control = "control." + domain;
  const slug = domain === domains.apps ? "meadow-pilot" : "meadow";
  console.log("proof: promoting onto " + domain + " with app zone " + promotion.apps);
  const { work, operatorToken, start, cleanup } = await proofRun();
  try {
    const { url } = await start(await workerConfig(work, false, domain));

    // Only the Host header changes. Never send a credential away from loopback.
    async function expect(host: string, path: string, status: number, options: Options = {}) {
      const { method = "GET", token, body, revision } = options;
      const response = await local(url + path, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Host: host,
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(body !== undefined && { "Content-Type": "application/json" }),
          ...(revision && { "If-Match": `"r${revision}"` }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      if (response.status !== status)
        throw new Error(
          `${method} ${host}${path} answered ${response.status}, expected ${status}.`,
        );
      return response;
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
    await start(await workerConfig(work, true, domain));
    await original.check();
    const operator = { token: operatorToken };
    const workspace = `${hosts}/${originalId}`;
    const status = await expect(control, workspace, 200, operator);
    const info = record(await status.json());
    if (info?.["id"] !== originalId || info["status"] !== "active" || "slug" in info)
      throw new Error("The original workspace should be active without a slug.");
    console.log(
      "proof: the original token, private revision, artifact URL and live website survived promotion.",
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
    const registration = await expect(control, hosts, 201, {
      ...operator,
      method: "POST",
      body: { slug, externalId: "proof-meadow", ownerSubject: "owner-meadow" },
    });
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
    await expect(`site-${original.page.id.slice(4)}-${originalId}.${promotion.apps}`, "/", 404);
    await expect(control, workspace, 401, { token: original.token });
    if (
      (await clientId(domains.host)) !== originalClient ||
      (await clientId(tenant.hostname)) === originalClient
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
  } finally {
    await cleanup();
  }
}
