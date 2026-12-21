// bun tools/proof-managed.ts exercises the public HTTP surfaces of one local Worker.
import { ArtifactRevision, CliClient, cliClientPath } from "@bricole/protocol";
import { join } from "node:path";
import { readJsonc } from "../packages/operator/src/check";
import { parseConfig } from "../packages/operator/src/config";
import { generateHost, relocate } from "../packages/operator/src/generate";
import { local, onePage, proofActor, proofRun, record } from "./proof";

const domain = "hosts.example";
const control = `control.${domain}`;
const apps = "apps.example";

async function workerConfig(work: string) {
  const dir = join(import.meta.dir, "../apps/host");
  const example = await readJsonc(
    join(import.meta.dir, "../packages/operator/bricole.access.example.jsonc"),
  );
  const config = parseConfig(
    JSON.stringify({
      ...example,
      tenancy: { domain },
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
  method?: "POST" | "PUT";
  body?: unknown;
  token?: string;
};

async function prove(url: string, operatorToken: string) {
  // Only the Host header varies. No request, including a redirect, may leave loopback.
  async function expect(host: string, path: string, status: number, options: RequestOptions = {}) {
    const { token, method = "GET", body } = options;
    const response = await local(url + path, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Host: host,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status !== status)
      throw new Error(`${method} ${host}${path} answered ${response.status}, expected ${status}.`);
    return response;
  }

  const operator = { method: "POST", token: operatorToken } as const;
  const hosts = "/operator/hosts";

  async function provision(slug: string) {
    const body = { slug, externalId: `proof-${slug}`, ownerSubject: `owner-${slug}` };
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
    if ((await register(200)) !== id) throw new Error(`Retry changed ${slug}'s host ID.`);
    return { id, hostname: `${slug}.${domain}` };
  }

  async function publish({ id, hostname }: { id: string; hostname: string }) {
    const { token } = await proofActor({ url, hostname }, operatorToken);
    const title = `Fictional page for ${hostname}`;
    const created = await expect(hostname, "/api/artifacts", 201, {
      token,
      method: "POST",
      body: { title, ...onePage(title) },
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
    const site = `${label}-${id}.${apps}`;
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
    return { id, hostname, token, path, label, site, readPage, readSite };
  }

  await expect(`unknown.${domain}`, "/api", 404);
  await expect(control, hosts, 401, { method: "POST" });
  const first = await provision("orchard");
  const second = await provision("meadow");
  if (first.id === second.id) throw new Error("Both hosts received the same ID.");
  console.log(
    "proof: unknown host and unauthenticated provisioning refused; two hosts created and retried.",
  );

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
    await expect(`${own.label}-${other.id}.${apps}`, "/", 404);
    await expect(`${own.label}.${apps}`, "/", 404);
  }
  console.log(
    "proof: two private artifacts and generated websites served only on their own hosts.",
  );

  await expect(control, `${hosts}/${a.id}/suspend`, 200, operator);
  await expect(a.hostname, a.path, 404, { token: a.token });
  await expect(a.site, "/", 404);
  await expect(a.hostname, cliClientPath, 404);
  await expect(a.hostname, "/mcp", 404, { method: "POST", token: a.token });
  await b.readPage();
  await b.readSite();
  await expect(control, `${hosts}/${a.id}/resume`, 200, operator);
  await a.readPage();
  await a.readSite();
  console.log(
    "proof: suspension blocked private and website reads on one host only; resume restored both.",
  );
}

const { work, operatorToken, start, cleanup } = await proofRun();
try {
  const { url } = await start(await workerConfig(work));
  await prove(url, operatorToken);
} finally {
  await cleanup();
}
