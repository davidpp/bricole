import { day as dayMs, minute, second } from "@bricole/protocol/constants";
import css from "./usage.css" with { type: "text" };
import { callout, calloutCss } from "./ui/callout";
import { panel as uiPanel, panelBody, panelCss, panelHead, panelHint } from "./ui/panel";
import { chip } from "./ui/chip";
import { crayonUnderline, empty } from "./ui/empty";
import { segmented } from "./ui/segmented";
import { stat, statCss, stats } from "./ui/stat";
import { escapeHtml } from "./ui/html";
import {
  parseArtifactId,
  type AnswerOf,
  type ArtifactId,
  type DefinitionOf,
  type HostUsage,
  type ObjectUseFigures,
  type UsageProduct,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { MonthlyQuota } from "../../domain/quota";
import { directory } from "../identity/store";
import type { HostEnv } from "../env";
import { authenticate, type Authenticated } from "../identity/authenticate";
import { hostGate } from "../operations/host-gate";
import { invoke } from "../operations";
import { adminDocument } from "./admin-switch";
import { isAdmin } from "./layout";
import { renderErrorPage, renderNotFoundPage } from "./notices";
import { partIcons, partsCss } from "./page-parts";

// Shared infrastructure figures cannot be attributed to a workspace. Only standalone hosts
// read Cloudflare; managed admins see the monthly counters their directory enforces.

export const usagePages = new Hono<HostEnv>();

// Every answer under /usage: never cached, never framed, as People's.
for (const path of ["/usage", "/usage/*"])
  usagePages.use(path, async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "private, no-store");
    c.res.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    c.res.headers.set("X-Frame-Options", "DENY");
  });

// ---------------------------------------------------------------------------------------------
// Ranges and spans

/** The ranges the page offers, in closed days; 7 days is the default, written without a parameter. */
const ranges = [
  { key: "7d", label: "7 days", days: 7 },
  { key: "30d", label: "30 days", days: 30 },
] as const;
export type UsageRange = (typeof ranges)[number];
const defaultRange: UsageRange = ranges[0];

/** The range a `range` parameter names; anything unknown is undefined. */
export function rangeOf(raw: string | null | undefined): UsageRange | undefined {
  if (raw === null || raw === undefined) return defaultRange;
  return ranges.find((range) => range.key === raw);
}

const dayAt = (at: number) => new Date(at).toISOString().slice(0, 10);

/** The range's days at `now`: the last N whole days, ending yesterday. */
export function spanOf(now: number, range: UsageRange): { from: string; to: string } {
  const today = now - (now % dayMs);
  return { from: dayAt(today - range.days * dayMs), to: dayAt(today - dayMs) };
}

/** The page's range as a query, kept on every link: empty for the default. */
const rangeQuery = (range: UsageRange) => (range === defaultRange ? "" : `?range=${range.key}`);

// ---------------------------------------------------------------------------------------------
// Routes

/** A read Cloudflare did not answer, or the directory failed: the page says so, never "absent". */
class Unavailable extends Error {}

type Page = {
  readonly view: View;
  readonly range: UsageRange;
  readonly notFound: () => Response;
  /** readCloudflareUsage as the session's caller, or undefined when its gate refused. */
  readonly read: () => Promise<HostUsage | undefined>;
};

