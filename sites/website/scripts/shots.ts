// `bun run shots`: captures of the real product, with fictional data, for the landing page. It
// starts a local host of its own on a free port and a throwaway state folder (./host.ts), seeds it
// as a team's agents would (copies of the templates built and published with bricole publish, then
// filled through each app's own tools, and people commenting from their browser sessions), and
// captures the pages the host serves with a headless Chrome (./chrome.ts) at 1440×900 CSS pixels,
// drawn at 2x, in the light scheme. The images and shots.json, which records each image's page,
// viewport, scheme and date, land in scripts/captures/, outside public/ so the raw set is never
// served. branding/shots.md says what each one shows. The run ends by cutting the page's crops
// from them (./crop.ts); `bun run shots crop` does only that, with no host.
// Re-running reproduces the set with the same names and content; artifact IDs and times are new.
//
// One workaround, which only a local host needs: the shell (https://localhost:<port>) and an
// artifact's origin (https://art-<26>.localhost:<port>) are different sites to Chrome, so the
// artifact cookie, SameSite=Lax, set inside the shell's frame is dropped and the frame stops at
// "This view could not sign in". On a deployed host both are subdomains of one site and it holds.
// So this script spends the entry ticket itself, as README's curl walk-through does, and gives the
// cookie the host minted to Chrome as SameSite=None. Every page is still the host's own answer.
import { cp, mkdir, mkdtemp, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Browser, type Page } from "./chrome";
import { crop } from "./crop";
import { local, run, startHost, type Host } from "./host";
import * as seed from "./seed";

const site = join(import.meta.dir, "..");
const root = join(site, "../..");
const target = join(import.meta.dir, "captures");
// The run writes here and replaces the set only once every capture has succeeded.
const outDir = `${target}.${process.pid}.tmp`;
const viewport = { width: 1440, height: 900, deviceScaleFactor: 2 };

if (process.argv[2] === "crop") {
  await crop();
  process.exit(0);
}

type Json = Record<string, any>;

function fail(what: string, response: Response, body: unknown): never {
  throw new Error(`${what} answered ${response.status}: ${JSON.stringify(body)}`);
}

class Seeder {
  readonly host: Host;
  readonly work: string;
  private readonly operatorToken: string;

  constructor(host: Host, work: string, operatorToken: string) {
    this.host = host;
    this.work = work;
    this.operatorToken = operatorToken;
  }

