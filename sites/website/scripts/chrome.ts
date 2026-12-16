// A Chrome already on this machine, headless, driven over its DevTools protocol with Bun's own
// WebSocket, so the captures add no dependency. Each person gets a browser context, and a window,
// of their own, so each keeps their own cookies. A page loads URLs, waits for the shell or the
// app's frame to draw, evaluates script in either (shots.ts posts comments and ticks that way,
// with the page's own session), switches away from its tab and back, and captures.
import { existsSync } from "node:fs";
import { join } from "node:path";

type Message = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message: string };
  sessionId?: string;
};

export function findChrome(): string {
  const chrome = [
    process.env["CHROME"],
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    Bun.which("google-chrome"),
    Bun.which("chromium"),
  ].find((path): path is string => typeof path === "string" && existsSync(path));
  if (chrome === undefined)
    throw new Error("No Chrome found. Set CHROME to a Chrome or Chromium binary.");
  return chrome;
}

export class Browser {
  #next = 0;
  readonly #pending = new Map<
    number,
    { resolve: (m: Message) => void; reject: (e: Error) => void }
  >();
  readonly #listeners = new Set<(m: Message) => void>();

  private readonly process: Bun.Subprocess;
  private readonly socket: WebSocket;

  private constructor(process: Bun.Subprocess, socket: WebSocket) {
    this.process = process;
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.id !== undefined) {
        const waiting = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error !== undefined) waiting?.reject(new Error(message.error.message));
        else waiting?.resolve(message);
      } else for (const listener of this.#listeners) listener(message);
    });
  }

  /**
   * Starts Chrome with a throwaway profile in `profile`. The local host's certificate is
   * self-signed for localhost and every art-….localhost origin, so this browser accepts it; it
   * never loads anything but the local host.
   */
  static async launch(profile: string): Promise<Browser> {
    const process = Bun.spawn(
      [
        findChrome(),
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--ignore-certificate-errors",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        // One window per person: without these, Chrome hides the ones it thinks are covered, and
        // a hidden tab neither draws nor learns of a new revision.
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--blink-settings=preferredColorScheme=1",
        "about:blank",
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    const portFile = join(profile, "DevToolsActivePort");
    for (let waited = 0; !(await Bun.file(portFile).exists()); waited += 100) {
      if (waited > 20_000) throw new Error("Chrome did not open its DevTools port.");
      await Bun.sleep(100);
    }
    const [port, path] = (await Bun.file(portFile).text()).trim().split("\n");
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    return new Browser(process, socket);
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
  ): Promise<Record<string, unknown>> {
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve: (m) => resolve(m.result ?? {}), reject });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  /** The next event named `method` on `sessionId` that `match` accepts. */
  event(
    method: string,
    sessionId: string,
    match: (params: Record<string, unknown>) => boolean = () => true,
    timeout = 30_000,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#listeners.delete(listener);
        reject(new Error(`No ${method} within ${timeout} ms.`));
      }, timeout);
      const listener = (m: Message) => {
        if (m.method !== method || m.sessionId !== sessionId || !match(m.params ?? {})) return;
        clearTimeout(timer);
        this.#listeners.delete(listener);
        resolve(m.params ?? {});
      };
      this.#listeners.add(listener);
    });
  }

  listen(listener: (m: Message) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** A new tab in a context of its own, at `width`×`height` CSS pixels, drawn at 2x, light. */
  async page(width: number, height: number): Promise<Page> {
    const { browserContextId } = await this.send("Target.createBrowserContext");
    const { targetId } = await this.send("Target.createTarget", {
      url: "about:blank",
      browserContextId,
    });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const page = new Page(this, String(sessionId), String(browserContextId));
    await page.setUp(width, height);
    return page;
  }

  async close(): Promise<void> {
    await this.send("Browser.close").catch(() => undefined);
    this.socket.close();
    this.process.kill();
    await this.process.exited;
  }
}

export class Page {
  /** The art-… origin frames this page has attached, by their session, with their last URL. */
  readonly frames = new Map<string, string>();

  private readonly browser: Browser;
  private readonly session: string;
  private readonly context: string;

