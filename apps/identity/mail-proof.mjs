// The mail capability on the two real local Workers: the host offers invitations
// only when its identity Worker has a sender. Starts the host and the identity Worker twice, with
// and without a sender, on fresh local state, using fictional actors and addresses only.
//   bun apps/identity/mail-proof.mjs [port]
import { proofHost } from "./proof-host.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = Number(process.argv[2] ?? 8793);
const identityDir = new URL(".", import.meta.url).pathname;
const hostDir = new URL("../host/", import.meta.url).pathname;
const identityConfig = (await import("./wrangler.jsonc")).default;
const work = await mkdtemp(join(tmpdir(), "bricole-mail-proof-"));
const origin = `http://127.0.0.1:${port}`;
const random = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
// Throwaway local values: generated here, used only by these Workers, removed with `work`.
const operatorToken = random();

/**
 * The checked-in identity Worker, with a sender or without one (no EMAIL_FROM and no EMAIL
 * binding, as on a host that never configured mail).
 */
async function identityWorker(withSender) {
  const config = {
    ...identityConfig,
    main: join(identityDir, identityConfig.main),
    d1_databases: identityConfig.d1_databases.map((db) => ({
      ...db,
      database_name: identityConfig.name,
      database_id: "00000000-0000-4000-8000-000000000000",
      migrations_dir: join(identityDir, "migrations"),
    })),
    vars: { ...(withSender ? { EMAIL_FROM: "sign-in@example.test" } : {}), AUTH_SECRET: random() },
    ...(withSender ? { send_email: [{ name: "EMAIL" }] } : {}),
  };
  const path = join(work, withSender ? "with-sender.json" : "without-sender.json");
  await writeFile(path, JSON.stringify(config));
  return path;
}

async function run(command, args, options) {
  const child = spawn(command, args, { stdio: "ignore", ...options });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 0, `${command} ${args.join(" ")} exited ${code}`);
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
    const answer = await fetch(ready).catch(() => undefined);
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
async function start(label, provider, withSender) {
  const config = await identityWorker(withSender);
  const state = join(work, `${label}-state`);
  await run(
    "bunx",
    ["wrangler", "d1", "migrations", "apply", "DB", "--local", "-c", config, "--persist-to", state],
    { cwd: identityDir },
  );
  return serve(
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
      CREATORS: "",
    },
    `${origin}/healthz`,
  );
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

const sessionCookie = (response) =>
  response.headers
    .getSetCookie()
    .find((value) => value.startsWith("__Host-bricole_session="))
    ?.split(";")[0];

/** A new actor signed in through /auth/dev: a session with no verified email. */
async function devSession(label, canCreate = false) {
  const { actor } = await operator("/admin/actors", "POST", { label, canCreate });
  const signedIn = await fetch(`${origin}/auth/dev?actor=${actor.id}&next=%2F`, {
    redirect: "manual",
  });
  const cookie = sessionCookie(signedIn);
  assert.ok(cookie, "/auth/dev started no session");
  return { actor, cookie };
}

/** An owner, a session for them, and an artifact they own. */
async function ownedArtifact() {
  const owner = await devSession(`Fictional owner ${random().slice(0, 6)}`, true);
  const { token } = await operator(`/admin/actors/${owner.actor.id}/tokens`, "POST", {});
  const created = await fetch(`${origin}/api/artifacts`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Fictional invitation check" }),
  });
  assert.equal(created.status, 201);
  return { ...owner, id: (await created.json()).id };
}

const page = (path, cookie, init = {}) =>
  fetch(origin + path, {
    redirect: "manual",
    ...init,
    headers: { Cookie: cookie, Accept: "text/html", ...init.headers },
  });

const csrfOf = (html) => html.match(/name="csrf" value="([^"]+)"/)?.[1];

const postForm = (path, cookie, fields) =>
  page(path, cookie, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });

/** The text of the newest local email Wrangler recorded for `to` after byte `offset` of the log. */
async function mailTo(log, to, offset) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const output = (await readFile(log)).subarray(offset).toString();
    const at = output.lastIndexOf(to);
    const file =
      at < 0
        ? undefined
        : output.slice(at).match(/Text:\s*(\/[^\n\r]*?\/email-text\/[^\s]+?\.txt)/)?.[1];
    if (file) return readFile(file, "utf8");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Wrangler recorded no local email for the fictional address.");
}

/**
 * What the identity Worker answers over its own service binding, called as the host calls it: a
 * second `wrangler dev` runs a small Worker bound to it through Wrangler's local dev registry.
 * `sendMessage` is tried only when asked, so a Worker with a sender mails nobody here.
 */
