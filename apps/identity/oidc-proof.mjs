// OIDC sign-in on the two real local Workers against a real IdP: Keycloak in a local
// container, with fictional users and a throwaway client. Nothing leaves this machine. Starts the
// container and the Workers itself and removes the container (and its volumes) at the end.
//   bun apps/identity/oidc-proof.mjs [host port] [keycloak port]
// Needs docker and the image quay.io/keycloak/keycloak:26.4 (pulled on first run).
import { proofHost } from "./proof-host.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = Number(process.argv[2] ?? 8795);
const keycloakPort = Number(process.argv[3] ?? 8180);
const image = "quay.io/keycloak/keycloak:26.4";
const identityDir = new URL(".", import.meta.url).pathname;
const hostDir = new URL("../host/", import.meta.url).pathname;
const identityConfig = (await import("./wrangler.jsonc")).default;
const work = await mkdtemp(join(tmpdir(), "bricole-oidc-proof-"));
const local = (scheme) => `${scheme}://127.0.0.1:${port}`;
// Plain http for most phases; one phase runs on Wrangler's local https, as a deployed host does,
// where Better Auth's cookies take the __Secure- prefix.
let origin = local("http");
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const tag = random().slice(0, 8);
// Throwaway local values: generated here, used only by these processes, removed with `work` and
// the container. None is printed.
const operatorToken = random();
const clientSecret = random();
const keycloakAdmin = random();
const realm = "bricole-proof";
const issuer = `http://127.0.0.1:${keycloakPort}/realms/${realm}`;
const container = `bricole-oidc-proof-${tag}`;

/**
 * Fictional people at the IdP. Grace, Hedy and Linus are in CREATORS, so a creator role shows the
 * host trusted their email: Grace starts unverified, Hedy signs in once with email_verified as the
 * string "true", and Linus once with no email in his ID token.
 */
const people = {
  ada: { email: `ada-${tag}@example.test`, password: random(), emailVerified: true },
  grace: { email: `grace-${tag}@example.test`, password: random(), emailVerified: false },
  hedy: { email: `hedy-${tag}@example.test`, password: random(), emailVerified: true },
  linus: { email: `linus-${tag}@example.test`, password: random(), emailVerified: true },
};
const creators = [people.grace, people.hedy, people.linus].map(({ email }) => email).join(",");
const otherClientSecret = random();

async function run(command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stderr.on("data", (chunk) => (out += chunk));
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(
    code,
    0,
    `${command} ${args.slice(0, 3).join(" ")} exited ${code}:\n${out.slice(-800)}`,
  );
  return out;
}

const docker = (args, env) =>
  run("docker", args, env ? { env: { ...process.env, ...env } } : undefined);

