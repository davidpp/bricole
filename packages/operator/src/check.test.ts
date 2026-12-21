import { expect, test } from "bun:test";
import { join } from "node:path";
import { describeLimits, manualSteps } from "./check";
import { parseConfig } from "./config";

const example = Bun.JSONC.parse(
  await Bun.file(join(import.meta.dir, "..", "bricole.example.jsonc")).text(),
) as Record<string, unknown>;

test("promotion setup separates both Access applications and names every DNS zone", () => {
  const access = { teamDomain: "https://fictional.cloudflareaccess.com", audience: "original-aud" };
  const config = parseConfig(
    JSON.stringify({
      ...example,
      resources: { oauthKv: "a".repeat(32) },
      identity: { provider: "access", access },
      tenancy: {
        domain: "hosts.example",
        promotion: {
          apps: "apps.example",
          access: { ...access, audience: "new-aud" },
        },
      },
    }),
  );
  const steps = manualSteps(config, "bricole.jsonc").join("\n");
  for (const zone of ["example.com", "hosts.example", "apps.example"])
    expect(steps).toContain(`In ${zone}'s DNS`);
  expect(steps).toContain("bricole.example.com/auth/access only");
  expect(steps).toContain("*.hosts.example/auth/access only");
  expect(steps).toContain("does not rotate either pair");
  expect(steps).not.toContain("original-aud");
  expect(steps).not.toContain("new-aud");
  const scoped = parseConfig(
    JSON.stringify({
      ...config,
      tenancy: {
        ...config.tenancy,
        domain: "example.com",
        slugSuffix: "-pilot",
        trustedApps: true,
      },
    }),
  );
  const sharedSteps = manualSteps(scoped, "bricole.jsonc").join("\n");
  expect(sharedSteps.match(/In example\.com's DNS/g)).toHaveLength(1);
  expect(sharedSteps).toContain("*-pilot.example.com/auth/access only");
  expect(sharedSteps).not.toContain("*.example.com/auth/access");
  expect(sharedSteps).toContain("trusted apps");
});

test("check lists every effective limit, formatted, and marks the ones the file sets", () => {
  const defaults = describeLimits(parseConfig(JSON.stringify(example))).split("\n");
  expect(defaults[0]).toBe("Limits (all defaults)");
  expect(defaults).toContain("  publish.revisionBytes 100 MiB (default)");
  expect(defaults).toContain("  lifetimes.maxLinkSeconds 366 days (default)");
  expect(defaults).toContain("  throttles.probeCpuMs 2 seconds (default)");

  const limits = { publish: { revisionBytes: 50 * 1024 * 1024 }, retention: { logEntries: 200 } };
  const set = describeLimits(parseConfig(JSON.stringify({ ...example, limits }))).split("\n");
  expect(set[0]).toBe("Limits (2 set in the file)");
  expect(set).toContain("  publish.revisionBytes 50 MiB (set; default 100 MiB)");
  expect(set).toContain("  retention.logEntries 200 (set; default 1,000)");
  expect(set).toContain("  publish.fileBytes 25 MiB (default)");
  expect(set).toHaveLength(defaults.length);
});
