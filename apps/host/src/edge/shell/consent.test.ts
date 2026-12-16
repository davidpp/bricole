import { expect, test } from "bun:test";
import { renderConsentPage, type ConsentView } from "./consent";

// Every string on the consent page that came from the client or an artifact's owner is escaped,
// and the page says what it must: who asks, as whom, where access goes, and what for.

const form = {
  action: "/oauth/authorize",
  handle: "h",
  actor: "act_aaaaaaaaaaaaaaaaaaaaaaaaaa",
  csrf: "c",
};
const hostile = `"><script>alert(1)</script>`;

const base: ConsentView = {
  app: { kind: "domain", domain: `evil.example${hostile}`, selfDeclared: `Claude Code${hostile}` },
  actorLabel: `ada@example.com${hostile}`,
  host: "pew.example.com",
  scopes: ["bricole:read", "bricole:write", "bricole:share"],
  redirectHost: `cb.example${hostile}`,
  redirectIsLoopback: false,
  form,
};

test("nothing the client or an owner wrote reaches the page as markup", () => {
  const page = renderConsentPage({
    ...base,
    artifact: { title: `Rollout plan${hostile}`, owners: [`ben${hostile}`] },
  });
  expect(page).not.toContain("<script>");
  expect(page).toContain("&lt;script&gt;");
});

test("an unrecognised app is named by its domain, its own name only in quotes", () => {
  const page = renderConsentPage({
    ...base,
    app: { kind: "domain", domain: "tools.example.com", selfDeclared: "Claude Code" },
    actorLabel: "ada@example.com",
    redirectHost: "tools.example.com",
  });
  expect(page).toContain(
    "<title>Allow an app from tools.example.com to act as you? · Bricole</title>",
  );
  expect(page).toContain("An app from <strong>tools.example.com</strong> wants to act as");
  expect(page).toContain(
    "The app calls itself “Claude Code”. Only tools.example.com vouches for that name.",
  );
  expect(page).toContain("Access will be sent to <code>tools.example.com</code>.</p>");
  expect(page).not.toContain("an app on your computer");
});

test("a loopback redirect carries the warning", () => {
  const page = renderConsentPage({
    ...base,
    app: { kind: "product", label: "Claude Code" },
    redirectHost: "localhost",
    redirectIsLoopback: true,
  });
  expect(page).toContain("Access will be sent to <code>localhost</code>, an app on your computer.");
  expect(page).toContain("Continue only if you just started signing in from it.");
  expect(page).not.toContain("calls itself");
});

test("each granted scope is said in words, and only those", () => {
  const page = renderConsentPage({ ...base, scopes: ["bricole:read"] });
  expect(page).toContain("Read the artifacts you can open");
  expect(page).not.toContain("Share your artifacts");
});
