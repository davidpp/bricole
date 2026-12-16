import { describe, expect, test } from "bun:test";
import { devSignInAllowed } from "./dev-sign-in";

describe("devSignInAllowed", () => {
  test.each([
    ["http://localhost:8787/auth/dev", "localhost:8787"],
    ["http://127.0.0.1:8787/auth/dev", "127.0.0.1:8787"],
    ["http://localhost/auth/dev", "localhost"],
  ])("answers %s with DEV_SIGNIN=1", (url, host) => {
    expect(devSignInAllowed("1", url, host)).toBe(true);
  });

  test.each([
    ["the flag unset", undefined, "http://localhost:8787/", "localhost:8787"],
    ["the flag set to anything but 1", "true", "http://localhost:8787/", "localhost:8787"],
    ["a lookalike host", "1", "http://127.0.0.1.nip.io:8787/", "127.0.0.1.nip.io:8787"],
    ["a forged Host header", "1", "http://localhost:8787/", "bricole.example"],
    ["a forged URL host", "1", "https://bricole.example/", "localhost:8787"],
    ["userinfo smuggling a host", "1", "http://localhost:8787/", "localhost:8787@evil.example"],
    ["no Host header", "1", "http://localhost:8787/", undefined],
    ["a deployed hostname", "1", "https://bricole.example/auth/dev", "bricole.example"],
  ])("refuses %s", (_name, flag, url, host) => {
    expect(devSignInAllowed(flag, url, host)).toBe(false);
  });
});