/** Keycloak in dev mode with the realm imported: one confidential client, two fictional users. */
async function startKeycloak() {
  const importDir = join(work, "import");
  await mkdir(importDir, { mode: 0o755 });
  const realmFile = join(importDir, "realm.json");
  await writeFile(
    realmFile,
    JSON.stringify({
      realm,
      enabled: true,
      sslRequired: "none",
      clients: [
        {
          clientId: "bricole-host",
          enabled: true,
          protocol: "openid-connect",
          publicClient: false,
          secret: clientSecret,
          redirectUris: ["http", "https"].map(
            (scheme) => `${local(scheme)}/auth/oidc/callback/oidc`,
          ),
          standardFlowEnabled: true,
          directAccessGrantsEnabled: false,
        },
        // Another client at the same IdP, with the same redirect URI: its codes are not ours.
        {
          clientId: "other-client",
          enabled: true,
          protocol: "openid-connect",
          publicClient: false,
          secret: otherClientSecret,
          redirectUris: ["http", "https"].map(
            (scheme) => `${local(scheme)}/auth/oidc/callback/oidc`,
          ),
          standardFlowEnabled: true,
          directAccessGrantsEnabled: false,
        },
      ],
      users: Object.entries(people).map(([name, person]) => ({
        username: name,
        enabled: true,
        email: person.email,
        emailVerified: person.emailVerified,
        firstName: name,
        lastName: "Fictional",
        credentials: [{ type: "password", value: person.password, temporary: false }],
      })),
    }),
  );
  await docker(
    [
      "create",
      "--name",
      container,
      "-p",
      `127.0.0.1:${keycloakPort}:8080`,
      "-e",
      "KC_BOOTSTRAP_ADMIN_USERNAME=admin",
      // The value comes from this process's environment, so it is not on the command line.
      "-e",
      "KC_BOOTSTRAP_ADMIN_PASSWORD",
      image,
      "start-dev",
      "--import-realm",
    ],
    { KC_BOOTSTRAP_ADMIN_PASSWORD: keycloakAdmin },
  );
  // The image has no import folder yet, so the folder is copied in whole.
  await docker(["cp", importDir, `${container}:/opt/keycloak/data/`]);
  await docker(["start", container]);
  for (let waited = 0; ; waited += 1000) {
    const answer = await fetch(`${issuer}/.well-known/openid-configuration`).catch(() => undefined);
    if (answer?.ok) {
      assert.equal((await answer.json()).issuer, issuer);
      return;
    }
    assert.ok(waited < 180_000, "Keycloak did not start within three minutes.");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** Keycloak's admin API, as its bootstrap admin. */
async function keycloakApi(path, init = {}) {
  const token = await fetch(
    `http://127.0.0.1:${keycloakPort}/realms/master/protocol/openid-connect/token`,
    {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "password",
        client_id: "admin-cli",
        username: "admin",
        password: keycloakAdmin,
      }),
    },
  ).then((response) => response.json());
  const response = await fetch(`http://127.0.0.1:${keycloakPort}/admin/realms/${realm}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  assert.ok(response.ok, `Keycloak ${path} answered ${response.status}`);
  return response.status === 204 ? undefined : response.json();
}

const keycloakUser = async (name) => (await keycloakApi(`/users?username=${name}&exact=true`))[0];
const setEmailVerified = async (name, emailVerified) => {
  const user = await keycloakUser(name);
  await keycloakApi(`/users/${user.id}`, {
    method: "PUT",
    body: JSON.stringify({ ...user, emailVerified }),
  });
};

/** Keycloak's realm settings, changed for one check and put back after it. */
async function withRealm(settings, check) {
  const before = await keycloakApi("");
  await keycloakApi("", { method: "PUT", body: JSON.stringify(settings) });
  try {
    return await check();
  } finally {
    const restore = Object.fromEntries(Object.keys(settings).map((key) => [key, before[key]]));
    await keycloakApi("", { method: "PUT", body: JSON.stringify(restore) });
  }
}

/** One mapper of Keycloak's built-in `email` client scope, its config changed for one check. */
async function withEmailMapper(name, change, check) {
  const scope = (await keycloakApi("/client-scopes")).find((each) => each.name === "email");
  const models = `/client-scopes/${scope.id}/protocol-mappers/models`;
  const mapper = (await keycloakApi(models)).find((each) => each.name === name);
  assert.ok(mapper, `Keycloak's email scope has no "${name}" mapper.`);
  const put = (config) =>
    keycloakApi(`${models}/${mapper.id}`, {
      method: "PUT",
      body: JSON.stringify({ ...mapper, config }),
    });
  await put({ ...mapper.config, ...change });
  try {
    return await check();
  } finally {
    await put(mapper.config);
  }
}

/** The identity Worker's generated config: OIDC on, with or without a local sender. */
async function identityWorker(withSender, { oidc = true } = {}) {
  const config = {
    ...identityConfig,
    main: join(identityDir, identityConfig.main),
    d1_databases: identityConfig.d1_databases.map((db) => ({
      ...db,
      database_name: identityConfig.name,
      database_id: "00000000-0000-4000-8000-000000000000",
      migrations_dir: join(identityDir, "migrations"),
    })),
    vars: {
      ...(withSender ? { EMAIL_FROM: "sign-in@example.test" } : {}),
      AUTH_SECRET: random(),
      HOST_ORIGIN: origin,
      OIDC_ISSUER: issuer,
      OIDC_CLIENT_ID: "bricole-host",
      // Without its secret, OIDC is not configured: the Worker needs all four values.
      ...(oidc ? { OIDC_CLIENT_SECRET: clientSecret } : {}),
    },
    ...(withSender ? { send_email: [{ name: "EMAIL" }] } : {}),
  };
  const path = join(
    work,
    `${withSender ? "with" : "without"}-sender${oidc ? "" : "-no-oidc"}.json`,
  );
  await writeFile(path, JSON.stringify(config));
  return path;
}

/** A `wrangler dev` session in its own process group; resolves once `ready` answers 200. */
async function serve(label, args, cwd, env, ready) {
  const log = join(work, `${label}.log`);
  const out = openSync(log, "w");
  const child = spawn(
    "bunx",
    ["wrangler", "dev", ...args, "--show-interactive-dev-session=false"],
    {
      cwd,
      detached: true,
      stdio: ["ignore", out, out],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    },
  );
  const stop = async () => {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      return;
    }
    await new Promise((resolve) => child.on("exit", resolve));
  };
  for (let waited = 0; ; waited += 250) {
    const answer = await fetch(ready, { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
    if (answer?.ok) break;
    if (waited > 90_000) {
      await stop();
      const tail = (await readFile(log, "utf8")).split("\n").slice(-15).join("\n");
      throw new Error(`${label} did not start:\n${tail}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { log, stop };
}

/** Both Workers under one `wrangler dev`, the host first; resolves once the host answers. */
async function start(
  label,
  provider,
  withSender,
  { stateOf = label, https = false, oidc = true } = {},
) {
  origin = local(https ? "https" : "http");
  const config = await identityWorker(withSender, { oidc });
  // A phase may reuse an earlier phase's local D1 and Durable Objects.
  const state = join(work, `${stateOf}-state`);
  await run(
    "bunx",
    ["wrangler", "d1", "migrations", "apply", "DB", "--local", "-c", config, "--persist-to", state],
    { cwd: identityDir },
  );
  const host = await serve(
    label,
    [
      "-c",
      await proofHost(hostDir, work, identityConfig.name),
      "-c",
      config,
      "--env-file",
      "/dev/null",
      "--port",
      String(port),
      "--persist-to",
      state,
      "--infer-origin-from-routes=false",
      ...(https ? ["--local-protocol=https"] : []),
    ],
    hostDir,
    {
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      OPERATOR_TOKEN: operatorToken,
      DEV_SIGNIN: "1",
      SIGN_IN_PROVIDER: provider,
      APPS_DOMAIN: `localhost:${port}`,
      HOST_DOMAIN: "",
      APPS_LABEL_SUFFIX: "",
      TOOL_PROBE: "off",
      ACCESS_TEAM_DOMAIN: "",
      ACCESS_AUD: "",
      ACCESS_EMAIL_VERIFIED: "",
      CREATORS: creators,
    },
    `${origin}/healthz`,
  );
  /** A read of the identity Worker's local D1, through Wrangler. */
  const sql = async (command) => {
    const out = await run(
      "bunx",
      [
        "wrangler",
        "d1",
        "execute",
        "DB",
        "--local",
        "-c",
        config,
        "--persist-to",
        state,
        "--json",
        "--command",
        command,
      ],
      { cwd: identityDir },
    );
    return JSON.parse(out.slice(out.indexOf("[")))[0].results;
  };
  return { ...host, sql };
}

const operator = async (path, method = "GET", body) => {
  const response = await fetch(origin + path, {
    method,
    headers: { Authorization: `Bearer ${operatorToken}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.ok(response.ok, `${method} ${path} answered ${response.status}`);
  return response.json();
};
const actorsLabelled = async (label) =>
  (await operator("/admin/actors")).actors.filter((actor) => actor.label === label);

/** Cookies as `name=value` pairs, the way a browser sends them back. */
class Jar {
  #cookies = new Map();
  // Each fictional browser comes from its own address, as Better Auth limits sign-in starts to
  // three per address in ten seconds; the host passes CF-Connecting-IP on to it.
  static #next = 1;
  address = `192.0.2.${Jar.#next++}`;
  take(response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, at);
      const cleared = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
      if (cleared || pair.slice(at + 1) === "") this.#cookies.delete(name);
      else this.#cookies.set(name, pair.slice(at + 1));
    }
    return response;
  }
  get(name) {
    return this.#cookies.get(name);
  }
  header() {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

const get = (url, jar, headers = {}) =>
  fetch(url, {
    redirect: "manual",
    headers: {
      Cookie: jar.header(),
      Accept: "text/html",
      "CF-Connecting-IP": jar.address,
      ...headers,
    },
  }).then((response) => jar.take(response));

/**
 * A browser's trip to the IdP and back to the host's door: the host's start, the IdP's login form
 * posted as `name`, and the IdP's redirect to the callback, not yet followed.
 */
async function toCallback(name, next = "/settings", alter = () => {}) {
  const browser = new Jar();
  const entry = await get(`${origin}/auth/sign-in?next=${encodeURIComponent(next)}`, browser);
  assert.equal(entry.status, 303);
  assert.equal(entry.headers.get("Location"), `/auth/oidc?next=${encodeURIComponent(next)}`);
  const started = await get(origin + entry.headers.get("Location"), browser);
  assert.equal(started.status, 302, `/auth/oidc answered ${started.status}`);
  const authorize = new URL(started.headers.get("Location"));
  assert.equal(authorize.origin + authorize.pathname, `${issuer}/protocol/openid-connect/auth`);
  assert.equal(authorize.searchParams.get("redirect_uri"), `${origin}/auth/oidc/callback/oidc`);
  assert.deepEqual(authorize.searchParams.get("scope").split(" ").toSorted(), ["email", "openid"]);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authorize.searchParams.get("nonce"), "The authorization request carries no nonce.");
  assert.equal(authorize.searchParams.get("response_mode"), "query");
  const flow = started.headers
    .getSetCookie()
    .find((line) => line.startsWith("__Host-bricole_oidc="));
  assert.match(flow, /HttpOnly/i);
  assert.match(flow, /Secure/i);
  assert.match(flow, /SameSite=Lax/i);
  assert.match(flow, /Max-Age=600/i);

  // A check may change the request the browser carries to the IdP, as a tampering page could.
  alter(authorize.searchParams);
  const idp = new Jar();
  const form = await get(authorize.href, idp);
  assert.equal(form.status, 200, `Keycloak's login page answered ${form.status}`);
  const action = (await form.text()).match(/id="kc-form-login"[^>]*action="([^"]+)"/)?.[1];
  assert.ok(action, "Keycloak served no login form.");
  const loggedIn = await fetch(action.replaceAll("&amp;", "&"), {
    method: "POST",
    redirect: "manual",
    headers: { Cookie: idp.header(), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: name, password: people[name].password }),
  });
  assert.equal(loggedIn.status, 302, `Keycloak's login answered ${loggedIn.status}`);
  const callback = new URL(loggedIn.headers.get("Location"));
  assert.equal(callback.origin + callback.pathname, `${origin}/auth/oidc/callback/oidc`);
  assert.equal(callback.searchParams.get("iss"), issuer);
  return { browser, callback };
}

const sessionCookie = (response) =>
  response.headers
    .getSetCookie()
    .find((line) => line.startsWith("__Host-bricole_session="))
    ?.split(";")[0];
const flowCleared = (response) =>
  response.headers
    .getSetCookie()
    .some((line) => line.startsWith("__Host-bricole_oidc=;") && /Max-Age=0/i.test(line));

/** A whole sign-in as `name`, returning the host's answer to the callback. */
async function signIn(name, next) {
  const { browser, callback } = await toCallback(name, next);
  return get(callback.href, browser);
}

/** Sign-in refused: a 400 with no session, and the flow cookie cleared. */
function assertRefused(response, why) {
  assert.equal(response.status, 400, `${why}: answered ${response.status}`);
  assert.equal(sessionCookie(response), undefined, `${why}: a session started`);
  assert.ok(flowCleared(response), `${why}: the flow cookie was kept`);
}

const results = [];
const record = (line) => {
  results.push(line);
  console.log(line);
};

try {
  // The host's built inputs: the facet wrapper it imports and the shell's assets folder.
  await run("bun", ["run", "build:wrapper"], { cwd: hostDir });
  await run("bun", ["run", "build"], { cwd: join(hostDir, "../../packages/shell") });
  await startKeycloak();
  record(`Keycloak (${image}) answered discovery for ${issuer}.`);
  const adaSub = (await keycloakUser("ada")).id;

  // OIDC beside email codes: the identity Worker has its sender and the OIDC client both.
  {
    const host = await start("oidc-with-sender", "oidc", true);
    try {
      assert.equal((await fetch(`${origin}/auth/email`, { redirect: "manual" })).status, 404);
      assert.equal((await fetch(`${origin}/auth/access`, { redirect: "manual" })).status, 404);

      // A first sign-in: the start call, the relayed state, the IdP's code, the host's session.
      const first = await signIn("ada");
      assert.equal(first.status, 303, `the callback answered ${first.status}`);
      assert.equal(first.headers.get("Location"), "/settings");
      assert.ok(flowCleared(first), "The flow cookie outlived its sign-in.");
      const session = sessionCookie(first);
      assert.ok(session, "No Bricole session started.");
      const settings = await fetch(`${origin}/settings`, { headers: { Cookie: session } });
      assert.equal(settings.status, 200);
      assert.ok((await settings.text()).includes(people.ada.email));
      const [ada, ...others] = await actorsLabelled(people.ada.email);
      assert.ok(ada && others.length === 0, "The first sign-in did not link exactly one actor.");
      record(
        "Start and relay: /auth/sign-in → /auth/oidc → Keycloak (PKCE S256, nonce, response_mode=query, scope openid email) → callback with iss → 303 /settings with a Bricole session; one actor labelled with the IdP email.",
      );

      // The library's session was ended, its account row holds the IdP's sub, and no IdP token.
      assert.deepEqual(await host.sql('SELECT count(*) AS n FROM "session"'), [{ n: 0 }]);
      const accounts = await host.sql(
        `SELECT accountId, accessToken, refreshToken, idToken, userId FROM account WHERE providerId = 'oidc'`,
      );
      assert.deepEqual(
        accounts.map(({ accountId, accessToken, refreshToken, idToken }) => ({
          accountId,
          accessToken,
          refreshToken,
          idToken,
        })),
        [{ accountId: adaSub, accessToken: null, refreshToken: null, idToken: null }],
      );
      assert.notEqual(accounts[0].userId, adaSub);
      record(
        `Session capture: Better Auth's session table holds 0 rows after the callback; its account row is the Keycloak sub with no provider token stored; Better Auth's user ID differs from that sub.`,
      );

      // A returning sign-in lands on the same actor, and returns to an OAuth consent request.
      const consent = `/oauth/authorize?${new URLSearchParams({
        response_type: "code",
        client_id: `https://client.example/${"c".repeat(200)}`,
        redirect_uri: "http://127.0.0.1:33418/callback",
        scope: "mcp",
        state: random(),
        code_challenge: random().slice(0, 43),
        code_challenge_method: "S256",
        resource: `${origin}/mcp`,
      })}`;
      const again = await signIn("ada", consent);
      assert.equal(again.status, 303);
      assert.equal(again.headers.get("Location"), consent);
      assert.deepEqual(
        (await actorsLabelled(people.ada.email)).map(({ id }) => id),
        [ada.id],
      );

      // The state cookie is what binds the callback to this browser.
      {
        const { callback } = await toCallback("ada");
        assertRefused(await get(callback.href, new Jar()), "a callback without the flow cookie");
      }
      {
        const { browser, callback } = await toCallback("ada");
        callback.searchParams.set("state", random());
        assertRefused(await get(callback.href, browser), "a callback with another state");
      }
      {
        const one = await toCallback("ada");
        const other = await toCallback("ada");
        assertRefused(
          await get(one.callback.href, other.browser),
          "a callback with another flow's cookie",
        );
      }
      {
        const { browser, callback } = await toCallback("ada");
        const kept = browser.header();
        assert.equal((await get(callback.href, browser)).status, 303);
        const replayed = await fetch(callback.href, {
          redirect: "manual",
          headers: { Cookie: kept, Accept: "text/html" },
        });
        assert.equal(replayed.status, 400, `a replayed callback answered ${replayed.status}`);
        assert.equal(sessionCookie(replayed), undefined);
      }
      {
        const { browser, callback } = await toCallback("ada");
        callback.searchParams.set("iss", "http://127.0.0.1:1/realms/elsewhere");
        assertRefused(await get(callback.href, browser), "a callback naming another issuer");
      }
      {
        const { browser, callback } = await toCallback("ada");
        callback.searchParams.set("code", random());
        assertRefused(await get(callback.href, browser), "a callback with a forged code");
      }
      {
        const { browser } = await toCallback("ada");
        assertRefused(
          await get(
            `${origin}/auth/oidc/callback/oidc?error=access_denied&state=${random()}`,
            browser,
          ),
          "the IdP's error",
        );
      }
      assert.equal(
        await host.sql('SELECT count(*) AS n FROM "session"').then((rows) => rows[0].n),
        0,
      );
      record(
        "State relay: refused with 400, no session and the flow cookie cleared, for a callback without the cookie, with another state, with another flow's cookie, naming another issuer, with a forged code, and for the IdP's error; a replayed callback is refused too. Better Auth's session table stayed empty.",
      );

      // What a real IdP can be made to get wrong, each on its own, with the code Better Auth
      // refused it with (from the host's log).
      const refusedWith = async (why, response, offset) => {
        assertRefused(response, why);
        for (let attempt = 0; attempt < 20; attempt++) {
          const lines = (await readFile(host.log)).subarray(offset).toString();
          const code = [...lines.matchAll(/OIDC sign-in refused: ([a-z0-9_]+)/g)].at(-1)?.[1];
          if (code) return `${why} (${code})`;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return `${why} (no code logged)`;
      };
      const tampered = async (why, alter) => {
        const { browser, callback } = await toCallback("ada", "/settings", alter);
        const offset = (await readFile(host.log)).length;
        return refusedWith(why, await get(callback.href, browser), offset);
      };
      const violations = [
        await tampered("a code Keycloak issued to another client", (query) =>
          query.set("client_id", "other-client"),
        ),
        await tampered("a PKCE challenge that is not this flow's verifier's", (query) =>
          query.set("code_challenge", random().slice(0, 43)),
        ),
        await tampered("an ID token carrying another nonce", (query) =>
          query.set("nonce", random()),
        ),
        await tampered("a token response with no ID token (scope without openid)", (query) =>
          query.set("scope", "email"),
        ),
        await withRealm({ accessCodeLifespan: 1 }, async () => {
          const { browser, callback } = await toCallback("ada");
          await new Promise((resolve) => setTimeout(resolve, 3000));
          const offset = (await readFile(host.log)).length;
          return refusedWith(
            "a code exchanged after Keycloak's one-second code lifespan",
            await get(callback.href, browser),
            offset,
          );
        }),
      ];
      record(
        `Real-IdP violations, each refused with 400 and no session: ${violations.join("; ")}.`,
      );

      // Better Auth's own limit on starts holds through the relay.
      {
        const one = new Jar();
        const starts = [];
        for (let n = 0; n < 4; n++) starts.push((await get(`${origin}/auth/oidc`, one)).status);
        assert.deepEqual(starts, [302, 302, 302, 503]);
        record("Rate limit: four starts from one address in a row answered 302, 302, 302, 503.");
      }

      // Email verified comes from this sign-in's token, not Better Auth's stored flag. Grace's
      // address is in CREATORS: unverified at the IdP, she signs in as a member; verified, as a
      // creator.
      const unverified = await signIn("grace");
      assert.equal(unverified.status, 303);
      const [graceBefore] = await actorsLabelled(people.grace.email);
      assert.equal(graceBefore.canCreate, false, "An unverified email matched CREATORS.");
      await setEmailVerified("grace", true);
      const verified = await signIn("grace");
      assert.equal(verified.status, 303);
      const [graceAfter, ...graceOthers] = await actorsLabelled(people.grace.email);
      assert.equal(graceOthers.length, 0);
      assert.equal(graceAfter.id, graceBefore.id);
      assert.equal(graceAfter.canCreate, true, "The verified email did not match CREATORS.");
      record(
        "Email verified, rising: Grace (in CREATORS) signed in unverified as a member, then verified at Keycloak and signed in again as creator on the same actor.",
      );

      // Falling: Ada was verified when Better Auth first stored her. Unverified at the IdP now,
      // her session carries no email, so an invitation to her address is not hers to open.
      const owner = await operator("/admin/actors", "POST", {
        label: `Fictional owner ${tag}`,
        canCreate: true,
      });
      const { token } = await operator(`/admin/actors/${owner.actor.id}/tokens`, "POST", {});
      const created = await fetch(`${origin}/api/artifacts`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Fictional OIDC invitation check" }),
      });
      assert.equal(created.status, 201);
      const artifact = (await created.json()).id;
      const ownerSession = sessionCookie(
        await fetch(`${origin}/auth/dev?actor=${owner.actor.id}&next=%2F`, { redirect: "manual" }),
      );
      const page = (path, cookie, init = {}) =>
        fetch(origin + path, {
          redirect: "manual",
          ...init,
          headers: { Cookie: cookie, Accept: "text/html", ...init.headers },
        });
      const manage = await page(`/a/${artifact}/invitations`, ownerSession);
      assert.equal(manage.status, 200);
      const sent = await page(`/a/${artifact}/invitations`, ownerSession, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          csrf: (await manage.text()).match(/name="csrf" value="([^"]+)"/)?.[1],
          email: people.ada.email,
          role: "viewer",
          action: "send",
        }),
      });
      assert.equal(sent.status, 303);
      assert.match(sent.headers.get("Location"), /status=sent$/);
      const invitation = `/a/${artifact}/invitation`;
      await setEmailVerified("ada", false);
      const adaUnverified = sessionCookie(await signIn("ada"));
      assert.equal((await page(invitation, adaUnverified)).status, 404);
      const [stored] = await host.sql(
        `SELECT u.emailVerified FROM "user" u JOIN account a ON a.userId = u.id WHERE a.accountId = '${adaSub}'`,
      );
      assert.equal(stored.emailVerified, 1, "Better Auth's stored flag changed.");
      await setEmailVerified("ada", true);
      const adaVerified = sessionCookie(await signIn("ada"));
      assert.equal((await page(invitation, adaVerified)).status, 200);
      record(
        "Email verified, falling: with Ada unverified at Keycloak, her session could not open an invitation to her address (404) while Better Auth's stored user.emailVerified still read 1; verified again, the same page answered 200.",
      );

      // Only the boolean true verifies. Hedy (in CREATORS, verified at Keycloak) signs in while
      // Keycloak writes email_verified as the string "true": a member. With the boolean: creator.
      await withEmailMapper("email verified", { "jsonType.label": "String" }, async () => {
        assert.equal((await signIn("hedy")).status, 303);
      });
      const [hedyString] = await actorsLabelled(people.hedy.email);
      assert.equal(hedyString.canCreate, false, 'email_verified "true" matched CREATORS.');
      assert.equal((await signIn("hedy")).status, 303);
      const [hedyBoolean] = await actorsLabelled(people.hedy.email);
      assert.equal(hedyBoolean.id, hedyString.id);
      assert.equal(hedyBoolean.canCreate, true);
      record(
        'Email verified, strictly: with Keycloak writing email_verified as the string "true", Hedy (verified, in CREATORS) signed in as a member; with the boolean, as creator on the same actor.',
      );

      // An ID token without an email signs in with no email at all, even though userinfo has
      // one: Linus (verified, in CREATORS) gets an actor labelled with his subject, as a member.
      const linusSub = (await keycloakUser("linus")).id;
      await withEmailMapper("email", { "id.token.claim": "false" }, async () => {
        assert.equal((await signIn("linus")).status, 303);
      });
      const [linus, ...linusOthers] = await actorsLabelled(linusSub);
      assert.ok(linus && linusOthers.length === 0, "Linus's actor is not labelled with his sub.");
      assert.equal(linus.canCreate, false, "An email only userinfo gave matched CREATORS.");
      assert.deepEqual(await actorsLabelled(people.linus.email), []);
      record(
        "No email in the ID token: with Keycloak's email mapper kept out of the ID token (userinfo still has it), Linus (verified, in CREATORS) signed in with no email, as a member whose label is his Keycloak sub.",
      );

      // A disabled actor proves who they are at the IdP and still gets no session.
      await operator(`/admin/actors/${ada.id}/disable`, "POST");
      const { browser, callback } = await toCallback("ada");
      const refused = await get(callback.href, browser);
      assert.equal(refused.status, 403);
      assert.equal(sessionCookie(refused), undefined);
      await operator(`/admin/actors/${ada.id}/enable`, "POST");
      record("A disabled actor completed the IdP login and got 403 with no session.");

      // After every success and every refusal above, nothing of the library's or the IdP's is kept.
      assert.deepEqual(await host.sql('SELECT count(*) AS n FROM "session"'), [{ n: 0 }]);
      assert.deepEqual(
        await host.sql(
          "SELECT count(*) AS n FROM account WHERE accessToken IS NOT NULL OR refreshToken IS NOT NULL OR idToken IS NOT NULL OR accessTokenExpiresAt IS NOT NULL",
        ),
        [{ n: 0 }],
      );
      const kept = await host.sql("SELECT count(*) AS n FROM account WHERE providerId = 'oidc'");
      record(
        `Non-retention: after ${results.length} checks, the refused completions among them, Better Auth's session table held 0 rows and none of its ${kept[0].n} OIDC account rows held a provider token or expiry.`,
      );
    } finally {
      await host.stop();
    }
  }

  // The same identity Worker, on an email host: the code calls run beside the OIDC configuration.
  {
    const host = await start("email-with-oidc", "email", true, { stateOf: "oidc-with-sender" });
    try {
      assert.equal((await fetch(`${origin}/auth/oidc`, { redirect: "manual" })).status, 404);
      const email = `proof-${tag}@example.test`;
      const post = (path, body) =>
        fetch(origin + path, {
          method: "POST",
          redirect: "manual",
          body: new URLSearchParams(body),
          headers: { Origin: origin },
        });
      const offset = (await readFile(host.log)).length;
      assert.equal((await post("/auth/email?next=%2Fsettings", { email })).status, 303);
      let otp;
      for (let attempt = 0; attempt < 50 && !otp; attempt++) {
        const output = (await readFile(host.log)).subarray(offset).toString();
        const file = output.match(/Text:\s*(\/[^\n\r]*?\/email-text\/[^\s]+?\.txt)/)?.[1];
        if (file) otp = (await readFile(file, "utf8")).match(/\b\d{6}\b/)?.[0];
        if (!otp) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(otp, "Wrangler recorded no local email.");
      const confirmed = await post("/auth/email/confirm?next=%2Fsettings", { email, otp });
      assert.equal(confirmed.status, 303);
      assert.ok(sessionCookie(confirmed));
      record(
        "Email beside OIDC: the same identity Worker configuration and the same D1, now behind an email host, sent and confirmed a code; /auth/oidc answered 404.",
      );
    } finally {
      await host.stop();
    }
  }

  // On https, as deployed: Better Auth's state cookie is __Secure-better-auth.state.
  {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"; // Wrangler's self-signed local certificate
    const host = await start("oidc-https", "oidc", true, { https: true });
    try {
      const done = await signIn("ada");
      assert.equal(done.status, 303);
      assert.ok(sessionCookie(done));
      const { browser, callback } = await toCallback("ada");
      const flow = decodeURIComponent(browser.get("__Host-bricole_oidc"));
      assert.match(new URLSearchParams(flow).get("state"), /^__Secure-better-auth\.state=/);
      callback.searchParams.set("state", random());
      assertRefused(await get(callback.href, browser), "a callback with another state, on https");
      record(
        "On https: the relayed state cookie was __Secure-better-auth.state; a sign-in completed and a callback with another state was refused.",
      );
    } finally {
      await host.stop();
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    }
  }

  // An oidc host whose identity Worker lacks part of the OIDC configuration offers no sign-in.
  {
    const host = await start("oidc-unconfigured", "oidc", false, { oidc: false });
    try {
      const entry = await get(`${origin}/auth/oidc`, new Jar());
      assert.equal(entry.status, 503);
      assert.equal(entry.headers.getSetCookie().length, 0);
      const flow = new URLSearchParams({ next: "/", state: "better-auth.state=x.y" });
      const finish = await fetch(`${origin}/auth/oidc/callback/oidc?code=c&state=s`, {
        redirect: "manual",
        headers: { Cookie: `__Host-bricole_oidc=${encodeURIComponent(flow.toString())}` },
      });
      assert.equal(finish.status, 503);
      assert.equal(sessionCookie(finish), undefined);
      record(
        "Missing configuration: with OIDC_CLIENT_SECRET unset on the real identity Worker, /auth/oidc and its callback answered 503 with no session.",
      );
    } finally {
      await host.stop();
    }
  }

  // An OIDC host with no sender signs people in; invitations stay off.
  {
    const host = await start("oidc-without-sender", "oidc", false);
    try {
      const done = await signIn("ada");
      assert.equal(done.status, 303);
      assert.ok(sessionCookie(done));
      record("Start-up split: with no EMAIL_FROM and no EMAIL binding, an OIDC sign-in completed.");
      await docker(["stop", container]);
      const down = await get(`${origin}/auth/oidc`, new Jar());
      assert.equal(down.status, 503);
      assert.equal(down.headers.getSetCookie().length, 0);
      record("IdP down: with Keycloak stopped, /auth/oidc answered 503 and set no cookie.");
    } finally {
      await host.stop();
    }
  }
  console.log(`Passed ${results.length} OIDC checks.`);
} finally {
  await docker(["rm", "-f", "-v", container]).catch((error) => console.error(error.message));
  await rm(work, { recursive: true, force: true });
}