  async admin(path: string, body: unknown): Promise<Json> {
    const response = await local(`${this.host.url}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.operatorToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) fail(path, response, answer);
    return answer;
  }

  async actor(definition: { label: string; hostRole: string }): Promise<string> {
    return (await this.admin("/admin/actors", definition))["actor"].id;
  }

  /** A new pat_ token for the actor; it stays in this process's memory and the children's env. */
  async token(actor: string): Promise<string> {
    return (await this.admin(`/admin/actors/${actor}/tokens`, {}))["token"];
  }

  async api(token: string, method: string, path: string, body?: unknown): Promise<Json> {
    const response = await local(`${this.host.url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) fail(`${method} ${path}`, response, answer);
    return answer;
  }

  grant(token: string, artifact: string, actor: string, role: string) {
    return this.api(token, "PUT", `/api/artifacts/${artifact}/grants/${actor}`, { role });
  }

  tool(token: string, artifact: string, name: string, args: unknown) {
    return this.api(token, "POST", `/a/${artifact}/tools/${name}`, args);
  }

  /**
   * A copy of templates/<name> in the run's folder, as an agent's own checkout would be. Its
   * node_modules links to the template's, and the folder above it to the repository's, so the
   * copy resolves its packages as the template does in place and the template is left untouched.
   */
  async template(name: string): Promise<string> {
    const dir = join(this.work, "templates", name);
    await mkdir(join(this.work, "templates"), { recursive: true });
    await symlink(join(root, "node_modules"), join(this.work, "node_modules")).catch(() => {});
    await cp(join(root, "templates", name), dir, {
      recursive: true,
      filter: (path) => !/\/(node_modules|dist)$/.test(path),
    });
    await symlink(join(root, "templates", name, "node_modules"), join(dir, "node_modules"));
    return dir;
  }

  /** `bricole rollback`: publishes `revision`'s manifest again as the next revision. */
  async rollback(dir: string, token: string, artifact: string, revision: number) {
    const out = await run(
      [
        "bun",
        "run",
        "bricole",
        "rollback",
        String(revision),
        "--artifact",
        artifact,
        "--json",
      ],
      dir,
      { BRICOLE_URL: this.host.url, BRICOLE_TOKEN: token, NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    );
    return (JSON.parse(out) as Json)["revision"] as number;
  }

  /** `bricole publish` from `dir`: a new artifact with `title`, or the next revision. */
  async push(
    dir: string,
    token: string,
    next: { title: string } | { artifact: string },
  ): Promise<{ artifact: string; revision: number }> {
    const flags = "title" in next ? ["--new", "--title", next.title] : ["--artifact", next.artifact];
    const out = await run(["bun", "run", "bricole", "publish", ...flags, "--json"], dir, {
      BRICOLE_URL: this.host.url,
      BRICOLE_TOKEN: token,
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
    });
    const answer = JSON.parse(out) as Json;
    return { artifact: answer["artifact"], revision: answer["revision"] };
  }
}

/** A person signed in through /auth/dev, with a browser tab of their own. */
class Person {
  private readonly seeder: Seeder;
  readonly page: Page;
  private readonly session: string;

  private constructor(seeder: Seeder, page: Page, session: string) {
    this.seeder = seeder;
    this.page = page;
    this.session = session;
  }

  static async signIn(seeder: Seeder, browser: Browser, actor: string): Promise<Person> {
    const { host } = seeder;
    const response = await local(`${host.url}/auth/dev?actor=${actor}&next=/`, {
      redirect: "manual",
    });
    const session = response.headers.getSetCookie()[0]?.split(";")[0];
    if (response.status !== 303 || session === undefined)
      throw new Error(`/auth/dev answered ${response.status}; is DEV_SIGNIN on?`);
    const page = await browser.page(viewport.width, viewport.height);
    const eq = session.indexOf("=");
    await page.setCookie(session.slice(0, eq), session.slice(eq + 1), host.url, "Lax");
    return new Person(seeder, page, session);
  }

  /** Spends an entry ticket for `artifact` and hands Chrome the artifact cookie (see the top). */
  private async enter(artifact: string): Promise<void> {
    const { host } = this.seeder;
    const entry = await local(`${host.url}/a/${artifact}/entry?path=%2F`, {
      headers: { cookie: this.session },
    });
    const ticket = /name="ticket" value="([^"]*)"/.exec(await entry.text())?.[1];
    if (ticket === undefined) throw new Error(`The entry for ${artifact} gave no ticket.`);
    const app = `https://${artifact.replace("art_", "art-")}.localhost:${host.port}`;
    const entered = await local(`${app}/__bricole/enter`, {
      method: "POST",
      redirect: "manual",
      headers: { Origin: host.url, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ticket, path: "/" }),
    });
    const cookie = entered.headers.getSetCookie()[0]?.split(";")[0];
    if (entered.status !== 303 || cookie === undefined)
      throw new Error(`The enter for ${artifact} answered ${entered.status}.`);
    const eq = cookie.indexOf("=");
    await this.page.setCookie(cookie.slice(0, eq), cookie.slice(eq + 1), app, "None");
  }

  /** Opens `path` on the host; for an artifact's page, waits until its app has drawn. */
  async open(path: string, artifact?: string, ready = "document.body.innerText.trim() !== ''") {
    if (artifact !== undefined) await this.enter(artifact);
    await this.page.goto(`${this.seeder.host.url}${path}`);
    if (artifact !== undefined)
      await this.page.until(
        `location.hostname.startsWith("art-") && document.readyState === "complete" && (${ready})`,
        `the app of ${artifact}`,
        true,
      );
    await this.page.until("document.readyState === 'complete'", path);
    await Bun.sleep(1500);
  }

  /** A host operation from the open shell page, as its own panel sends it: session and CSRF. */
  async post(method: string, path: string, body: unknown): Promise<Json> {
    return this.page.evaluate<Json>(`(async () => {
      const csrf = document.querySelector('meta[name="bricole-csrf"]').content;
      const response = await fetch(${JSON.stringify(path)}, {
        method: ${JSON.stringify(method)},
        headers: { "Content-Type": "application/json", "X-Bricole-CSRF": csrf },
        body: ${JSON.stringify(JSON.stringify(body))},
      });
      const answer = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(response.status + " " + JSON.stringify(answer));
      return answer;
    })()`);
  }

  comment(artifact: string, revision: number, target: Json, body: string) {
    return this.post("POST", `/api/artifacts/${artifact}/comments`, {
      revision,
      target,
      body,
      requestKey: crypto.randomUUID(),
    });
  }

  /** The text target a reader's selection of `exact` makes in the open app (SDK's anchor.ts). */
  async passage(exact: string): Promise<Json> {
    const found = await this.page.evaluate<Json | null>(
      `(() => {
        const exact = ${JSON.stringify(exact)};
        for (const el of document.querySelectorAll("[data-bricole-anchor]")) {
          const text = el.textContent;
          const at = text.indexOf(exact);
          if (at < 0) continue;
          return {
            path: "/",
            part: { element: el.getAttribute("data-bricole-anchor") },
            label: el.getAttribute("data-bricole-label"),
            text: {
              exact,
              prefix: text.slice(Math.max(0, at - 32), at),
              suffix: text.slice(at + exact.length, at + exact.length + 32),
            },
          };
        }
        return null;
      })()`,
      true,
    );
    if (found === null) throw new Error(`No passage reads "${exact}".`);
    return found;
  }
}

