import { ArtifactId, type HostUsage } from "@bricole/protocol";
import { expect, test } from "bun:test";
import {
  cpu,
  dollars,
  rangeOf,
  renderArtifactUsage,
  renderUsage,
  renderWorkspaceUsage,
  spanOf,
} from "./usage";

// The Usage pages' states and words, over fictional figures in readCloudflareUsage's
// shape. The live read and the pages in a browser are manual steps.

const view = { actorLabel: "Ada Example", admin: true };
const garden = ArtifactId.parse(`art_${"g".repeat(26)}`);
const use = { requests: 2653, cpuMs: 12_400, duration: 812.5, rowsRead: 9000, rowsWritten: 340 };
const usage: HostUsage = {
  configured: true,
  from: "2026-11-24",
  to: "2026-11-30",
  usd: 0.0042,
  requestsByDay: [{ day: "2026-11-30", requests: 9615 }],
  prices: [
    { price: "workers.requests", product: "workers", unit: "request", quantity: 9615, usd: 0.0029 },
  ],
  artifacts: [{ artifact: garden, title: "Garden plan", deleted: false, use, usd: 0.0012 }],
  unmapped: { objects: 0, use: { ...use, requests: 0 }, usd: 0 },
  host: { objects: 1, use, usd: 0.0003 },
};
const week = rangeOf(undefined)!;

test("the pages read like a product, not a note to an engineer", () => {
  const pages = [
    renderUsage({ view, range: week, usage }),
    renderUsage({ view, range: week, usage: { configured: false } }),
    renderUsage({ view, range: week, usage: undefined }),
    renderUsage({ view, range: week, usage: { ...usage, prices: [], artifacts: [] } }),
    renderArtifactUsage({ view, range: week, id: garden, usage }),
  ];
  for (const html of pages) {
    const text = html.replace(/<[^>]+>/g, " ");
    for (const word of [/\bUTC\b/, /sampl/i, /\bbill/i, /counted/i, /invoice/i])
      expect(text).not.toMatch(word);
  }
});

test("each artifact links to its own page, and the host's own share closes the table", () => {
  const html = renderUsage({ view, range: rangeOf("30d")!, usage });
  expect(html).toContain(`href="/usage/artifacts/${garden}?range=30d"`);
  expect(html).toContain("The host itself");
  // No object went unclaimed, so there is no row for one.
  expect(html).not.toContain("Other objects");
  expect(html).toContain("Nov 24 to Nov 30, 2026");
  expect(html).toContain("Sorted by cost");
  const others = renderUsage({
    view,
    range: week,
    usage: { ...usage, unmapped: { objects: 12, use, usd: 0.0001 } },
  }).replace(/<[^>]+>/g, " ");
  expect(others).toMatch(/Other objects\s+12 objects/);
});

const shed = ArtifactId.parse(`art_${"s".repeat(26)}`);
const idle = { requests: 0, cpuMs: 0, duration: 0, rowsRead: 0, rowsWritten: 0 };
const withShed: HostUsage = {
  ...usage,
  artifacts: [
    ...usage.artifacts,
    { artifact: shed, title: "Old shed", deleted: true, use: idle, usd: 0 },
  ],
};

test("an artifact that did not run stays off the table, and its own page keeps its name", () => {
  expect(renderUsage({ view, range: week, usage: withShed })).not.toContain("Old shed");
  const html = renderArtifactUsage({ view, range: week, id: shed, usage: withShed });
  expect(html).toContain("Old shed");
  expect(html).toContain("Deleted");
  expect(html).not.toContain(`href="/a/${shed}"`);
  expect(html).toContain("No usage in the last 7 days");
});

test("a product's charged quantities are named under its cost, whichever they are", () => {
  const html = renderUsage({
    view,
    range: week,
    usage: {
      ...usage,
      prices: [
        ...usage.prices,
        { price: "kv.lists", product: "kv", unit: "list", quantity: 4000, usd: 0.02 },
      ],
    },
  });
  expect(html.replace(/<[^>]+>/g, " ")).toMatch(/KV\s+\$0\.02\s+4,000 lists/);
});

test("without a token the page says what it needs and who adds it; a failed read says so", () => {
  const setup = renderUsage({ view, range: week, usage: { configured: false } });
  expect(setup).toContain("Connect Cloudflare to see usage");
  expect(setup).toContain("bricole-operator deploy");
  expect(setup).not.toContain("Totals");
  const failed = renderUsage({ view, range: week, usage: undefined });
  expect(failed).toContain('role="alert"');
  expect(failed).not.toContain("Totals");
});

test("one artifact's page shows its figures and a way into it", () => {
  const html = renderArtifactUsage({ view, range: week, id: garden, usage });
  expect(html).toContain("Garden plan");
  expect(html).toContain(`href="/a/${garden}"`);
  expect(html).toContain("2,653");
});

test("ranges end on the last whole day, and small costs keep two significant digits", () => {
  expect(spanOf(Date.parse("2026-12-01T10:00:00Z"), week)).toEqual({
    from: "2026-11-24",
    to: "2026-11-30",
  });
  expect(rangeOf("90d")).toBeUndefined();
  expect(dollars(0)).toBe("$0");
  expect(dollars(0.004274)).toBe("$0.0043");
  expect(dollars(12.345)).toBe("$12.35");
  expect(cpu(840)).toBe("840 ms");
  expect(cpu(12_400)).toBe("12.4 s");
});

test("workspace limits distinguish zero, uncapped and a cap lowered below use", () => {
  const html = renderWorkspaceUsage(view, {
    month: "2026-12",
    resetsAt: "2027-01-01T00:00:00.000Z",
    used: { creates: 2, publishes: 0, uploadBytes: 4096, appRuns: 3 },
    limits: { creates: 1, publishes: 0, uploadBytes: null, appRuns: 10 },
  });
  expect(html).toContain('href="/usage" aria-current="page"');
  expect(html).toContain('href="/people"');
  expect(html).toContain("2027-01-01 at 00:00 UTC");
  expect(html).toContain("Creates</th><td>2</td><td>1</td>");
  expect(html).toContain("Publishes</th><td>0</td><td>0</td>");
  expect(html).toContain("Upload bytes</th><td>4,096</td><td>Uncapped</td>");
  expect(html).toContain("App runs</th><td>3</td><td>10</td>");
  expect(html).not.toMatch(/Cloudflare|range=|\/usage\/artifacts/);
});

test("an unavailable workspace ledger never looks like zero usage", () => {
  const html = renderWorkspaceUsage(view, undefined);
  expect(html).toContain("Workspace usage is unavailable");
  expect(html).not.toMatch(/<table|Cloudflare/);
});
