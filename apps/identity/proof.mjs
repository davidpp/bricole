import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [address, log] = process.argv.slice(2);
if (!address || !log) throw new Error("Pass the local host URL and its Wrangler log path.");
const { origin, hostname } = new URL(address);
if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
  throw new Error("This proof requires a local host and a local email binding.");
}
const operatorToken = process.env.OPERATOR_TOKEN;
if (!operatorToken) throw new Error("Set OPERATOR_TOKEN to the local host's operator token.");
const email = `proof-${crypto.randomUUID()}@example.test`;
const form = (path, body, from = origin) =>
  fetch(origin + path, {
    method: "POST",
    body: new URLSearchParams(body),
    headers: { Origin: from },
    redirect: "manual",
  });
const get = (path, headers) => fetch(origin + path, { redirect: "manual", headers });
const operator = async (path, method = "GET") => {
  const response = await fetch(origin + path, {
    method,
    headers: { Authorization: `Bearer ${operatorToken}` },
  });
  assert.equal(response.status, 200, `${method} ${path} answered ${response.status}`);
  return response.json();
};
/** The actors a sign-in with the proof address linked: Better Auth's user, labelled with the address. */
const actorsForEmail = async () =>
  (await operator("/admin/actors")).actors.filter((actor) => actor.label === email);
const formCookieCleared = (response) =>
  response.headers
    .getSetCookie()
    .some((value) => value.startsWith("__Secure-bricole_email_form=;") && /Max-Age=0/i.test(value));

const first = await get("/auth/sign-in?next=%2Fsettings");
assert.equal(first.status, 303);
const landing = new URL(first.headers.get("Location"), origin);
assert.equal(landing.origin, origin);
assert.equal(landing.pathname, "/auth/email");
const addressPage = await get(landing.pathname + landing.search);
assert.equal(addressPage.headers.get("Referrer-Policy"), "strict-origin");
assert.match(await addressPage.text(), /autocomplete="username"/);
assert.equal((await get("/auth/access")).status, 404);
assert.equal((await form("/auth/email", { email }, "https://other.example")).status, 403);

async function requestCode(resend = false) {
  const offset = (await readFile(log)).length;
  const sent = await form(
    "/auth/email?next=%2Fsettings",
    resend ? { email, resend: "1" } : { email },
  );
  assert.equal(sent.status, 303);
  const codePath = sent.headers.get("Location");
  assert.ok(codePath.startsWith("/auth/email/code?"));
  assert.ok(!codePath.includes(email));
  const display = sent.headers.getSetCookie()[0].split(";")[0];
  let otp;
  for (let attempt = 0; attempt < 25 && !otp; attempt++) {
    const output = (await readFile(log)).subarray(offset).toString();
    const at = output.lastIndexOf(email);
    const message =
      at < 0
        ? undefined
        : output.slice(at).match(/Text:\s*(\/[^\n\r]*?\/email-text\/[^\s]+?\.txt)/)?.[1];
    if (message) otp = (await readFile(message, "utf8")).match(/\b\d{6}\b/)?.[0];
    if (!otp) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(otp, "Wrangler did not record a local email for the proof address.");
  const size = (await readFile(log)).length;
  const codeResponse = await get(codePath, { Cookie: display });
  assert.equal(codeResponse.headers.get("Referrer-Policy"), "strict-origin");
  const codePage = await codeResponse.text();
  assert.match(
    await (await get(codePath, { Cookie: display })).text(),
    /autocomplete="one-time-code"/,
  );
  assert.ok(
    !(await readFile(log)).subarray(size).toString().includes(email),
    "Refreshing the form sent an email.",
  );
  assert.match(codePage, /autocomplete="one-time-code"/);
  assert.match(codePage, /Resend code/);
  if (resend) assert.match(codePage, /Code sent again/);
  return otp;
}
const firstCode = await requestCode();
const otp = await requestCode(true);
assert.ok(firstCode === otp, "A resend must deliver the same active code.");
const confirmed = await form("/auth/email/confirm?next=%2Fsettings", { email, otp });
assert.equal(confirmed.status, 303);
assert.equal(confirmed.headers.get("Location"), "/settings");
assert.ok(formCookieCleared(confirmed), "A completed sign-in kept the code form.");
const cookies = confirmed.headers.getSetCookie();
const cookie = cookies.find((value) => value.startsWith("__Host-bricole_session="))?.split(";")[0];
assert.ok(cookie, "Missing Bricole session");
const settings = await get("/settings", { Cookie: cookie });
assert.equal(settings.status, 200);
assert.ok((await settings.text()).includes(email), "Settings did not name the verified account.");
assert.equal((await form("/auth/email/confirm", { email, otp })).status, 400);
const [actor, ...others] = await actorsForEmail();
assert.ok(actor && others.length === 0, "The first sign-in did not link exactly one actor.");

// A second sign-in with the same address lands on the same actor.
const again = await form("/auth/email/confirm?next=%2Fsettings", {
  email,
  otp: await requestCode(),
});
assert.equal(again.status, 303);
assert.ok(
  again.headers.getSetCookie().some((value) => value.startsWith("__Host-bricole_session=")),
);
assert.deepEqual(
  (await actorsForEmail()).map(({ id }) => id),
  [actor.id],
  "The returning sign-in made another actor.",
);

// A disabled actor proves the code and is still refused, for good: no session, and the form ends.
await operator(`/admin/actors/${actor.id}/disable`, "POST");
// Better Auth allows three sends and three confirmations a minute from one address.
console.log("Waiting a minute for the code rate limit before the disabled sign-in.");
await new Promise((resolve) => setTimeout(resolve, 61_000));
const refused = await fetch(origin + "/auth/email/confirm?next=%2Fsettings", {
  method: "POST",
  body: new URLSearchParams({ email, otp: await requestCode() }),
  headers: { Origin: origin, Accept: "text/html" },
  redirect: "manual",
});
assert.equal(refused.status, 403);
assert.match(await refused.text(), /Access to this site is turned off/);
assert.ok(
  !refused.headers.getSetCookie().some((value) => value.startsWith("__Host-bricole_session=")),
  "A disabled actor got a session.",
);
assert.ok(formCookieCleared(refused), "A refused sign-in kept the code form.");
await operator(`/admin/actors/${actor.id}/enable`, "POST");
console.log(
  "Passed local sign-in, resend, origin checks, Bricole session, one-time code consumption, the returning actor and the disabled actor.",
);