async function usageSession(c: Context<HostEnv>): Promise<Authenticated | Response> {
  if (c.req.header("Authorization") !== undefined)
    return c.text(
      c.env.MANAGED_DOMAIN === undefined
        ? "Usage requires a signed-in browser. GET /api/host/usage answers a token."
        : "Usage requires a signed-in browser.",
      403,
    );
  const url = new URL(c.req.url);
  let auth: Authenticated | undefined;
  try {
    auth = await authenticate(c);
  } catch {
    // Who is asking is unknown, so the answer names no one.
    console.error("usage page: session unavailable", { reason: "directory" });
    return c.html(renderErrorPage({}), 503);
  }
  if (auth === undefined)
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`, 303);
  return auth;
}

async function admit(c: Context<HostEnv>): Promise<Page | Response> {
  const auth = await usageSession(c);
  if (auth instanceof Response) return auth;
  const url = new URL(c.req.url);
  const view = { actorLabel: auth.actor.label, admin: isAdmin(auth.actor) };
  const notFound = () => c.html(renderNotFoundPage(view), 404);
  const range = rangeOf(url.searchParams.get("range"));
  if (range === undefined) return notFound();
  return {
    view,
    range,
    notFound,
    read: async () => {
      let answer: AnswerOf<DefinitionOf<"readCloudflareUsage">>;
      try {
        // invoke runs handler readCloudflareUsage, whose answer is this definition's.
        answer = (await invoke(
          "readCloudflareUsage",
          {
            env: c.env,
            auth,
            url,
            waitUntil: (promise) => c.executionCtx.waitUntil(promise),
          },
          { path: {}, query: spanOf(Date.now(), range), body: undefined, expected: undefined },
        )) as AnswerOf<DefinitionOf<"readCloudflareUsage">>;
      } catch {
        // A directory RPC that rejects is an outage, the same as an `unavailable` answer.
        throw new Unavailable();
      }
      if (answer.ok) return answer.json;
      if (answer.error.error === "unavailable") throw new Unavailable();
      return undefined;
    },
  };
}

/** The read the page needs, or the Response that ends it. */
async function readFor(page: Page): Promise<HostUsage | Response | undefined> {
  try {
    const usage = await page.read();
    return usage === undefined ? page.notFound() : usage;
  } catch (error) {
    if (!(error instanceof Unavailable)) throw error;
    console.error("usage page: read failed", { reason: "cloudflare" });
    return undefined;
  }
}

async function managedUsage(c: Context<HostEnv>) {
  const auth = await usageSession(c);
  if (auth instanceof Response) return auth;
  const view = { actorLabel: auth.actor.label, admin: isAdmin(auth.actor) };
  if (!hostGate("host.maintain", auth).ok) return c.html(renderNotFoundPage(view), 404);

  let usage: WorkspaceUsage | undefined;
  try {
    usage = await directory(c.env).workspaceQuota();
  } catch {
    console.error("usage page: read failed", { reason: "directory" });
  }
  return c.html(renderWorkspaceUsage(view, usage), usage === undefined ? 503 : 200);
}

type WorkspaceUsage = {
  readonly month: string;
  readonly resetsAt: string;
  readonly limits: MonthlyQuota;
  readonly used: Readonly<Record<keyof MonthlyQuota, number>>;
};

export function renderWorkspaceUsage(view: View, usage: WorkspaceUsage | undefined): string {
  const title = "Workspace usage";
  const body =
    usage === undefined
      ? callout(
          `${partIcons.alert}<p>Workspace usage is unavailable. Reload the page in a moment.</p>`,
          { tone: "error" },
        )
      : panel(
          "monthly-usage",
          `Monthly limits · ${usage.month} UTC`,
          `Counts reset on <time datetime="${usage.resetsAt}">${usage.resetsAt.slice(0, 10)} at 00:00 UTC</time>.`,
          workspaceTable(usage),
        );
  return usageDocument(view, title, { pageHead: { title, titleId: "usage-title" }, body });
}

function workspaceTable(usage: WorkspaceUsage): string {
  const metrics = [
    ["creates", "Creates"],
    ["publishes", "Publishes"],
    ["uploadBytes", "Upload bytes"],
    ["appRuns", "App runs"],
  ] as const;
  const rows = metrics
    .map(([key, name]) => {
      const limit = usage.limits[key];
      return `<tr><th scope="row">${name}</th><td>${count(usage.used[key])}</td><td>${limit === null ? "Uncapped" : count(limit)}</td></tr>`;
    })
    .join("");
  return `<div class="table-scroll" tabindex="0" role="region" aria-labelledby="monthly-usage"><table class="usage-table"><thead><tr><th scope="col">Activity</th><th scope="col">Used</th><th scope="col">Limit</th></tr></thead><tbody>${rows}</tbody></table></div>
${panelHint("Bricole counts creates, publishes and uploads when it accepts them, even if they later fail. Each request or tool call sent to app server code counts as one run.")}`;
}

usagePages.get("/usage", async (c) => {
  if (c.env.MANAGED_DOMAIN !== undefined) return managedUsage(c);
  const page = await admit(c);
  if (page instanceof Response) return page;
  const usage = await readFor(page);
  if (usage instanceof Response) return usage;
  const html = renderUsage({ view: page.view, range: page.range, usage });
  return c.html(html, usage === undefined ? 503 : 200);
});

usagePages.get("/usage/artifacts/:artifact", async (c) => {
  if (c.env.MANAGED_DOMAIN !== undefined) return c.html(renderNotFoundPage({}), 404);
  const page = await admit(c);
  if (page instanceof Response) return page;
  const id = parseArtifactId(c.req.param("artifact"));
  if (!id.ok) return page.notFound();
  const usage = await readFor(page);
  if (usage instanceof Response) return usage;
  // Every artifact the host has known is a row, idle or deleted, so one missing never existed.
  if (usage?.configured === true && !usage.artifacts.some((row) => row.artifact === id.value))
    return page.notFound();
  const html = renderArtifactUsage({ view: page.view, range: page.range, id: id.value, usage });
  return c.html(html, usage === undefined ? 503 : 200);
});

// ---------------------------------------------------------------------------------------------
// Words and numbers

const number = new Intl.NumberFormat("en");
const decimal = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });
const count = (value: number) => number.format(Math.round(value));

/** Dollars: cents from a cent up, two significant digits below it, so small costs still rank. */
export function dollars(value: number): string {
  if (value === 0) return "$0";
  if (value >= 0.01)
    return `$${new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)}`;
  return `$${new Intl.NumberFormat("en", { maximumSignificantDigits: 2 }).format(value)}`;
}

/** CPU time from milliseconds: `840 ms`, `12.4 s`, `3.2 min`. */
export function cpu(ms: number): string {
  if (ms < second) return `${count(ms)} ms`;
  if (ms < minute) return `${decimal.format(ms / second)} s`;
  return `${decimal.format(ms / minute)} min`;
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `Nov 30`, the same in every runtime: Intl's joining words differ between ICU builds. */
const dayLabel = (day: string) =>
  `${months[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}`;

/** `Nov 24 to Nov 30, 2026`, with the first year only when it differs. */
function spanText(from: string, to: string): string {
  const firstYear = from.slice(0, 4);
  const year = to.slice(0, 4);
  return `${dayLabel(from)}${firstYear === year ? "" : `, ${firstYear}`} to ${dayLabel(to)}, ${year}`;
}

const productNames: Readonly<Record<UsageProduct, string>> = {
  workers: "Workers",
  "durable-objects": "Durable Objects",
  kv: "KV",
};

/** What each price's quantity is called under its product's figure. */
const quantityNames: Readonly<Record<string, (value: number) => string>> = {
  "workers.requests": (value) => `${count(value)} requests`,
  "workers.cpu": (value) => `${cpu(value)} CPU`,
  "do.requests": (value) => `${count(value)} requests`,
  "do.duration": (value) => `${count(value)} GB-s`,
  "do.rows-read": (value) => `${count(value)} rows read`,
  "do.rows-written": (value) => `${count(value)} rows written`,
  "do.storage": (value) => `${decimal.format(value)} GB-month stored`,
  "kv.reads": (value) => `${count(value)} reads`,
  "kv.writes": (value) => `${count(value)} writes`,
  "kv.deletes": (value) => `${count(value)} deletes`,
  "kv.lists": (value) => `${count(value)} lists`,
};

// ---------------------------------------------------------------------------------------------
// Parts

type View = { readonly actorLabel: string; readonly admin: boolean };
type Configured = Extract<HostUsage, { readonly configured: true }>;

function rangeSwitch(path: string, current: UsageRange): string {
  const item = (range: UsageRange) =>
    `<a href="${path}${rangeQuery(range)}"${range === current ? ' aria-current="page"' : ""}>${range.label}</a>`;
  return segmented(ranges.map(item).join(""), { attrs: ` aria-label="Range"` });
}

function toolbar(path: string, range: UsageRange, usage: Configured | undefined): string {
  const { from, to } = usage ?? spanOf(Date.now(), range);
  return `<div class="usage-toolbar">${rangeSwitch(path, range)}<p class="usage-span">${escapeHtml(spanText(from, to))}</p></div>`;
}

function panel(id: string, title: string, hint: string, body: string): string {
  return uiPanel(
    panelBody(
      `${panelHead(`<h2 id="${id}">${title}</h2>${hint === "" ? "" : panelHint(hint)}`)}${body}`,
    ),
    { attrs: ` aria-labelledby="${id}"` },
  );
}

const crayon = crayonUnderline(
  ` src="/assets/crayon/underline-yellow.png" alt="" width="960" height="83" decoding="async"`,
);

const unavailableNote = callout(
  `${partIcons.alert}<p>Cloudflare didn’t answer. Reload the page in a moment.</p>`,
  { tone: "error", attrs: ` role="alert"` },
);

/** No token yet: what the page needs and who adds it. */
const notConfigured = empty(
  `<h2 id="usage-setup-title">Connect Cloudflare to see usage${crayon}</h2><p>Usage comes straight from your Cloudflare account once your operator adds a read-only analytics token with <code>bricole-operator deploy</code>.</p>`,
  { tag: "section", attrs: ` aria-labelledby="usage-setup-title"` },
);

function noUsage(range: UsageRange, line: string): string {
  return empty(
    `<h2 id="usage-empty-title">No usage in the last ${range.label}${crayon}</h2><p>${escapeHtml(line)}</p>`,
    { tag: "section", attrs: ` aria-labelledby="usage-empty-title"` },
  );
}

/**
 * Requests by day as bars, drawn by the server: one bar per day of the range. The SVG is a
 * picture of the table that follows it, so assistive technology reads the summary.
 */
function chart(days: readonly { readonly day: string; readonly requests: number }[]): string {
  const values = days.map((each) => each.requests);
  const peak = Math.max(0, ...values);
  const total = values.reduce((sum, each) => sum + each, 0);
  const peakAt = peak > 0 ? days[values.indexOf(peak)] : undefined;
  const summary =
    peakAt === undefined
      ? "No requests in this range."
      : `${count(total)} in all; the busiest day, ${dayLabel(peakAt.day)}, had ${count(peak)}.`;
  // Width 10 per day, a 2-unit gap between bars; height 100, scaled to the peak.
  const step = 10;
  const bars = days
    .map((each, index) => {
      const height = peak === 0 ? 0 : (each.requests / peak) * 100;
      if (height === 0) return "";
      return `<rect class="bar" x="${index * step + 1}" y="${100 - height}" width="${step - 2}" height="${height}"><title>${dayLabel(each.day)}: ${count(each.requests)}</title></rect>`;
    })
    .join("");
  const first = days[0];
  const last = days.at(-1);
  return `<figure class="usage-chart" aria-labelledby="chart-requests-title">
<figcaption><h3 id="chart-requests-title">Requests by day</h3><p class="usage-sub" id="chart-requests-summary">${escapeHtml(summary)}</p></figcaption>
<div class="chart-plot"><span class="chart-peak" aria-hidden="true">${count(peak)}</span><svg viewBox="0 0 ${days.length * step} 100" preserveAspectRatio="none" role="img" aria-labelledby="chart-requests-title chart-requests-summary" focusable="false"><line class="baseline" x1="0" y1="100" x2="${days.length * step}" y2="100"/>${bars}</svg></div>
<div class="chart-axis" aria-hidden="true"><span>${first === undefined ? "" : dayLabel(first.day)}</span><span>${last === undefined ? "" : dayLabel(last.day)}</span></div>
</figure>`;
}

/** The days with requests, newest first, as a table: the chart's text equivalent. */
function dayTable(days: readonly { readonly day: string; readonly requests: number }[]): string {
  const used = days.filter((each) => each.requests > 0).toReversed();
  if (used.length === 0) return "";
  const body = used
    .map(
      (each) =>
        `<tr><th scope="row"><time datetime="${each.day}">${dayLabel(each.day)}</time></th><td>${count(each.requests)}</td></tr>`,
    )
    .join("");
  return `<details class="usage-days"><summary>Every day with requests (${count(used.length)})</summary>
<div class="table-scroll" tabindex="0" role="region" aria-label="Requests by day"><table class="usage-table"><thead><tr><th scope="col">Day</th><th scope="col">Requests</th></tr></thead><tbody>${body}</tbody></table></div></details>`;
}

/** Each day of the span, oldest first, with its requests; a day Cloudflare did not list is zero. */
function everyDay(usage: Configured): { day: string; requests: number }[] {
  const byDay = new Map(usage.requestsByDay.map((each) => [each.day, each.requests]));
  const days = [];
  for (let at = Date.parse(usage.from); at <= Date.parse(usage.to); at += dayMs) {
    const day = dayAt(at);
    days.push({ day, requests: byDay.get(day) ?? 0 });
  }
  return days;
}

/** A tile per product, its cost and the quantities behind it, after the whole cost. */
function productTiles(usage: Configured): string {
  const tiles = (Object.keys(productNames) as UsageProduct[]).map((product) => {
    const rows = usage.prices.filter((row) => row.product === product);
    const usd = rows.reduce((sum, row) => sum + row.usd, 0);
    // Every quantity that was charged, in quantityNames' order, so a cost never sits over "None".
    const notes = Object.keys(quantityNames)
      .map((price) => rows.find((row) => row.price === price))
      .filter((row) => row !== undefined && row.quantity > 0)
      .map((row) => quantityNames[row!.price]!(row!.quantity));
    return stat(
      productNames[product],
      dollars(usd),
      notes.length === 0 ? "None" : notes.join(" · "),
    );
  });
  return stats(`${stat("Estimated cost", dollars(usage.usd))}${tiles.join("")}`);
}

const columns = ["Requests", "CPU time", "GB-s", "Rows read", "Rows written", "Cost"];
const figures = (use: ObjectUseFigures, usd: number) =>
  [
    count(use.requests),
    cpu(use.cpuMs),
    count(use.duration),
    count(use.rowsRead),
    count(use.rowsWritten),
    dollars(usd),
  ]
    .map((cell) => `<td>${cell}</td>`)
    .join("");

/** A name and the line under it, kept together so they wrap as one on a phone. */
const nameCell = (content: string) => `<span class="usage-name">${content}</span>`;

function artifactCell(row: Configured["artifacts"][number], range: UsageRange): string {
  const href = `/usage/artifacts/${row.artifact}${rangeQuery(range)}`;
  const name = row.title === null ? `<code>${row.artifact}</code>` : escapeHtml(row.title);
  return nameCell(`<a href="${href}">${name}</a>${row.deleted ? chip("Deleted") : ""}`);
}

const ran = (use: ObjectUseFigures) => Object.values(use).some((value) => value > 0);

/** Every artifact that ran, most expensive first, then what no artifact accounts for. */
function artifactsPanel(usage: Configured, range: UsageRange): string {
  const rows = usage.artifacts
    .filter((row) => ran(row.use))
    .map(
      (row) =>
        `<tr><th scope="row">${artifactCell(row, range)}</th>${figures(row.use, row.usd)}</tr>`,
    );
  if (usage.unmapped.objects > 0)
    rows.push(
      `<tr><th scope="row">${nameCell(`Other objects<span class="usage-sub">${count(usage.unmapped.objects)} ${usage.unmapped.objects === 1 ? "object" : "objects"}</span>`)}</th>${figures(usage.unmapped.use, usage.unmapped.usd)}</tr>`,
    );
  rows.push(
    `<tr><th scope="row">${nameCell(`The host itself<span class="usage-sub">sign-in, people and lists</span>`)}</th>${figures(usage.host.use, usage.host.usd)}</tr>`,
  );
  const head = columns.map((column) => `<th scope="col">${column}</th>`).join("");
  return panel(
    "usage-artifacts",
    "Artifacts",
    "Sorted by cost",
    `<div class="table-scroll usage-listed" tabindex="0" role="region" aria-label="Usage by artifact"><table class="usage-table"><thead><tr><th scope="col">Artifact</th>${head}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`,
  );
}

function usageDocument(
  view: View,
  title: string,
  frame: Pick<Parameters<typeof adminDocument>[0], "pageHead" | "back" | "body">,
): string {
  return adminDocument({
    section: "usage",
    actorLabel: view.actorLabel,
    admin: view.admin,
    title,
    components: [panelCss, calloutCss, statCss],
    css: [partsCss, css],
    ...frame,
  });
}

const used = (usage: Configured) =>
  usage.prices.some((row) => row.quantity > 0) || usage.artifacts.some((row) => ran(row.use));

// ---------------------------------------------------------------------------------------------
// Pages

export function renderUsage({
  view,
  range,
  usage,
}: {
  readonly view: View;
  readonly range: UsageRange;
  /** Without it, Cloudflare did not answer and the page says so. */
  readonly usage: HostUsage | undefined;
}): string {
  const head = {
    title: "Usage",
    titleId: "usage-title",
    lede: "What each artifact costs to run, from your Cloudflare account.",
  };
  const document = (body: string) => usageDocument(view, "Usage", { pageHead: head, body });
  if (usage === undefined)
    return document(`${toolbar("/usage", range, undefined)}\n${unavailableNote}`);
  if (!usage.configured) return document(notConfigured);
  const top = toolbar("/usage", range, usage);
  if (!used(usage))
    return document(
      `${top}\n${noUsage(range, "When people open artifacts or agents call them, their cost shows up here the next day. A longer range may show earlier use.")}`,
    );
  const days = everyDay(usage);
  return document(
    [
      top,
      panel(
        "usage-totals",
        "Totals",
        "",
        `${productTiles(usage)}\n<div class="usage-trend">${chart(days)}</div>\n${dayTable(days)}`,
      ),
      artifactsPanel(usage, range),
    ].join("\n"),
  );
}

export function renderArtifactUsage({
  view,
  range,
  id,
  usage,
}: {
  readonly view: View;
  readonly range: UsageRange;
  readonly id: ArtifactId;
  readonly usage: HostUsage | undefined;
}): string {
  const row = usage?.configured ? usage.artifacts.find((each) => each.artifact === id) : undefined;
  const title = row?.title ?? "Artifact";
  const head = {
    title,
    titleId: "usage-title",
    lede: `What ${row?.title ?? "this artifact"} cost to run over the last ${range.label}.`,
  };
  const back = { href: `/usage${rangeQuery(range)}`, to: "Usage" };
  const facts = `<p class="usage-facts"><code class="mono">${id}</code>${row?.deleted ? chip("Deleted") : `<a href="/a/${id}">Open the artifact</a>`}</p>`;
  const document = (main: string) =>
    usageDocument(view, `Usage · ${title}`, { pageHead: head, back, body: `${facts}\n${main}` });
  const path = `/usage/artifacts/${id}`;
  if (usage === undefined)
    return document(`${toolbar(path, range, undefined)}\n${unavailableNote}`);
  if (!usage.configured) return document(notConfigured);
  const bar = toolbar(path, range, usage);
  if (row === undefined || !ran(row.use))
    return document(
      `${bar}\n${noUsage(range, "When someone opens this artifact or an agent calls it, its cost shows up here the next day. A longer range may show earlier use.")}`,
    );
  const { use } = row;
  return document(
    `${bar}\n${panel(
      "usage-totals",
      "Totals",
      "",
      stats(
        [
          stat("Estimated cost", dollars(row.usd)),
          stat("Requests", count(use.requests)),
          stat("CPU time", cpu(use.cpuMs)),
          stat("GB-s", count(use.duration), "Memory held while it ran"),
          stat("Rows read", count(use.rowsRead)),
          stat("Rows written", count(use.rowsWritten)),
        ].join(""),
      ),
    )}`,
  );
}
