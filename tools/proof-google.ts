// Run both Workers locally. Only their outbound Google and DNS requests are replaced.
// The test never follows a Location header to a live server.
import { join } from "node:path";
import { strict as assert } from "node:assert";
import { readJsonc } from "../packages/operator/src/check";
import { parseConfig } from "../packages/operator/src/config";
import { generateHost, generateIdentity, relocate } from "../packages/operator/src/generate";
import { connectMcp, local, onePage, proofActor, proofRun, record, rpcAnswer } from "./proof";

const root = join(import.meta.dir, "..");
const domain = "hosts.example";
const auth = "auth." + domain;
const control = "control." + domain;
const callback = "/auth/oidc/callback/oidc";
const issuer = "https://accounts.google.com";
const clientId = "fictional.apps.googleusercontent.com";
const company = "orchard.example";
const admin = "fictional-owner";
const staff = "fictional-employee";
const { work, operatorToken, start, cleanup } = await proofRun();
const codes = new Map<string, Record<string, unknown>>();
let txt = "";
const keys = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const jwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

const fixture = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    switch (url.pathname) {
      case "/dns-query": {
        const name = "_bricole." + company;
        assert.equal(url.searchParams.get("name"), name);
        return Response.json({
          Status: 0,
          TC: false,
          Question: [{ name, type: 16 }],
          Answer: [{ name, type: 16, data: JSON.stringify(txt) }],
        });
      }
      case "/.well-known/openid-configuration":
        return Response.json({
          issuer,
          authorization_endpoint: issuer + "/o/oauth2/v2/auth",
          token_endpoint: issuer + "/token",
          jwks_uri: issuer + "/keys",
          id_token_signing_alg_values_supported: ["RS256"],
        });
      case "/keys":
        return Response.json({ keys: [{ ...jwk, kid: "test", alg: "RS256", use: "sig" }] });
      case "/token": {
        const body = new URLSearchParams(await request.text());
        const code = body.get("code") ?? "";
        const claims = codes.get(code);
        if (!claims) return Response.json({ error: "invalid_grant" }, { status: 400 });
        codes.delete(code);
        const now = Math.floor(Date.now() / 1000);
        const unsigned =
          encode({ alg: "RS256", kid: "test", typ: "JWT" }) +
          "." +
          encode({ iss: issuer, aud: clientId, iat: now, exp: now + 120, ...claims });
        const signature = await crypto.subtle.sign(
          "RSASSA-PKCS1-v1_5",
          keys.privateKey,
          new TextEncoder().encode(unsigned),
        );
        return Response.json({
          access_token: crypto.randomUUID(),
          token_type: "Bearer",
          expires_in: 120,
          id_token: unsigned + "." + Buffer.from(signature).toString("base64url"),
        });
      }
      default:
        return new Response(null, { status: 404 });
    }
  },
});