type Shot = {
  file: string;
  page: string;
  viewport: typeof viewport;
  scheme: "light";
  capturedAt: string;
};

const shots: Shot[] = [];

async function shot(person: Person, file: string): Promise<void> {
  const png = await person.page.capture();
  await Bun.write(join(outDir, file), png);
  const url = new URL(await person.page.evaluate<string>("location.href"));
  shots.push({
    file,
    page: url.pathname + url.search + url.hash,
    viewport,
    scheme: "light",
    capturedAt: new Date().toISOString().slice(0, 10),
  });
  console.log(`shots: ${file}  ${png.byteLength} bytes  ${url.pathname}${url.hash}`);
}

/**
 * The cover the home's cards draw for a server app: its page as the shell frames it, 1200×750,
 * as the board's and the starter's SKILL.md ask once the app holds its own data.
 */
async function coverOf(browser: Browser, seeder: Seeder, actor: string, artifact: string) {
  const person = await Person.signIn(seeder, browser, actor);
  await person.page.resize(1200, 900, 1);
  await person.open(`/a/${artifact}`, artifact, "document.querySelector('[data-bricole-entity]')");
  const top = await person.page.evaluate<number>(
    "document.querySelector('iframe').getBoundingClientRect().top",
  );
  await person.page.resize(1200, Math.ceil(top) + 750, 1);
  await Bun.sleep(1000);
  return person.page.capture({ x: 0, y: Math.ceil(top), width: 1200, height: 750 });
}