  constructor(browser: Browser, session: string, context: string) {
    this.browser = browser;
    this.session = session;
    this.context = context;
    browser.listen((m) => {
      if (m.sessionId !== this.session) return;
      const params = m.params ?? {};
      const info = params["targetInfo"] as { type?: string; url?: string } | undefined;
      if (m.method === "Target.attachedToTarget" && info?.type === "iframe")
        this.frames.set(String(params["sessionId"]), info.url ?? "");
      if (m.method === "Target.detachedFromTarget") this.frames.delete(String(params["sessionId"]));
    });
  }

  /** Puts a session cookie the host minted into this page's context, for `url`'s origin. */
  async setCookie(
    name: string,
    value: string,
    url: string,
    sameSite: "Lax" | "None",
  ): Promise<void> {
    await this.browser.send("Storage.setCookies", {
      browserContextId: this.context,
      cookies: [{ name, value, url, path: "/", secure: true, httpOnly: true, sameSite }],
    });
  }

  async setUp(width: number, height: number): Promise<void> {
    const send = (method: string, params: Record<string, unknown> = {}) =>
      this.browser.send(method, params, this.session);
    await send("Page.enable");
    await send("Runtime.enable");
    await this.resize(width, height, 2);
    await send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: "light" }],
    });
    // The app runs in a cross-origin frame, its own process: attaching to it is how this page
    // learns when the app has drawn.
    await send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
  }

  /**
   * A reader switching to another tab and back: a second tab opens in this person's window, which
   * hides this one, then closes, which shows it again and fires the page's own visibilitychange.
   */
  async switchAway(): Promise<void> {
    const { targetId } = await this.browser.send("Target.createTarget", {
      url: "about:blank",
      browserContextId: this.context,
    });
    await Bun.sleep(500);
    await this.browser.send("Target.closeTarget", { targetId });
    await this.browser.send("Page.bringToFront", {}, this.session);
  }

  async resize(width: number, height: number, deviceScaleFactor: number): Promise<void> {
    await this.browser.send(
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor, mobile: false },
      this.session,
    );
  }

  async goto(url: string): Promise<void> {
    // A URL that differs from the current one only in its hash would not load the page again.
    if (url.includes("#")) await this.goto("about:blank");
    this.frames.clear();
    const loaded = this.browser.event("Page.loadEventFired", this.session);
    const answer = await this.browser.send("Page.navigate", { url }, this.session);
    if (typeof answer["errorText"] === "string")
      throw new Error(`${url} did not load: ${answer["errorText"]}`);
    await loaded;
  }

  /** The value of `expression` in the page, or in the app's frame with `inFrame`. */
  async evaluate<T>(expression: string, inFrame = false): Promise<T> {
    const session = inFrame ? [...this.frames.keys()].at(-1) : this.session;
    if (session === undefined) throw new Error("The page has no app frame attached.");
    const answer = await this.browser.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      session,
    );
    if (answer["exceptionDetails"] !== undefined)
      throw new Error(`${expression} threw: ${JSON.stringify(answer["exceptionDetails"])}`);
    return (answer["result"] as { value: T }).value;
  }

  /** Waits until `expression` is truthy, in the page or in the app's frame. */
  async until(expression: string, what: string, inFrame = false, timeout = 30_000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const ok = await this.evaluate<boolean>(`Boolean(${expression})`, inFrame).catch(() => false);
      if (ok) return;
      await Bun.sleep(200);
    }
    throw new Error(`Gave up waiting for ${what}.`);
  }

  /** The whole page, or `clip` of it, as a PNG at the page's scale, once fonts have loaded. */
  async capture(clip?: { x: number; y: number; width: number; height: number }) {
    await this.evaluate("document.fonts.ready.then(() => true)");
    const metrics = await this.browser.send("Page.getLayoutMetrics", {}, this.session);
    const size = metrics["cssContentSize"] as { width: number; height: number };
    const { data } = await this.browser.send(
      "Page.captureScreenshot",
      {
        format: "png",
        captureBeyondViewport: clip === undefined,
        clip: { x: 0, y: 0, width: size.width, height: size.height, ...clip, scale: 1 },
      },
      this.session,
    );
    return Buffer.from(String(data), "base64");
  }
}