async function identityAnswers({ trySending }) {
  const callerPort = port + 1;
  await writeFile(
    join(work, "caller.mjs"),
    `export default {
  async fetch(request, env) {
    const enabled = await env.IDENTITY.mailEnabled();
    if (!new URL(request.url).searchParams.has("send")) return Response.json({ enabled });
    try {
      await env.IDENTITY.sendMessage("nobody@example.test", "Fictional", "Fictional");
      return Response.json({ enabled, refusal: null });
    } catch (error) {
      return Response.json({ enabled, refusal: String(error.message) });
    }
  },
};
`,
  );
  await writeFile(
    join(work, "caller.json"),
    JSON.stringify({
      name: "mail-proof-caller",
      main: "caller.mjs",
      compatibility_date: identityConfig.compatibility_date,
      services: [{ binding: "IDENTITY", service: identityConfig.name }],
    }),
  );
  const caller = await serve(
    "caller",
    ["-c", join(work, "caller.json"), "--port", String(callerPort)],
    // This package's Wrangler, the one the other two Workers run on.
    identityDir,
    {},
    `http://127.0.0.1:${callerPort}/`,
  );
  try {
    const query = trySending ? "?send" : "";
    return await (await fetch(`http://127.0.0.1:${callerPort}/${query}`)).json();
  } finally {
    await caller.stop();
  }
}

try {
  // With a sender, on an email host: the control, the page, delivery, and acceptance by a session
  // whose email the code verified. A session without a verified email cannot accept.
  {
    const host = await start("with-sender", "email", true);
    try {
      const { enabled } = await identityAnswers({ trySending: false });
      assert.equal(enabled, true, "mailEnabled() was false with EMAIL_FROM and EMAIL set.");
      const owner = await ownedArtifact();
      const artifactPage = await page(`/a/${owner.id}`, owner.cookie);
      assert.equal(artifactPage.status, 200);
      assert.match(await artifactPage.text(), /Invite by email/);
      const manage = await page(`/a/${owner.id}/invitations`, owner.cookie);
      assert.equal(manage.status, 200);
      const invitee = `invitee-${crypto.randomUUID()}@example.test`;
      const offset = (await readFile(host.log)).length;
      const sent = await postForm(`/a/${owner.id}/invitations`, owner.cookie, {
        csrf: csrfOf(await manage.text()),
        email: invitee,
        role: "viewer",
        action: "send",
      });
      assert.equal(sent.status, 303);
      assert.match(sent.headers.get("Location"), /status=sent$/);
      const link = (await mailTo(host.log, invitee, offset)).match(
        /\/a\/art_[a-z0-9]{26}\/invitation\b/,
      )?.[0];
      assert.equal(
        link,
        `/a/${owner.id}/invitation`,
        "The invitation email named no link to this artifact.",
      );

      const unverified = await devSession("Fictional unverified reader");
      assert.equal((await page(link, unverified.cookie)).status, 404);

      const codeOffset = (await readFile(host.log)).length;
      const requested = await postForm(`/auth/email?next=${encodeURIComponent(link)}`, "", {
        email: invitee,
      });
      assert.equal(requested.status, 303);
      const otp = (await mailTo(host.log, invitee, codeOffset)).match(/\b\d{6}\b/)?.[0];
      const confirmed = await postForm(`/auth/email/confirm?next=${encodeURIComponent(link)}`, "", {
        email: invitee,
        otp,
      });
      assert.equal(confirmed.status, 303);
      assert.equal(confirmed.headers.get("Location"), link);
      const verified = sessionCookie(confirmed);
      assert.equal((await page(`/a/${owner.id}`, verified)).status, 404);
      const offer = await page(link, verified);
      assert.equal(offer.status, 200);
      const offerHtml = await offer.text();
      const accepted = await postForm(link, verified, {
        csrf: csrfOf(offerHtml),
        id: offerHtml.match(/name="id" value="([^"]+)"/)?.[1],
      });
      assert.equal(accepted.status, 303);
      assert.equal((await page(`/a/${owner.id}`, verified)).status, 200);
      console.log(
        "With a sender: mailEnabled() true, Invite by email shown, the invitations page 200, the invitation delivered, refused to an unverified session, and accepted by the verified invitee.",
      );
    } finally {
      await host.stop();
    }
  }

  // Without a sender, on an Access host: nothing offered, and the Worker refuses to send.
  {
    const host = await start("without-sender", "access", false);
    try {
      const { enabled, refusal } = await identityAnswers({ trySending: true });
      assert.equal(enabled, false, "mailEnabled() was true without a sender.");
      assert.ok(refusal, "sendMessage sent without a sender.");
      const owner = await ownedArtifact();
      const artifactPage = await page(`/a/${owner.id}`, owner.cookie);
      assert.equal(artifactPage.status, 200);
      assert.doesNotMatch(await artifactPage.text(), /Invite by email/);
      assert.equal((await page(`/a/${owner.id}/invitations`, owner.cookie)).status, 404);
      assert.equal((await page(`/a/${owner.id}/invitation`, owner.cookie)).status, 404);
      console.log(
        `Without a sender: mailEnabled() false, sendMessage refused ("${refusal}"), Invite by email hidden, and both invitation pages 404.`,
      );
    } finally {
      await host.stop();
    }
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