async function main(work: string, host: Host, operatorToken: string, browser: Browser) {
  const seeder = new Seeder(host, work, operatorToken);
  const ids = {
    maya: await seeder.actor(seed.people.maya),
    lena: await seeder.actor(seed.people.lena),
    jonas: await seeder.actor(seed.people.jonas),
    priya: await seeder.actor(seed.people.priya),
  };
  // People sign in from browsers; agents hold the tokens. A person with a token reads as an agent.
  const agent = async (definition: { label: string; hostRole: string }) => {
    const id = await seeder.actor(definition);
    return { id, token: await seeder.token(id) };
  };
  const chatgpt = await agent(seed.agents.chatgpt);
  const claude = await agent(seed.agents.claude);
  const cursor = await agent(seed.agents.cursor);
  const rollout = await agent(seed.agents.rollout);
  const mayaDraft = chatgpt.token;
  const mayaRevise = claude.token;
  const jonasToken = cursor.token;
  const agentToken = rollout.token;

  // These captures use the original Markdown renderer, which no longer ships with new projects.
  const briefDir = join(work, "brief");
  await run(["bun", "create", "bricole@0.1.4", "brief", "--template", "brief"], work);
  await run(["bun", "install", "--ignore-scripts"], briefDir);
  const writeBrief = async (n: 1 | 2 | 3 | 4) => {
    await Bun.write(join(briefDir, "brief.md"), seed.brief(n));
    await run(["bun", "run", "cover"], briefDir);
    await run(["bun", "run", "build"], briefDir);
  };
  await writeBrief(1);
  const { artifact: brief } = await seeder.push(briefDir, mayaDraft, { title: seed.briefTitle });
  await writeBrief(2);
  await seeder.push(briefDir, mayaDraft, { artifact: brief });
  await writeBrief(3);
  const { revision: briefSeen } = await seeder.push(briefDir, mayaDraft, { artifact: brief });
  await seeder.grant(mayaDraft, brief, ids.maya, "owner");
  await seeder.grant(mayaDraft, brief, claude.id, "editor");
  await seeder.grant(mayaDraft, brief, ids.lena, "contributor");
  await seeder.grant(mayaDraft, brief, ids.jonas, "contributor");
  await seeder.grant(mayaDraft, brief, ids.priya, "viewer");

  // The mockup: the template's layout and script, a refund screen in place of its sample.
  const mockupDir = await seeder.template("mockup");
  await Bun.write(join(mockupDir, "index.html"), seed.mockupHtml(seed.mockupSubmit.first));
  await run(["bun", "run", "cover"], mockupDir);
  await run(["bun", "run", "build"], mockupDir);
  const { artifact: mockup } = await seeder.push(mockupDir, mayaDraft, {
    title: seed.mockupTitle,
  });
  await seeder.grant(mayaDraft, mockup, ids.maya, "owner");
  await seeder.grant(mayaDraft, mockup, ids.priya, "contributor");
  await seeder.grant(mayaDraft, mockup, ids.jonas, "viewer");
  // A renamed button, published and then rolled back: Activity records the rollback.
  await Bun.write(join(mockupDir, "index.html"), seed.mockupHtml(seed.mockupSubmit.renamed));
  await run(["bun", "run", "build"], mockupDir);
  await seeder.push(mockupDir, mayaDraft, { artifact: mockup });
  const mockupSeen = await seeder.rollback(mockupDir, mayaDraft, mockup, 1);

  // The board: Jonas publishes it, the rollout agent fills it through upsert_items.
  const boardDir = await seeder.template("board");
  await run(["bun", "run", "build"], boardDir);
  const { artifact: board } = await seeder.push(boardDir, jonasToken, { title: seed.boardTitle });
  await seeder.grant(jonasToken, board, ids.jonas, "owner");
  await seeder.grant(jonasToken, board, ids.maya, "editor");
  await seeder.grant(jonasToken, board, ids.lena, "contributor");
  await seeder.grant(jonasToken, board, ids.priya, "contributor");
  await seeder.grant(jonasToken, board, rollout.id, "owner");
  await seeder.tool(agentToken, board, "upsert_items", {
    items: seed.rollout.map(({ owner, ...item }) => ({
      ...item,
      ...(owner === undefined ? {} : { owner: ids[owner] }),
    })),
  });

  // Partner CRM: the App starter, its todo list holding a partner pipeline.
  const crmDir = await seeder.template("starter");
  await run(["bun", "run", "build"], crmDir);
  const { artifact: crm } = await seeder.push(crmDir, jonasToken, { title: seed.crmTitle });
  await seeder.grant(jonasToken, crm, ids.jonas, "owner");
  await seeder.grant(jonasToken, crm, ids.maya, "editor");
  await seeder.grant(jonasToken, crm, ids.lena, "contributor");
  await seeder.tool(jonasToken, crm, "save_todos", {
    todos: seed.partners.map(({ key, title }) => ({ key, title })),
  });
  // Ticks happen on the page, so Jonas ticks from his browser, through the page's own route.
  const jonas = await Person.signIn(seeder, browser, ids.jonas);
  await jonas.open(`/a/${crm}`, crm, "document.querySelector('[data-bricole-entity]')");
  for (const { key } of seed.partners.filter((p) => p.done)) {
    const ok = await jonas.page.evaluate<boolean>(
      `fetch("api/todos/${key}/tick", { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ done: true }) }).then((r) => r.ok)`,
      true,
    );
    if (!ok) throw new Error(`Ticking ${key} was refused.`);
  }

  // The two server apps' covers, from their pages with this data, then their next revisions.
  await Bun.write(join(boardDir, "preview.png"), await coverOf(browser, seeder, ids.jonas, board));
  await run(["bun", "run", "build"], boardDir);
  const { revision: boardSeen } = await seeder.push(boardDir, jonasToken, { artifact: board });
  await Bun.write(
    join(crmDir, "public/preview.png"),
    await coverOf(browser, seeder, ids.jonas, crm),
  );
  await run(["bun", "run", "build"], crmDir);
  const { revision: crmSeen } = await seeder.push(crmDir, jonasToken, { artifact: crm });

  // People comment from their browsers: Lena on the brief's 10% passage, Jonas on a figure,
  // Lena on a board row and a CRM row, Priya on a control of the mockup.
  const lena = await Person.signIn(seeder, browser, ids.lena);
  await lena.open(`/a/${brief}`, brief);
  const question = await lena.comment(
    brief,
    briefSeen,
    await lena.passage(seed.discount.before),
    seed.thread.question,
  );
  await jonas.open(`/a/${brief}`, brief);
  await jonas.comment(
    brief,
    briefSeen,
    await jonas.passage("Annual plans are 46% of Team revenue"),
    seed.thread.second,
  );
  await lena.open(`/a/${board}`, board, "document.querySelector('[data-bricole-entity]')");
  await lena.comment(
    board,
    boardSeen,
    {
      path: "/",
      part: { entity: seed.boardComment.item },
      label: seed.rollout.find((item) => item.key === seed.boardComment.item)?.title,
    },
    seed.boardComment.body,
  );
  await lena.open(`/a/${crm}`, crm, "document.querySelector('[data-bricole-entity]')");
  await lena.comment(
    crm,
    crmSeen,
    {
      path: "/",
      part: { entity: seed.crmComment.key },
      label: seed.partners.find((p) => p.key === seed.crmComment.key)?.title,
    },
    seed.crmComment.body,
  );
  const priya = await Person.signIn(seeder, browser, ids.priya);
  await priya.open(`/a/${mockup}`, mockup);
  await priya.comment(
    mockup,
    mockupSeen,
    {
      path: "/",
      part: { element: `ui:id:${seed.mockupComment.id}` },
      label: seed.mockupComment.label,
    },
    seed.mockupComment.body,
  );

  // Captures. Maya's home first, then the brief at revision 3 with Lena's thread open.
  const maya = await Person.signIn(seeder, browser, ids.maya);
  await maya.open("/");
  await shot(maya, "home.png");
  await maya.open("/?view=list");
  await shot(maya, "home-list.png");
  await maya.open(`/a/${brief}#comments`, brief);
  await shot(maya, "brief-thread.png");

  // Revision 4 from the other token, while Maya's tab stays open on revision 3.
  await writeBrief(4);
  await seeder.push(briefDir, mayaRevise, { artifact: brief });
  const questionId = question["id"] ?? question["comment"]?.["id"];
  await seeder.api(mayaRevise, "POST", `/api/artifacts/${brief}/comments`, {
    revision: 4,
    inReplyTo: questionId,
    body: seed.thread.answer,
    requestKey: crypto.randomUUID(),
  });
  await seeder.api(mayaRevise, "PUT", `/api/artifacts/${brief}/comments/${questionId}/resolution`, {
    resolved: true,
    expected: 0,
    requestKey: crypto.randomUUID(),
  });
  // The panel asks the host for the head when its tab comes back into view: Maya looks at
  // another tab and comes back.
  await maya.page.switchAway();
  await maya.page.until("document.querySelector('.panel-revised')", "the revised notice");
  await Bun.sleep(1000);
  await shot(maya, "brief-revised.png");
  await maya.open(`/a/${brief}#comments`, brief);
  await shot(maya, "brief-resolved.png");
  await maya.open(`/a/${brief}#access`, brief);
  await shot(maya, "brief-access.png");
  await maya.open(`/a/${brief}/revisions`);
  await shot(maya, "brief-revisions.png");
  await maya.open(`/a/${brief}/activity`);
  await shot(maya, "brief-activity.png");

  const rows = "document.querySelector('[data-bricole-entity]')";
  await maya.open(`/a/${board}#comments`, board, rows);
  await shot(maya, "board-thread.png");
  await maya.open(`/a/${crm}#comments`, crm, rows);
  await shot(maya, "crm-thread.png");
  await maya.open(`/a/${crm}#connect`, crm, rows);
  await shot(maya, "crm-connect.png");
  await maya.open(`/a/${mockup}#comments`, mockup);
  await shot(maya, "mockup-thread.png");
  await maya.open(`/a/${mockup}/activity`);
  await shot(maya, "mockup-activity.png");
  await maya.open("/people");
  await shot(maya, "host-people.png");

  await Bun.write(join(outDir, "shots.json"), `${JSON.stringify(shots, null, 2)}\n`);
}

await mkdir(outDir, { recursive: true });
const work = await mkdtemp(join(tmpdir(), "bricole-shots-"));
const operatorToken = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
let stopHost: (() => Promise<boolean>) | undefined;
let browser: Browser | undefined;
let failed = false;
const cleanup = async () => {
  await browser?.close().catch(() => {});
  if (stopHost === undefined || (await stopHost()))
    await rm(work, { recursive: true, force: true });
  else console.error(`shots: the host's processes did not exit; its state is left in ${work}.`);
};
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => void cleanup().finally(() => process.exit(130)));
try {
  const host = await startHost(root, work, operatorToken, (stop) => {
    stopHost = stop;
  });
  console.log(`shots: a local host at ${host.url}, state in a throwaway folder.`);
  browser = await Browser.launch(join(work, "chrome"));
  await main(work, host, operatorToken, browser);
} catch (error) {
  failed = true;
  console.error(`shots: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await cleanup();
}
if (failed) {
  await rm(outDir, { recursive: true, force: true });
  process.exit(1);
}
await rm(target, { recursive: true, force: true });
await rename(outDir, target);
console.log(`shots: ${shots.length} images in scripts/captures/.`);
await crop();