async function proofConfig() {
  const example = await readJsonc(join(root, "packages/operator/bricole.access.example.jsonc"));
  const config = parseConfig(
    JSON.stringify({
      ...example,
      domains: { host: control, apps: "apps.example" },
      tenancy: {
        domain,
        google: {
          service: {
            worker: "test-google",
            database: "00000000-0000-4000-8000-000000000000",
            secret: { secret: "AUTH_SECRET" },
          },
          clientId,
          clientSecret: { secret: "OIDC_CLIENT_SECRET" },
        },
      },
    }),
  );
  const access = config.identity.access;
  assert.ok(access);
  const hostDir = join(root, "apps/host");
  const identityDir = join(root, "apps/identity");
  const host = generateHost(await readJsonc(join(hostDir, "wrangler.jsonc")), config);
  const identity = generateIdentity(await readJsonc(join(identityDir, "wrangler.jsonc")), config);
  assert.ok(identity);
  const env = {
    HOME: work,
    XDG_CONFIG_HOME: work,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_PATH: join(work, "logs"),
    ACCESS_TEAM_DOMAIN: access.teamDomain,
    ACCESS_AUD: access.audience,
  };
  // The wrappers exist only under the proof's temporary folder. No test binding, URL or
  // issuer override is compiled into either production entrypoint.
  for (const [name, worker, dir] of [
    ["host", host, hostDir],
    ["identity", identity, identityDir],
  ] as const) {
    delete worker["account_id"];
    delete worker["routes"];
    delete worker["secrets"];
    const entry = join(dir, String(worker["main"]));
    const path = join(work, name + ".mjs");
    await Bun.write(
      path,
      `
      const realFetch=globalThis.fetch.bind(globalThis);
      globalThis.fetch=(input,init)=>{
        const req=new Request(input,init);
        const url=new URL(req.url);
        if(!["https://accounts.google.com","https://cloudflare-dns.com"].includes(url.origin)) throw new Error("Unexpected external request");
        return realFetch(new Request("http://127.0.0.1:${fixture.port}"+url.pathname+url.search,req));
      };
      export {default} from ${JSON.stringify(entry)};
      export * from ${JSON.stringify(entry)};
    `,
    );
    const relocated = relocate(worker, dir, work);
    relocated["main"] = path;
    await Bun.write(join(work, name + ".json"), JSON.stringify(relocated));
  }
  const identityPath = join(work, "identity.json");
  const migrate = Bun.spawn(
    [
      join(identityDir, "node_modules/.bin/wrangler"),
      "d1",
      "migrations",
      "apply",
      "DB",
      "--local",
      "-c",
      identityPath,
      "--persist-to",
      join(work, "state"),
    ],
    {
      cwd: identityDir,
      env: { ...env, PATH: process.env["PATH"] },
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  assert.equal(await migrate.exited, 0, "Local identity migration failed");
  return {
    path: join(work, "host.json"),
    identityPath,
    hostname: control,
    env: { ...env, AUTH_SECRET: crypto.randomUUID(), OIDC_CLIENT_SECRET: crypto.randomUUID() },
  };
}

function cookie(res: Response, name: string) {
  const line = res.headers.getSetCookie().find((v) => v.startsWith("__Host-bricole_" + name + "="));
  assert.ok(
    line && /; Secure/i.test(line) && /; HttpOnly/i.test(line) && !/; Domain=/i.test(line),
    "Missing host-only " + name + " cookie",
  );
  return line.split(";")[0]!;
}

const expired = (response: Response, name: string) =>
  assert.ok(
    response.headers
      .getSetCookie()
      .some(
        (line) =>
          line.startsWith("__Host-bricole_" + name + "=;") &&
          line.includes("Max-Age=0") &&
          line.includes("Path=/") &&
          line.includes("Secure") &&
          line.includes("HttpOnly") &&
          !line.includes("Domain="),
      ),
    "Missing cookie expiry: " + name,
  );

try {
  const { url } = await start(await proofConfig());
  const send = async (host: string, path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("Host", host);
    headers.set("Accept", "text/html");
    return local(url + path, {
      ...init,
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
  };
  const post = async (path: string, body: unknown, status = 200) => {
    const response = await send(control, "/operator/" + path, {
      method: "POST",
      headers: { Authorization: "Bearer " + operatorToken, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status, "operator " + path + " answered " + response.status);
    return response.json();
  };
  const claim = { externalId: "company", domain: company };
  const challenge = await post("domains/challenge", claim);
  await post("domains/verify", claim, 409);
  assert.ok(
    challenge &&
      typeof challenge === "object" &&
      "value" in challenge &&
      typeof challenge.value === "string",
  );
  txt = challenge.value;
  await post("domains/verify", claim);
  const team = "team." + domain;
  const personal = "solo." + domain;
  const reservation = await post(
    "hosts",
    { externalId: "company", slug: "team", ownerSubject: admin, google: { domain: company } },
    201,
  );
  await post(
    "hosts",
    { externalId: "personal", slug: "solo", ownerSubject: staff, google: {} },
    201,
  );
  console.log("proof: verified exact TXT, then provisioned a company and personal workspace.");
  const signIn = async (
    subject: string,
    tenant?: string,
    hostedDomain = company,
    identity?: string,
  ) => {
    let startResponse;
    let browser = "";
    if (tenant) {
      const form = await send(tenant, "/auth/oidc?next=%2Fsettings");
      assert.equal(form.status, 200, "tenant start");
      browser = cookie(form, "tenant");
      const flow = /name="flow" value="([^"]+)"/.exec(await form.text())?.[1];
      assert.ok(flow, "Missing form handoff");
      startResponse = await send(auth, "/auth/oidc", {
        method: "POST",
        body: new URLSearchParams({ flow }),
        headers: { Origin: "https://" + tenant, ...(identity && { Cookie: identity }) },
      });
    } else startResponse = await send(auth, "/auth/oidc");
    assert.equal(startResponse.status, 303, "Google start answered " + startResponse.status);
    const response = identity
      ? startResponse
      : await exchangeGoogle(startResponse, subject, hostedDomain);
    if (!tenant || response.status === 403) return response;
    assert.equal(response.status, 303, "broker finish answered " + response.status);
    assert.equal(response.headers.get("location"), "https://" + tenant + callback);
    const complete = () => send(tenant, callback, { headers: { Cookie: browser } });
    const result = await complete();
    if (result.status === 403) return result;
    assert.equal(result.status, 303, "tenant finish answered " + result.status);
    assert.equal(result.headers.get("location"), "/settings");
    const replay = await complete();
    assert.ok(
      replay.status >= 400 &&
        !replay.headers.get("set-cookie")?.includes("__Host-bricole_session="),
      "handoff replayed",
    );
    return result;
  };
  const exchangeGoogle = async (startResponse: Response, subject: string, hostedDomain: string) => {
    const destination = new URL(startResponse.headers.get("location")!);
    assert.equal(destination.origin, issuer);
    const params = destination.searchParams;
    assert.equal(params.get("redirect_uri"), "https://" + auth + callback);
    assert.equal(params.get("code_challenge_method"), "S256");
    const code = crypto.randomUUID();
    codes.set(code, {
      nonce: params.get("nonce"),
      email: subject + "@" + company,
      email_verified: true,
      sub: subject,
      ...(hostedDomain ? { hd: hostedDomain } : {}),
    });
    return send(auth, callback + "?" + new URLSearchParams({ code, state: params.get("state")! }), {
      headers: { Cookie: cookie(startResponse, "google") },
    });
  };
  const readSettings = async (host: string, session: string) =>
    send(host, "/settings", { headers: { Cookie: session } });
  const employee = cookie(await signIn(staff, team), "session");
  const settings = await readSettings(team, employee);
  assert.equal(settings.status, 200);
  const html = await settings.text();
  assert.ok(
    html.includes("Switch workspace") && !html.includes('href="/usage"'),
    "Employee received admin",
  );
  assert.notEqual((await readSettings(personal, employee)).status, 200);
  const owner = cookie(await signIn(admin, team), "session");
  assert.ok(
    (await (await readSettings(team, owner)).text()).includes('href="/usage"'),
    "Reserved owner not admin",
  );
  const readUsage = (host: string, session: string, path = "/usage") =>
    send(host, path, { headers: { Cookie: session } });
  assert.equal((await readUsage(team, employee)).status, 404);
  assert.equal((await readUsage(personal, owner)).status, 303);
  const workspaceAdmin = await proofActor({ url, hostname: team }, operatorToken, {
    label: "Usage proof admin",
    hostRole: "admin",
  });
  const bearer = { Authorization: "Bearer " + workspaceAdmin.token };
  const analytics = await send(team, "/api/host/usage", { headers: bearer });
  assert.equal(analytics.status, 403);
  const call = await connectMcp(url + "/mcp", workspaceAdmin.token, team);
  const deniedAnalytics = await call({
    id: 2,
    method: "tools/call",
    params: { name: "read_cloudflare_usage", arguments: {} },
  });
  const result = record((await rpcAnswer(deniedAnalytics, 2, 15000))?.["result"]);
  assert.equal(result?.["isError"], true);
  assert.equal(record(result?.["structuredContent"])?.["error"], "forbidden");
  assert.equal((await send(team, "/usage", { headers: { ...bearer, Cookie: owner } })).status, 403);
  const created = await send(team, "/api/artifacts", {
    method: "POST",
    headers: { ...bearer, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Fictional usage proof", ...onePage("Usage proof") }),
  });
  assert.equal(created.status, 201);
  const artifact = record(await created.json())?.["id"];
  assert.ok(typeof artifact === "string");
  assert.equal((await readUsage(team, owner, "/usage/artifacts/" + artifact)).status, 404);
  const teamId = record(reservation)?.["id"];
  assert.ok(typeof teamId === "string");
  const limit = await send(control, "/operator/hosts/" + teamId + "/quota", {
    method: "PUT",
    headers: { Authorization: "Bearer " + operatorToken, "Content-Type": "application/json" },
    body: JSON.stringify({ creates: 7, publishes: 0, uploadBytes: null, appRuns: 12 }),
  });
  assert.equal(limit.status, 200);
  const usage = await readUsage(team, owner, "/usage?workspace=solo");
  assert.equal(usage.status, 200);
  assert.equal(usage.headers.get("Cache-Control"), "private, no-store");
  const usageHtml = await usage.text();
  assert.ok(usageHtml.includes('<th scope="row">Creates</th><td>1</td><td>7</td>'));
  assert.ok(usageHtml.includes("Publishes</th><td>0</td><td>0</td>"));
  assert.ok(usageHtml.includes("App runs</th><td>0</td><td>12</td>"));
  assert.ok(usageHtml.includes("at 00:00 UTC"));
  assert.doesNotMatch(usageHtml, /Connect Cloudflare|Estimated cost|Fictional usage proof/);
  const wrong = await signIn(staff, team, "");
  assert.equal(wrong.status, 403, "Email without hd admitted");
  console.log(
    "proof: employee before owner, isolated session, admin bootstrap, single-use handoff and missing hd.",
  );
  await Bun.sleep(10500);
  const group = "group." + domain;
  await post(
    "hosts",
    { externalId: "group", slug: "group", ownerSubject: admin, google: { emailDomain: company } },
    201,
  );
  const account = await signIn(staff);
  assert.equal(account.status, 303);
  const identity = cookie(account, "identity");
  const picker = await send(auth, account.headers.get("location")!, {
    headers: { Cookie: identity },
  });
  assert.equal(picker.status, 200);
  const contents = await picker.text();
  for (const host of [team, personal, group])
    assert.ok(contents.includes("https://" + host + "/auth/oidc"), "Missing workspace");
  const groupSession = cookie(await signIn(staff, group, ""), "session");
  assert.equal((await readSettings(group, groupSession)).status, 200);
  console.log(
    "proof: one identity discovered three workspaces. Email admission worked without hd or a DNS claim.",
  );

  // People and the operator use the same disable operation on an immutable actor ID.
  const solo = cookie(await signIn(staff, personal, company, identity), "session");
  const soloUsage = await readUsage(personal, solo);
  assert.equal(soloUsage.status, 200);
  assert.ok(
    (await soloUsage.text()).includes('<th scope="row">Creates</th><td>0</td><td>Uncapped</td>'),
  );
  console.log(
    "proof: workspace usage showed one create for the team and zero for solo, with admin-only reads and Cloudflare analytics denied.",
  );
  const switched = cookie(await signIn(staff, group, company, identity), "session");
  assert.equal((await readSettings(group, switched)).status, 200);
  assert.notEqual((await readSettings(personal, switched)).status, 200);
  console.log("proof: one Google exchange opened two isolated workspaces through the chooser.");
  const actors = (path = "", method = "GET") =>
    send(team, "/admin/actors" + path, {
      method,
      headers: { Authorization: "Bearer " + operatorToken },
    });
  const roster = await actors();
  assert.equal(roster.status, 200);
  const people = record(await roster.json())?.["actors"];
  assert.ok(Array.isArray(people));
  const member = people.map(record).find((person) => person?.["label"] === staff + "@" + company);
  const id = member?.["id"];
  assert.ok(typeof id === "string");
  const issued = await actors("/" + id + "/tokens", "POST");
  assert.equal(issued.status, 201);
  const token = record(await issued.json())?.["token"];
  assert.ok(typeof token === "string");
  const list = () =>
    send(team, "/api/artifacts?relation=owned", { headers: { Authorization: "Bearer " + token } });
  assert.equal((await list()).status, 200);
  assert.equal((await actors("/" + id + "/disable", "POST")).status, 200);
  assert.equal((await list()).status, 401);
  const ended = await readSettings(team, employee);
  assert.equal(ended.status, 303);
  assert.equal(ended.headers.get("location"), "/auth/sign-in?next=%2Fsettings");
  const denied = await signIn(staff, team, company, identity);
  assert.equal(denied.status, 403);
  assert.ok(
    !denied.headers.getSetCookie().some((line) => line.startsWith("__Host-bricole_session=")),
  );
  assert.equal((await readSettings(team, owner)).status, 200);
  assert.equal((await readSettings(personal, solo)).status, 200);
  console.log(
    "proof: disable ended the company session and token and refused a new login, leaving the owner and personal sessions intact.",
  );
  const signOut = "/auth/sign-out";
  const landing = "/auth/signed-out";
  const Origin = "https://" + group;
  const submit = (host: string, Cookie: string, origin = Origin) =>
    send(host, signOut, { method: "POST", headers: { Cookie, Origin: origin } });
  for (const [host, Cookie] of [
    [group, switched],
    [auth, identity],
  ] as const) {
    assert.equal((await send(host, signOut, { headers: { Cookie } })).status, 404);
    for (const origin of [
      "null",
      "https://unknown." + domain,
      Origin + ".invalid",
      "https://" + control,
    ]) {
      const refused = await submit(host, Cookie, origin);
      assert.equal(refused.status, 403);
      assert.ok(!refused.headers.has("set-cookie"));
    }
  }
  assert.equal((await submit(group, switched, "https://" + personal)).status, 403);
  const current = await send(group, landing, { headers: { Cookie: switched } });
  assert.ok((await current.text()).includes("You’re signed in"));
  assert.equal((await readSettings(group, switched)).status, 200);
  assert.equal((await send(auth, "/workspaces", { headers: { Cookie: identity } })).status, 200);

  const handoff = await submit(group, switched);
  assert.equal(handoff.status, 200);
  expired(handoff, "session");
  assert.equal(handoff.headers.get("Referrer-Policy"), "strict-origin");
  const markup = await handoff.text();
  const nonce = /<script nonce="([^"]+)">/.exec(markup)?.[1];
  assert.ok(
    nonce &&
      handoff.headers.get("Content-Security-Policy")?.includes("script-src 'nonce-" + nonce + "'"),
  );
  assert.ok(markup.includes('method="post" action="https://' + auth + signOut + '"'));
  assert.ok(markup.includes("Finish signing out") && markup.includes(".submit()"));
  assert.equal((await readSettings(group, switched)).status, 303);
  assert.equal((await submit(group, switched)).status, 200);
  const finished = await submit(auth, identity);
  expired(finished, "identity");
  assert.equal(finished.status, 303);
  assert.equal(finished.headers.get("location"), Origin + landing);
  assert.equal((await submit(auth, "")).headers.get("location"), Origin + landing);
  const page = await send(group, landing);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("Cache-Control"), "private, no-store");
  const signedOut = await page.text();
  assert.ok(
    signedOut.includes("You’re signed out") && signedOut.includes('href="/auth/sign-in?next=%2F"'),
  );
  assert.ok(!signedOut.includes("<script") && !page.headers.has("location"));
  assert.equal((await readSettings(group, groupSession)).status, 200);
  assert.equal((await readSettings(personal, solo)).status, 200);
  // Reusing the old cookie now needs a fresh Google exchange. Never follow this redirect.
  const fresh = await send(auth, "/workspaces", { headers: { Cookie: identity } });
  assert.equal(fresh.status, 303);
  assert.ok(fresh.headers.get("location")?.startsWith(issuer + "/"));
  console.log(
    "proof: sign-out revoked one workspace session and the remembered identity, leaving other sessions intact.",
  );
} finally {
  fixture.stop(true);
  await cleanup();
}
