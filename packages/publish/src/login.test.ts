// The listener `bricole login` waits on, answering real requests on 127.0.0.1, and the address a
// browser on another computer ends on, handed back to it. What the host sends it is proven against
// a real host.
import { expect, test } from "bun:test";
import { callbackAddress, callbackListener, pastedLine, terminalLibraries } from "./login";

const origin = "https://bricole.example.invalid";
const state = "fictional-state-0123456789";

/** A GET as the browser would send it, never following a redirect. */
const visit = (address: string) => fetch(address, { redirect: "manual" });

test("only GET /callback with this run's state is the sign-in; anything else leaves it waiting", async () => {
  const listener = callbackListener(origin, state);
  try {
    const { redirectUri } = listener;
    expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const base = new URL(redirectUri);
    expect((await visit(new URL("/other", base).href)).status).toBe(404);
    expect((await fetch(redirectUri, { method: "POST" })).status).toBe(404);
    for (const query of [
      "?code=fictional-code",
      "?code=fictional-code&state=another-state",
      `?code=fictional-code&state=${state}&iss=https://elsewhere.example.invalid`,
    ]) {
      const refused = await visit(`${redirectUri}${query}`);
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain("This is not the sign-in bricole is waiting for.");
    }
    const pending = Symbol("pending");
    expect(await Promise.race([listener.result, Bun.sleep(20).then(() => pending)])).toBe(pending);

    const signedIn = await visit(`${redirectUri}?code=fictional-code&state=${state}&iss=${origin}`);
    expect(signedIn.status).toBe(200);
    const page = await signedIn.text();
    expect(page).toContain("Signed in to bricole.example.invalid. You can close this tab.");
    expect(page).not.toContain("<script");
    expect(page).not.toContain("fictional-code");
    expect(signedIn.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    expect(await listener.result).toEqual({ kind: "code", code: "fictional-code" });
    // The sign-in is taken once.
    expect((await visit(`${redirectUri}?code=another-code&state=${state}`)).status).toBe(404);
  } finally {
    await listener.stop();
  }
});

test("a denied consent is said in the tab and ends the wait as denied", async () => {
  const listener = callbackListener(origin, state);
  try {
    const denied = await visit(`${listener.redirectUri}?error=access_denied&state=${state}`);
    expect(denied.status).toBe(200);
    expect(await denied.text()).toContain("The sign-in to bricole.example.invalid was denied.");
    expect(await listener.result).toEqual({ kind: "denied" });
  } finally {
    await listener.stop();
  }
});

test("only http://127.0.0.1:<port>/callback with a query is the address the browser ended on", () => {
  const query =
    "?code=fictional-code&state=fictional-state&iss=https%3A%2F%2Fbricole.example.invalid";
  expect(callbackAddress(`http://127.0.0.1:49152/callback${query}`)?.address.href).toBe(
    `http://127.0.0.1:49152/callback${query}`,
  );
  // The URL leaves out port 80; the port is kept as typed, for a sentence to name.
  const eighty = callbackAddress(`http://127.0.0.1:80/callback${query}`);
  expect({ href: eighty?.address.href, port: eighty?.port }).toEqual({
    href: `http://127.0.0.1/callback${query}`,
    port: 80,
  });
  for (const refused of [
    "",
    `https://127.0.0.1:49152/callback${query}`,
    `HTTP://127.0.0.1:49152/callback${query}`,
    `http://localhost:49152/callback${query}`,
    `http://127.1:49152/callback${query}`,
    `http://127.0.0.1.example.invalid:49152/callback${query}`,
    `http://user@127.0.0.1:49152/callback${query}`,
    `http://127.0.0.1/callback${query}`,
    `http://127.0.0.1:0/callback${query}`,
    `http://127.0.0.1:65536/callback${query}`,
    `http://127.0.0.1:49152/other${query}`,
    `http://127.0.0.1:49152/callback/${query}`,
    "http://127.0.0.1:49152/callback",
    "http://127.0.0.1:49152/callback?",
    `http://127.0.0.1:49152/callback${query}#fragment`,
    `http://127.0.0.1:49152/callback${query} trailing`,
    `http://127.0.0.1:49152/callback${query}\t`,
    `http://127.0.0.1:49152/callback?code=fictional\u00e9`,
    `http://127.0.0.1:49152\\callback${query}`,
  ])
    expect({ refused, address: callbackAddress(refused) }).toEqual({ refused, address: undefined });
});

test("a line pasted into a waiting login is taken as the browser's request, or answered and ignored", async () => {
  const listener = callbackListener(origin, state);
  try {
    const { port } = listener;
    const pending = Symbol("pending");
    const waiting = () => Promise.race([listener.result, Bun.sleep(20).then(() => pending)]);
    expect(pastedLine("   ", listener)).toBeUndefined();
    for (const line of [
      "yes",
      "https://bricole.example.invalid/oauth/authorize?state=x",
      `http://localhost:${port}/callback?code=fictional-code&state=${state}`,
    ]) {
      const said = pastedLine(line, listener);
      expect(said).toBe(
        `That is not the address the browser ended on, which begins http://127.0.0.1:${port}/callback?; bricole login is still waiting.`,
      );
      expect(said).not.toContain("fictional-code");
    }
    const another =
      "That address is from another sign-in; bricole login is still waiting for the one its own address ends on.";
    expect(
      pastedLine(`http://127.0.0.1:${port}/callback?code=fictional-code&state=other`, listener),
    ).toBe(another);
    expect(
      pastedLine(
        `http://127.0.0.1:${port === 65_535 ? 1 : port + 1}/callback?code=fictional-code&state=${state}`,
        listener,
      ),
    ).toBe(another);
    expect(await waiting()).toBe(pending);

    expect(
      pastedLine(
        `  http://127.0.0.1:${port}/callback?code=fictional-code&state=${state}\r`,
        listener,
      ),
    ).toBeUndefined();
    expect(await listener.result).toEqual({ kind: "code", code: "fictional-code" });
    // Settled once: a later line, pasted or from the browser, changes nothing.
    expect(
      pastedLine(`http://127.0.0.1:${port}/callback?error=access_denied&state=${state}`, listener),
    ).toBeUndefined();
    expect((await visit(`${listener.redirectUri}?error=access_denied&state=${state}`)).status).toBe(
      404,
    );
    expect(await listener.result).toEqual({ kind: "code", code: "fictional-code" });
  } finally {
    await listener.stop();
  }
});

test("the listener names its outcome on its answer, for login --finish, which cannot read the page", async () => {
  for (const [query, outcome] of [
    [`?code=fictional-code&state=${state}`, "signed-in"],
    [`?error=access_denied&state=${state}`, "denied"],
    [`?error=server_error&state=${state}`, "failed"],
    [`?code=fictional-code&state=other`, "not-this-sign-in"],
  ] as const) {
    const listener = callbackListener(origin, state);
    try {
      const answer = await visit(`${listener.redirectUri}${query}`);
      expect(answer.headers.get("Bricole-Login")).toBe(outcome);
    } finally {
      await listener.stop();
    }
  }
});

test("the C library asked about the terminal is never a name the working folder could answer", () => {
  // macOS looks a bare name up in the working folder too, so only an absolute path is opened there;
  // glibc answers its soname with the library already loaded; elsewhere nothing is opened.
  expect(terminalLibraries("darwin")).toEqual(["/usr/lib/libSystem.B.dylib"]);
  expect(terminalLibraries("linux")).toEqual(["libc.so.6"]);
  for (const platform of ["win32", "freebsd", "openbsd", "sunos", "aix"] as const)
    expect(terminalLibraries(platform)).toEqual([]);
});
