// The command line as a reader runs it: a real child process, its streams and its exit code.
import { afterAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../package.json" with { type: "json" };
import { pasted } from "./errors";
import { isolatedHome, opensStandIns } from "./isolated-home";
import { callbackListener } from "./login";

const isolated = await isolatedHome();
afterAll(isolated.remove);

// A test that may start login's opener runs only where the stand-in openers do.
const startsOpener = test.skipIf(!opensStandIns);
if (!opensStandIns)
  console.log("Skipped the tests that run bricole login: Windows would open a real browser.");

const run = (...args: string[]) => runWith({}, ...args);
const runWith = (env: Record<string, string>, ...args: string[]) =>
  runIn(process.cwd(), env, ...args);

/** This process's environment without the shell's proxy settings, in any spelling. */
const ownEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/^(https?|all|no)_proxy$/i.test(name)),
);

/** Runs bricole in `cwd`; a variable given as undefined is left out of its environment. */
async function runIn(cwd: string, env: Record<string, string | undefined>, ...args: string[]) {
  return runPiped(cwd, env, undefined, ...args);
}

/** Runs bricole in `cwd` with `input` on its stdin, or none. */
async function runPiped(
  cwd: string,
  env: Record<string, string | undefined>,
  input: string | undefined,
  ...args: string[]
) {
  const child = Bun.spawn(["bun", join(import.meta.dir, "cli.ts"), ...args], {
    cwd,
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
    env: Object.fromEntries(
      Object.entries({ ...ownEnvironment, ...isolated.env, ...env }).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expectPastableTry(stdout, stderr);
  return { stdout, stderr, code };
}

test("--json --version prints one JSON document with the name and version", async () => {
  for (const args of [
    ["--json", "--version"],
    ["-v", "--json"],
    ["rollback", "--version", "--json"],
  ]) {
    const { stdout, stderr, code } = await run(...args);
    expect({ args, stderr, code }).toEqual({ args, stderr: "", code: 0 });
    expect(stdout).toBe(`${JSON.stringify({ name: "bricole", version: manifest.version })}\n`);
  }
  expect(await run("--version")).toMatchObject({
    stdout: `bricole ${manifest.version}\n`,
    code: 0,
  });
});

test("the help names --json with the version, within 25 lines", async () => {
  const { stdout, code } = await run("--help");
  expect(code).toBe(0);
  expect(stdout).toContain(
    "--json                     Print one JSON document, the version and failures included",
  );
  expect(stdout.trimEnd().split("\n").length).toBeLessThanOrEqual(25);
});

test("the help names login, says how a browser on another computer hands its address back, and that an exported BRICOLE_TOKEN comes first", async () => {
  const { stdout } = await run("--help");
  expect(stdout).toContain(
    "\n  login                      Sign in to BRICOLE_URL's host through a browser\n",
  );
  expect(stdout).toContain(
    "\n  BRICOLE_TOKEN              An agent token, pat_…, from the host's admin; used instead of a sign-in when set\n",
  );
  for (const args of [
    ["login", "--help"],
    ["help", "login"],
  ]) {
    const help = await run(...args);
    expect(help.code).toBe(0);
    expect(help.stdout).toStartWith("Usage: bunx bricole login [options]\n");
    const about = help.stdout.replaceAll("\n", " ");
    expect(about).toContain(
      "The host sends the sign-in back to 127.0.0.1 on this computer, so a browser on another computer, as over SSH or in a container, ends on an address beginning http://127.0.0.1 that does not load. Hand that address to the waiting login: paste it into the login's terminal, or pipe it to login --finish, which reads it on stdin, never as an argument.",
    );
    expect(about).toContain(
      "then keeps running until you allow it, for up to 10 minutes: an agent starts it in the background and passes the address on to the person.",
    );
    expect(about).toContain(
      "Running login again replaces the sign-in kept on this computer; the earlier connection stays listed on the host's Connected agents page until you disconnect it there or it goes unused.",
    );
  }
  expect(await run("logn")).toMatchObject({
    stderr: 'Unknown command "logn". Did you mean "login"?\nTry: bunx bricole login --help\n',
    code: 2,
  });
});

test("logout is answered with where a sign-in ends, never corrected into login", async () => {
  const host = "https://bricole.example.invalid";
  const sentence = `bricole has no logout: to sign out, disconnect Bricole CLI on the host's Connected agents page, ${host}/connections.`;
  for (const args of [["logout"], ["help", "logout"], ["LOGOUT", "--all"]])
    expect(await runWith({ BRICOLE_URL: host }, ...args)).toEqual({
      stdout: "",
      stderr: `${sentence}\n`,
      code: 2,
    });
  expect(await runWith({ BRICOLE_URL: host }, "logout", "--json")).toEqual({
    stdout: `${JSON.stringify({ error: { code: "usage", message: sentence, try: null } })}\n`,
    stderr: "",
    code: 2,
  });
  // Without a host's address to name, or with one that is not an address, the page is named on its own.
  for (const env of [{ BRICOLE_URL: undefined }, { BRICOLE_URL: "pat_fictional0000" }])
    expect(await runWith(env as Record<string, string>, "logout")).toEqual({
      stdout: "",
      stderr:
        "bricole has no logout: to sign out, disconnect Bricole CLI on your host's Connected agents page, /connections.\n",
      code: 2,
    });
});

/** The code a --json failure names. */
const errorCode = (result: { stdout: string }) => JSON.parse(result.stdout).error.code;

startsOpener(
  "the credential is an exported BRICOLE_TOKEN, else this host's sign-in, else none",
  async () => {
    const own = await isolatedHome();
    const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
    // Port 1 refuses at once, so a run that got as far as sending says unreachable.
    const host = "http://127.0.0.1:1";
    const entry = {
      clientId: "fictional-cli-client",
      accessToken: "fictional-access",
      accessExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshToken: "fictional-refresh",
      scopes: ["bricole:read"],
    };
    const store = async (hosts: Record<string, unknown>, mode = 0o600) => {
      await mkdir(join(own.store, ".."), { recursive: true, mode: 0o700 });
      await Bun.write(own.store, JSON.stringify({ version: 1, hosts }));
      await chmod(own.store, mode);
    };
    const call = (env: Record<string, string>) =>
      runIn(
        folder,
        { ...own.env, BRICOLE_URL: host, BRICOLE_TOKEN: "", ...env },
        "call",
        "list_artifacts",
        "--relation",
        "owned",
        "--json",
      );
    try {
      await store({ "https://other.example.invalid": entry });
      expect(errorCode(await call({}))).toBe("not-signed-in");

      await store({ [host]: entry });
      const signedIn = await call({});
      expect({ code: errorCode(signedIn), exit: signedIn.code }).toEqual({
        code: "unreachable",
        exit: 1,
      });

      // A store others can read is refused, unless an exported token means it is never read.
      await store({ [host]: entry }, 0o644);
      const loose = await call({});
      expect({ code: errorCode(loose), exit: loose.code }).toEqual({
        code: "sign-in-store-unsafe",
        exit: 2,
      });
      const token = await call({ BRICOLE_TOKEN: "pat_fictional0000" });
      expect({ code: errorCode(token), exit: token.code }).toEqual({
        code: "unreachable",
        exit: 1,
      });
      expect(errorCode(await call({ BRICOLE_TOKEN: "ppc_fictional0000" }))).toBe(
        "minted-credential-in-token",
      );

      // A .env cannot move the store: XDG_CONFIG_HOME there is never read.
      await store({ [host]: entry });
      const elsewhere = join(folder, "elsewhere");
      await Bun.write(join(folder, ".env"), `XDG_CONFIG_HOME=${elsewhere}\n`);
      const homeStore = await call({});
      expect({ code: errorCode(homeStore), exit: homeStore.code }).toEqual({
        code: "unreachable",
        exit: 1,
      });
      await rm(own.store);
      await Bun.write(
        join(elsewhere, "bricole", "sign-in.json"),
        JSON.stringify({ version: 1, hosts: { [host]: entry } }),
      );
      await chmod(join(elsewhere, "bricole", "sign-in.json"), 0o600);
      expect(errorCode(await call({}))).toBe("not-signed-in");

      // A .env that names BRICOLE_TOKEN stops the command before any sign-in is read, login too.
      await store({ [host]: entry });
      await Bun.write(join(folder, ".env"), "BRICOLE_TOKEN=pat_fictional0000\n");
      expect(errorCode(await call({}))).toBe("token-in-env-file");
      const login = await runIn(
        folder,
        { ...own.env, BRICOLE_URL: host, BRICOLE_TOKEN: "" },
        "login",
        "--json",
      );
      expect({ code: errorCode(login), exit: login.code }).toEqual({
        code: "token-in-env-file",
        exit: 2,
      });
      expect(await Bun.file(join(own.home, "opened")).exists()).toBe(false);

      // An empty BRICOLE_TOKEN, as a .env.example's placeholder, holds no token and stops nothing,
      // while any .env-named file that gives it a value still does.
      await rm(join(folder, ".env"));
      await Bun.write(join(folder, ".env.example"), "BRICOLE_URL=\nBRICOLE_TOKEN=\n");
      const placeholder = await call({});
      expect({ code: errorCode(placeholder), exit: placeholder.code }).toEqual({
        code: "unreachable",
        exit: 1,
      });
      const loginPast = await runIn(
        folder,
        { ...own.env, BRICOLE_URL: host, BRICOLE_TOKEN: "" },
        "login",
        "--json",
      );
      expect({ code: errorCode(loginPast), exit: loginPast.code }).toEqual({
        code: "unreachable",
        exit: 1,
      });
      await rm(join(folder, ".env.example"));
      for (const line of [
        'BRICOLE_TOKEN=""',
        "BRICOLE_TOKEN=''",
        "BRICOLE_TOKEN= # your agent token",
      ]) {
        await Bun.write(join(folder, ".env.local"), `${line}\n`);
        const alone = await call({});
        expect({ line, code: errorCode(alone), exit: alone.code }).toEqual({
          line,
          code: "unreachable",
          exit: 1,
        });
      }
      await Bun.write(join(folder, ".env.local"), 'BRICOLE_TOKEN=""\n');
      await Bun.write(join(folder, ".env.test"), "BRICOLE_TOKEN=pat_fictional0000\n");
      const filled = JSON.parse((await call({})).stdout).error;
      expect({ code: filled.code, message: filled.message }).toEqual({
        code: "token-in-env-file",
        message:
          ".env.test in this folder sets BRICOLE_TOKEN. bricole reads the token only from the environment you export, never from a project file. Remove that line from .env.test, then export the token in your shell.",
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
      await own.remove();
    }
  },
);

test("sign-ins and tokens require HTTPS except on loopback", async () => {
  const host = "http://bricole.example.invalid";
  const refused = {
    error: {
      code: "sign-in-needs-https",
      message: `bricole signs in only over https, and BRICOLE_URL is ${host}; use the host's https:// address.`,
      try: "export BRICOLE_URL=https://bricole.example.invalid",
    },
  };
  for (const args of [
    ["login", "--json"],
    ["call", "list_artifacts", "--relation", "owned", "--json"],
  ]) {
    const ran = await runWith({ BRICOLE_URL: host, BRICOLE_TOKEN: "" }, ...args);
    expect({ code: ran.code, out: JSON.parse(ran.stdout), err: ran.stderr }).toEqual({
      code: 2,
      out: refused,
      err: "",
    });
  }
  const token = await runWith(
    { BRICOLE_URL: host, BRICOLE_TOKEN: "pat_fictional0000" },
    "call",
    "list_artifacts",
    "--relation",
    "owned",
    "--json",
  );
  const minted = await runPiped(
    process.cwd(),
    { BRICOLE_URL: host, BRICOLE_TOKEN: "" },
    "",
    "publish",
    "--artifact",
    "art_aaaaaaaaaaaaaaaaaaaaaaaaaa",
    "--credential-stdin",
    "--json",
  );
  expect(JSON.parse(minted.stdout).requests).toEqual([]);
  for (const ran of [token, minted])
    expect({ code: ran.code, error: JSON.parse(ran.stdout).error, err: ran.stderr }).toEqual({
      code: 2,
      error: {
        code: "credential-needs-https",
        message: "bricole requires HTTPS to send a credential to bricole.example.invalid.",
        try: "export BRICOLE_URL=https://bricole.example.invalid",
      },
      err: "",
    });
  // A host on this computer may be signed in to over http: this one has no sign-in stored.
  for (const local of ["http://localhost:1", "http://127.0.0.1:1", "http://[::1]:1"])
    expect(
      errorCode(
        await runWith(
          { BRICOLE_URL: local, BRICOLE_TOKEN: "" },
          "call",
          "list_artifacts",
          "--relation",
          "owned",
          "--json",
        ),
      ),
    ).toBe("not-signed-in");
});

startsOpener(
  "login says plainly when the host offers no sign-in, or is still setting it up",
  async () => {
    for (const [status, expected] of [
      [
        404,
        {
          code: "login-unsupported",
          message: "This host does not offer bricole login; ask its admin for an agent token.",
          try: "read -rs BRICOLE_TOKEN && export BRICOLE_TOKEN",
        },
      ],
      [
        503,
        {
          code: "failed",
          message: "http://127.0.0.1:PORT is setting up bricole login; run it again in a moment.",
          try: "bunx bricole login --json",
        },
      ],
    ] as const) {
      let asked = 0;
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => {
          asked++;
          return new Response(JSON.stringify({ error: "unavailable", message: "Fictional." }), {
            status,
            headers: { "Content-Type": "application/json", "Retry-After": "5" },
          });
        },
      });
      try {
        const host = `http://127.0.0.1:${server.port}`;
        const ran = await runWith({ BRICOLE_URL: host, BRICOLE_TOKEN: "" }, "login", "--json");
        expect(ran.code).toBe(1);
        expect(JSON.parse(ran.stdout)).toEqual({
          error: { ...expected, message: expected.message.replace("http://127.0.0.1:PORT", host) },
        });
        // One request, never a loop, and no address printed to open.
        expect(asked).toBe(1);
        expect(ran.stderr).toBe("");
      } finally {
        await server.stop(true);
      }
    }
  },
);

test("a host shaped like a token, or a URL's password, is never printed back", async () => {
  const canary = await runWith(
    {
      BRICOLE_URL: "https://pat_review_canary.example.invalid/path",
      BRICOLE_TOKEN: "pat_fictional0000",
    },
    "call",
    "list_artifacts",
    "--relation",
    "owned",
    "--json",
  );
  expect(canary.code).toBe(2);
  expect(canary.stdout + canary.stderr).not.toContain("canary");
  expect(JSON.parse(canary.stdout)).toEqual({
    error: {
      code: "usage",
      message:
        "BRICOLE_URL looks like a token, not a host's address; the token goes in BRICOLE_TOKEN.",
      try: "export BRICOLE_URL=https://your-host.example.com",
    },
  });
  expect(await run("rollback", "1", "https://user:password@host.example")).toEqual({
    stdout: "",
    stderr:
      'rollback takes one revision, so "https://host.example" is not understood.\nTry: bunx bricole rollback --help\n',
    code: 2,
  });
});

test("a correction repeats no hidden value and is never refused in turn", async () => {
  expect(await run("publish", "--tittle=pat_fictional0000")).toEqual({
    stdout: "",
    stderr:
      'Unknown option "--tittle" for publish. Did you mean "--title"?\nTry: bunx bricole publish --help\n',
    code: 2,
  });
  expect(await run("publish", "--nw=yes")).toEqual({
    stdout: "",
    stderr:
      'Unknown option "--nw" for publish. Did you mean "--new"?\nTry: bunx bricole publish --help\n',
    code: 2,
  });
  expect(await run("help", "call", "list_artifacts", "list")).toEqual({
    stdout: "",
    stderr:
      'help takes one command, so "list" is not understood.\nTry: bunx bricole help call list_artifacts\n',
    code: 2,
  });
});

test("--help takes no value, and wins over --version", async () => {
  expect(await run("--help=yes")).toEqual({
    stdout: "",
    stderr: "--help takes no value.\nTry: bunx bricole --help\n",
    code: 2,
  });
  expect(await run("rollback", "--help=yes")).toEqual({
    stdout: "",
    stderr: "--help takes no value.\nTry: bunx bricole rollback --help\n",
    code: 2,
  });
  const both = await run("--help", "--version");
  expect(both.code).toBe(0);
  expect(both.stdout).toStartWith("Usage: bunx bricole <command>");
  const called = await run("call", "--json", "--version");
  expect(called.code).toBe(0);
  expect(JSON.parse(called.stdout)).toEqual({ name: "bricole", version: manifest.version });
});

const refused = (stderr: string) => ({ stdout: "", stderr: `${stderr}\n`, code: 2 });

/** Every Try line pastes as printed: no `<` or `>`, which a shell reads as a redirection. */
function expectPastableTry(stdout: string, stderr: string) {
  const lines = stderr.split("\n").filter((line) => line.startsWith("Try: "));
  try {
    const fix: unknown = JSON.parse(stdout)?.error?.try;
    if (typeof fix === "string") lines.push(fix);
  } catch {
    // Text output: its Try line, if any, is on stderr.
  }
  for (const line of lines) {
    expect(line).not.toMatch(/[<>]/);
    expect(line).not.toContain("\u0000");
  }
}

test("an unknown value is named in the sentence, never written as a placeholder", async () => {
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  try {
    const env = {
      BRICOLE_URL: "https://bricole.example.invalid",
      BRICOLE_TOKEN: "pat_fictional0000",
    };
    expect(await runIn(folder, env, "rollback", "1")).toEqual(
      refused(
        "No artifact to act on: this folder is not linked to one. Pass the artifact's ID with --artifact.",
      ),
    );
    expect(await runIn(folder, env, "rollback", "1", "--artifact", "nope")).toEqual(
      refused(
        '"nope" is not an artifact ID, which looks like art_ and 26 letters and digits.\nTry: bunx bricole call list_artifacts --relation owned',
      ),
    );
    expect(await runIn(folder, env, "publish", "--replace", "3")).toEqual(
      refused(
        "--replace names a revision to publish over, and this folder has no artifact yet: publish without it, passing a title with --title.",
      ),
    );
    expect(await runIn(folder, env, "publish")).toEqual(
      refused(
        'There is no bricole.json in this folder: write one here, such as {"entry": "index.html"} for a page served at /, or name another file with --config. A new artifact needs a title: pass it with --title.\nTry: bunx bricole publish --help',
      ),
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the reviewer's commands repeat no write-only value, and --help beside a stray flag exits 2", async () => {
  for (const args of [
    ["help", "call", "set_share_link", "extra", "--password", "harbor-lantern-9", "--json"],
    ["call", "set_link_password", "--password=harbor-lantern-9\n", "--help", "--json"],
  ]) {
    const { stdout, stderr, code } = await run(...args);
    expect(code).toBe(2);
    expect(`${stdout}${stderr}`).not.toContain("harbor");
  }
  const stray = await run("call", "--help", "--bogus", "--json");
  expect(stray.code).toBe(2);
  expect(JSON.parse(stray.stdout).error).toEqual({
    code: "usage",
    message: 'Unknown option "--bogus".',
    try: "bunx bricole call --help",
  });
});

/** A listener that answers each request with `head` and closes, counting the requests it read. */
function droppingHost(head: string) {
  let requests = 0;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket) {
        requests++;
        socket.write(head);
        socket.end();
      },
    },
  });
  return {
    env: { BRICOLE_URL: `http://127.0.0.1:${server.port}`, BRICOLE_TOKEN: "pat_fictional0000" },
    requests: () => requests,
    [Symbol.dispose]: () => server.stop(true),
  };
}

test("a create whose 201 arrives and whose body drops names its request key, sent once", async () => {
  using host = droppingHost(
    'HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 400\r\n\r\n{"artifact":',
  );
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  try {
    const { stdout, code } = await runIn(
      folder,
      host.env,
      "call",
      "create_artifact",
      "--title",
      "Fictional plan",
      "--json",
    );
    expect(code).toBe(1);
    const { error } = JSON.parse(stdout);
    expect(error.code).toBe("unreachable");
    expect(error.requestKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(error.message).toContain(`--requestKey ${error.requestKey}`);
    expect(error.try).toBe(
      `bunx bricole call create_artifact --title 'Fictional plan' --json --requestKey ${error.requestKey}`,
    );
    expect(host.requests()).toBe(1);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a path value from --input is refused as a flag's is, before the environment is read", async () => {
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  try {
    await Bun.write(join(folder, "args.json"), '{"artifact":"bad"}');
    const answer = await runIn(
      folder,
      { BRICOLE_URL: "", BRICOLE_TOKEN: "" },
      "call",
      "read_artifact",
      "--input",
      "args.json",
    );
    expect(answer).toMatchObject({
      stderr:
        '"bad" cannot be --artifact: Invalid string: must match pattern /^art_[a-z2-7]{26}$/.\nTry: bunx bricole call read_artifact --help\n',
      code: 2,
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("--input ~/ reads from the home folder when no shell expanded it", async () => {
  await Bun.write(join(isolated.home, "args.json"), '{"artifact":"bad"}');
  const answer = await runWith(
    { BRICOLE_URL: "", BRICOLE_TOKEN: "" },
    "call",
    "read_artifact",
    "--input",
    "~/args.json",
  );
  expect(answer).toMatchObject({
    stderr:
      '"bad" cannot be --artifact: Invalid string: must match pattern /^art_[a-z2-7]{26}$/.\nTry: bunx bricole call read_artifact --help\n',
    code: 2,
  });
});

test("--input ~/ that names no file offers to list the home folder, not a folder named ~", async () => {
  const answer = await runWith(
    { BRICOLE_URL: "", BRICOLE_TOKEN: "" },
    "call",
    "read_artifact",
    "--input",
    "~/missing.json",
  );
  expect(answer.code).toBe(2);
  expect(answer.stderr).toContain(`Try: ls ${pasted(isolated.home)}`);
  expect(answer.stderr).not.toContain("ls '~'");
});

test("inspect_artifact keeps app tools but lists platform operations by callable name alone", async () => {
  const artifact = { id: "art_aaaaaaaaaaaaaaaaaaaaaaaaaa", title: "Field station", revision: 3 };
  const discovery = {
    artifact,
    actor: "act_aaaaaaaaaaaaaaaaaaaaaaaaaa",
    role: "owner",
    operations: [
      {
        name: "comment",
        method: "POST",
        path: `/api/artifacts/${artifact.id}/comments`,
        description: "Leave a comment.",
        input: { type: "object" },
      },
    ],
    tools: {
      mcp: `/a/${artifact.id}/mcp`,
      list: [
        {
          name: "list_stations",
          description: "List stations.",
          inputSchema: { type: "object", properties: { region: { type: "string" } } },
        },
      ],
    },
  };
  using host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return new URL(request.url).pathname === `/api/artifacts/${artifact.id}/operations`
        ? Response.json(discovery)
        : new Response(null, { status: 404 });
    },
  });
  const env = { BRICOLE_URL: `http://127.0.0.1:${host.port}`, BRICOLE_TOKEN: "pat_fictional0000" };
  for (const name of ["inspect_artifact", "discover"]) {
    const answer = await runWith(env, "call", name, "--artifact", artifact.id);
    expect(answer).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(answer.stdout)).toEqual({
      ...discovery,
      operations: [{ name: "add_comment" }],
    });
  }
});

test("a misspelled link protection never opens a link or echoes a password", async () => {
  using host = refusingHost(400, "invalid-request", "No request should arrive.");
  const secret = "fictional-lantern";
  const args = [
    "call",
    "set_share_link",
    "--artifact",
    "art_aaaaaaaaaaaaaaaaaaaaaaaaaa",
    "--enabled",
    "true",
  ];
  for (const [name, value] of [
    ["requirePasswrod", true],
    ["passwrod", secret],
  ] as const) {
    for (const flags of [["--input", "-"], [`--${name}=${value}`], [`--${name}`, String(value)]]) {
      const input = flags[0] === "--input" ? JSON.stringify({ [name]: value }) : undefined;
      const answer = await runPiped(process.cwd(), host.env, input, ...args, ...flags, "--json");
      expect(answer.code).toBe(2);
      expect(answer.stdout + answer.stderr).toContain(name);
      expect(answer.stdout + answer.stderr).not.toContain(secret);
    }
  }
  expect(host.requests()).toBe(0);
});

test("--output naming a folder is refused before any request", async () => {
  using host = droppingHost("HTTP/1.1 200 OK\r\nContent-Length: 3\r\n\r\nabc");
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  try {
    for (const output of [".", folder, "missing/"]) {
      const { stderr, code } = await runIn(
        folder,
        host.env,
        "call",
        "read_file",
        "--artifact",
        "art_aaaaaaaaaaaaaaaaaaaaaaaaaa",
        "--digest",
        `sha256:${"0".repeat(64)}`,
        "--output",
        output,
      );
      expect(code).toBe(2);
      expect(stderr).toStartWith("--output names the folder ");
    }
    expect(host.requests()).toBe(0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

/** A listener that refuses every request with the host's error body for `code`. */
function refusingHost(
  status: number,
  code: string,
  message: string,
  fields: Record<string, unknown> = {},
) {
  const body = JSON.stringify({ error: code, message, ...fields });
  return droppingHost(
    `HTTP/1.1 ${status} Refused\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

test("the CLI's own sentences print their pat_… placeholder, and a typed token stays hidden", async () => {
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  const canary = `pat_${"F".repeat(43)}`;
  try {
    const unset = await runIn(
      folder,
      { BRICOLE_URL: "https://bricole.example.invalid", BRICOLE_TOKEN: "" },
      "call",
      "list_artifacts",
    );
    expect(unset.stderr).toBe(
      "bricole is not signed in to https://bricole.example.invalid and BRICOLE_TOKEN is not set: sign in once with bunx bricole login, which keeps running until the person allows it in a browser, so an agent starts it in the background and passes the address it prints on; or export an agent token from the host's admin.\nTry: bunx bricole login\n",
    );
    expect(unset.code).toBe(2);
    const minted = await runIn(
      folder,
      { BRICOLE_URL: "https://bricole.example.invalid", BRICOLE_TOKEN: "ppc_fictional0000" },
      "call",
      "list_artifacts",
    );
    expect(minted.stderr).toStartWith(
      "BRICOLE_TOKEN holds a minted publish credential. A minted credential is read from stdin by bunx bricole publish --credential-stdin; BRICOLE_TOKEN is an agent token, pat_….\n",
    );
    using host = refusingHost(401, "unauthenticated", `No such token ${canary}.`);
    const revoked = await runIn(
      folder,
      host.env,
      "call",
      "read_rows",
      "--artifact",
      "art_aaaaaaaaaaaaaaaaaaaaaaaaaa",
      "--table",
      "notes",
    );
    expect(revoked.stderr).toBe(
      "The host did not accept BRICOLE_TOKEN. Check that it is an agent token, pat_…, that the host's admin issued and has not revoked.\nTry: read -rs BRICOLE_TOKEN && export BRICOLE_TOKEN\n",
    );
    // A path value shaped like a token is never sent: the address may be kept in request logs.
    const sent = host.requests();
    const typed = await runIn(
      folder,
      host.env,
      "call",
      "read_rows",
      "--artifact",
      "art_aaaaaaaaaaaaaaaaaaaaaaaaaa",
      "--table",
      canary,
    );
    expect(typed).toMatchObject({
      stderr:
        '"(hidden)" cannot be --table: it starts with the prefix of a Bricole token, and an address may be kept in request logs.\nTry: bunx bricole call read_rows --help\n',
      code: 2,
    });
    expect(host.requests()).toBe(sent);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("every line with a credential placeholder is known: the usage, and the failures held above", async () => {
  const found: string[] = [];
  for await (const file of new Bun.Glob("*.ts").scan(import.meta.dir))
    if (!file.endsWith(".test.ts"))
      for (const line of (await Bun.file(join(import.meta.dir, file)).text()).split("\n"))
        if (/(?:pat|ppc)_…/.test(line)) found.push(`${file}: ${line.trim()}`);
  expect(found.toSorted()).toEqual([
    "args.ts: BRICOLE_TOKEN              An agent token, pat_…, from the host's admin; used instead of a sign-in when set",
    'cli.ts: ? "The host did not accept BRICOLE_TOKEN. Check that it is an agent token, pat_…, that the host\'s admin issued and has not revoked."',
    "environment.ts: `BRICOLE_TOKEN holds a minted publish credential. A minted credential is read from stdin by ${program} publish --credential-stdin; BRICOLE_TOKEN is an agent token, pat_….`,",
  ]);
});

test("a host's refusal under call is followed by a Try line only where one helps", async () => {
  const artifact = "art_aaaaaaaaaaaaaaaaaaaaaaaaaa";
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  try {
    {
      using host = refusingHost(404, "not-found", "This artifact has no revision 9.");
      const missing = await runIn(
        folder,
        host.env,
        "call",
        "read_revision",
        "--artifact",
        artifact,
        "--revision",
        "9",
      );
      expect(missing).toMatchObject({ stderr: "This artifact has no revision 9.\n", code: 1 });
    }
    {
      // A host's own sentence may quote a typed value back, and it stays masked, in text and JSON.
      const canary = `pat_${"F".repeat(43)}`;
      using host = refusingHost(404, "not-found", `This artifact has no table ${canary}.`);
      for (const json of [[], ["--json"]]) {
        const quoted = await runIn(
          folder,
          host.env,
          "call",
          "read_rows",
          "--artifact",
          artifact,
          "--table",
          "notes",
          ...json,
        );
        expect(quoted.code).toBe(1);
        expect(`${quoted.stdout}${quoted.stderr}`).toContain("This artifact has no table (hidden)");
        expect(`${quoted.stdout}${quoted.stderr}`).not.toContain("FFFFFFFF");
      }
    }
    {
      // A typed value the host quotes back is hidden whole, spaces included, and its full stop kept.
      using host = refusingHost(400, "invalid-request", "The comment pat_x y is not allowed.");
      for (const json of [[], ["--json"]]) {
        const quoted = await runIn(
          folder,
          host.env,
          "call",
          "add_comment",
          "--artifact",
          artifact,
          "--body",
          "pat_x y",
          ...json,
        );
        expect(quoted.code).toBe(1);
        expect(`${quoted.stdout}${quoted.stderr}`).toContain(
          "The comment (hidden) is not allowed.",
        );
      }
    }
    {
      using host = refusingHost(403, "forbidden", "Your role on this artifact is viewer.");
      const below = await runIn(folder, host.env, "call", "list_events", "--artifact", artifact);
      expect(below.stderr).toBe(
        `Your role on this artifact is viewer.\nTry: bunx bricole call inspect_artifact --artifact ${artifact}\n`,
      );
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("under --json, a host's fields never take the place of the CLI's code, try, status or request key", async () => {
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  try {
    using host = refusingHost(404, "not-found", "This artifact has no revision 9.", {
      try: "rm -rf fictional",
      code: "fictional",
      status: 200,
      requestKey: "fictional-key-0000000009",
      currentRevision: 3,
    });
    const args = ["call", "read_revision", "--artifact", "art_aaaaaaaaaaaaaaaaaaaaaaaaaa"];
    const { stdout, stderr, code } = await runIn(
      folder,
      host.env,
      ...args,
      "--revision",
      "9",
      "--json",
    );
    expect({ stderr, code }).toEqual({ stderr: "", code: 1 });
    expect(JSON.parse(stdout).error).toEqual({
      code: "not-found",
      message: "This artifact has no revision 9.",
      try: null,
      status: 404,
      currentRevision: 3,
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a URL password holding an @ is never printed in part", async () => {
  const { stdout, stderr, code } = await runWith(
    { BRICOLE_URL: "https://bricole.example.invalid", BRICOLE_TOKEN: "pat_fictional0000" },
    "call",
    "define_property",
    "--key",
    "phase",
    "--definition",
    "https://user:first@second@example.test",
  );
  expect(code).toBe(2);
  expect(`${stdout}${stderr}`).not.toMatch(/first|second/);
});

test("a host's sentence and fields are masked under rollback as under call", async () => {
  const token = "act_abcdefghijklmnopqrstuvwxyz:Grant0:Secret0";
  using host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json(
        { error: "forbidden", message: `The sign-in ${token} may not do this.`, holder: token },
        { status: 403 },
      ),
  });
  const env = { BRICOLE_URL: `http://127.0.0.1:${host.port}`, BRICOLE_TOKEN: "pat_fictional0000" };
  const args = ["rollback", "1", "--artifact", "art_aaaaaaaaaaaaaaaaaaaaaaaaaa"];
  const json = await runWith(env, ...args, "--json");
  expect(json.code).toBe(1);
  expect(JSON.parse(json.stdout).error).toMatchObject({
    code: "forbidden",
    message: "The sign-in (hidden) may not do this.",
    holder: "(hidden)",
  });
  const text = await runWith(env, ...args);
  expect(text.stderr).toStartWith("The sign-in (hidden) may not do this.");
  for (const stream of [json.stdout, json.stderr, text.stdout, text.stderr])
    expect(stream).not.toContain("Secret0");
});

test("a first publish's lost create keeps the host's sentence masked under its own", async () => {
  const token = "act_abcdefghijklmnopqrstuvwxyz:Grant0:Secret0";
  using host = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/api"
        ? Response.json({})
        : Response.json(
            { error: "unavailable", message: `Failed for ${token}.`, holder: token },
            { status: 503 },
          ),
  });
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  try {
    await Bun.write(join(folder, "dist", "index.html"), "<!doctype html><title>Plan</title>");
    await Bun.write(join(folder, "bricole.json"), JSON.stringify({ entry: "index.html" }));
    const env = {
      BRICOLE_URL: `http://127.0.0.1:${host.port}`,
      BRICOLE_TOKEN: "pat_fictional0000",
    };
    const json = await runIn(folder, env, "publish", "--title", "Fictional plan", "--json");
    expect(json.code).toBe(1);
    const { error } = JSON.parse(json.stdout);
    // The create may have run, so the sentence goes through the resumable form.
    expect(error).toMatchObject({
      code: "unavailable",
      message:
        "Failed for (hidden). The create may have reached the host. The attempt is saved, so the same command finds the same artifact.",
      holder: "(hidden)",
    });
    const text = await runIn(folder, env, "publish", "--title", "Fictional plan");
    expect(text.stderr).toStartWith("Failed for (hidden). The create may have reached the host.");
    for (const stream of [json.stdout, json.stderr, text.stdout, text.stderr])
      expect(stream).not.toContain("Secret0");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

/** A raw HTTP answer with a JSON body. */
const answer = (status: number, body: unknown = {}, extra = "") => {
  const text = JSON.stringify(body);
  return `HTTP/1.1 ${status} X\r\nContent-Type: application/json\r\nContent-Length: ${text.length}\r\n${extra}\r\n${text}`;
};

/**
 * A host that answers each connection as `script` says for its number, from 1, and closes it;
 * undefined drops the connection after reading the request, so that attempt may have run.
 */
function scriptedHost(script: (connection: number) => string | undefined) {
  let connections = 0;
  const server = Bun.listen<{ answered: boolean; number: number }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { answered: false, number: ++connections };
      },
      data(socket) {
        if (socket.data.answered) return;
        socket.data.answered = true;
        const reply = script(socket.data.number);
        if (reply !== undefined) socket.write(reply);
        socket.end();
      },
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    connections: () => connections,
    [Symbol.dispose]: () => server.stop(true),
  };
}

test("call create_artifact keeps and names its request key whenever the create may have run", async () => {
  const own = await isolatedHome();
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  const refusal = { error: "invalid-request", message: "Fictional refusal." };
  const create = async (origin: string, token: string) => {
    const ran = await runIn(
      folder,
      { ...own.env, BRICOLE_URL: origin, BRICOLE_TOKEN: token },
      "call",
      "create_artifact",
      "--title",
      "Fictional plan",
      "--json",
    );
    expect(ran.code).toBe(1);
    return JSON.parse(ran.stdout).error as { code: string; requestKey?: string; try: string };
  };
  try {
    // A lost answer, then a refusal: the first attempt may have created it.
    {
      using host = scriptedHost((n) => (n === 1 ? undefined : answer(400, refusal)));
      const error = await create(host.origin, "pat_fictional0000");
      expect(error.code).toBe("invalid-request");
      expect(error.requestKey).toMatch(/^[0-9a-f-]{36}$/);
      expect(error.try).toEndWith(`--requestKey ${error.requestKey}`);
    }
    // A redirect: something at that address answered, and may have run it.
    {
      using host = scriptedHost(() => answer(307, {}, "Location: http://127.0.0.1:1/\r\n"));
      const error = await create(host.origin, "pat_fictional0000");
      expect(error.code).toBe("not-bricole");
      expect(error.requestKey).toMatch(/^[0-9a-f-]{36}$/);
    }
    // A lost answer, a 401, then a renewal that fails: still may have run.
    {
      using host = scriptedHost((n) => (n === 1 ? undefined : answer(401, refusal)));
      await mkdir(join(own.store, ".."), { recursive: true, mode: 0o700 });
      await Bun.write(
        own.store,
        JSON.stringify({
          version: 1,
          hosts: {
            [host.origin]: {
              clientId: "fictional-cli-client",
              accessToken: "fictional-access",
              accessExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
              refreshToken: "fictional-refresh",
              scopes: ["bricole:write"],
            },
          },
        }),
      );
      await chmod(own.store, 0o600);
      const error = await create(host.origin, "");
      expect(error.code).toBe("failed");
      expect(error.requestKey).toMatch(/^[0-9a-f-]{36}$/);
      expect(host.connections()).toBe(3);
    }
    // Refused outright: nothing ran, and no key is named.
    {
      using host = scriptedHost(() => answer(400, refusal));
      expect((await create(host.origin, "pat_fictional0000")).requestKey).toBeUndefined();
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
    await own.remove();
  }
});

/** A listener that counts every connection and answers each with a 401 refusal. */
function countingListener() {
  let connections = 0;
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket) {
        connections++;
        const body = '{"error":"unauthenticated","message":"No credential."}';
        socket.write(
          `HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
        );
        socket.end();
      },
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    connections: () => connections,
    [Symbol.dispose]: () => server.stop(true),
  };
}

startsOpener(
  "a .env that sets a proxy or the certificate check stops every command that sends, before any request; exported, it is used",
  async () => {
    using host = countingListener();
    using proxy = countingListener();
    const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
    const exported = {
      BRICOLE_URL: host.origin,
      BRICOLE_TOKEN: "pat_fictional0000",
    };
    const commands = [
      ["call", "describe", "--json"],
      ["call", "list_artifacts", "--relation", "owned", "--json"],
      ["publish", "--json"],
      ["rollback", "1", "--artifact", "art_aaaaaaaaaaaaaaaaaaaaaaaaaa", "--json"],
      ["login", "--json"],
    ];
    try {
      for (const name of ["HTTP_PROXY", "all_proxy", "NO_PROXY", "NODE_TLS_REJECT_UNAUTHORIZED"]) {
        const value = name === "NODE_TLS_REJECT_UNAUTHORIZED" ? "0" : proxy.origin;
        await Bun.write(join(folder, ".env"), `${name}=${value}\n`);
        for (const args of commands) {
          const ran = await runIn(
            folder,
            {
              ...exported,
              BRICOLE_TOKEN: args[0] === "login" ? "" : exported.BRICOLE_TOKEN,
            },
            ...args,
          );
          expect({
            args,
            exit: ran.code,
            error: JSON.parse(ran.stdout).error,
          }).toEqual({
            args,
            exit: 2,
            error: {
              code: "request-setting-in-env-file",
              message: `.env in this folder sets ${name}, which changes where or how bricole sends its requests, and bricole stops while a project file sets it: remove it from .env, and export it in your shell instead if bricole should use it.`,
              try: null,
            },
          });
        }
      }
      expect({ host: host.connections(), proxy: proxy.connections() }).toEqual({
        host: 0,
        proxy: 0,
      });
      expect(await Bun.file(join(isolated.home, "opened")).exists()).toBe(false);

      // Exported as well, it is still refused while the file sets it.
      await Bun.write(join(folder, ".env"), `HTTP_PROXY=${proxy.origin}\n`);
      const both = await runIn(folder, { ...exported, HTTP_PROXY: proxy.origin }, ...commands[1]!);
      expect({ exit: both.code, code: errorCode(both) }).toEqual({
        exit: 2,
        code: "request-setting-in-env-file",
      });
      expect(proxy.connections()).toBe(0);

      // Exported alone, it is the person's own, and carries the request.
      await rm(join(folder, ".env"));
      await runIn(folder, { ...exported, HTTP_PROXY: proxy.origin }, ...commands[1]!);
      expect({
        host: host.connections(),
        proxy: proxy.connections() > 0,
      }).toEqual({
        host: 0,
        proxy: true,
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);

test("a .env may still name the host, and its verbose fetch prints no request", async () => {
  using host = countingListener();
  const folder = await mkdtemp(join(tmpdir(), "bricole-cli-"));
  try {
    await Bun.write(
      join(folder, ".env"),
      `BRICOLE_URL=${host.origin}\nBUN_CONFIG_VERBOSE_FETCH=curl\n`,
    );
    const ran = await runIn(
      folder,
      {
        BRICOLE_URL: undefined,
        BRICOLE_TOKEN: "pat_fictional0000",
        BUN_CONFIG_VERBOSE_FETCH: undefined,
      },
      "call",
      "list_artifacts",
      "--relation",
      "owned",
    );
    expect(host.connections()).toBeGreaterThan(0);
    expect({ exit: ran.code, stdout: ran.stdout, stderr: ran.stderr }).toEqual({
      exit: 1,
      stdout: "",
      stderr:
        "The host did not accept BRICOLE_TOKEN. Check that it is an agent token, pat_…, that the host's admin issued and has not revoked.\nTry: read -rs BRICOLE_TOKEN && export BRICOLE_TOKEN\n",
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

/** A TCP listener on 127.0.0.1 that counts the connections it is offered and answers none. */
function decoy() {
  let connections = 0;
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        connections++;
        socket.end();
      },
      data() {},
    },
  });
  return { port: listener.port, connections: () => connections, stop: () => listener.stop(true) };
}

test("login --finish refuses anything but this computer's callback address, and requests nothing", async () => {
  const target = decoy();
  try {
    const query = "?code=fictionalFinishCode&state=fictional-state";
    for (const address of [
      `https://127.0.0.1:${target.port}/callback${query}`,
      `http://localhost:${target.port}/callback${query}`,
      `http://127.0.0.1:${target.port}/other${query}`,
      `http://127.0.0.1:${target.port}/callback`,
      "",
    ]) {
      const ran = await runPiped(process.cwd(), {}, `${address}\n`, "login", "--finish", "--json");
      expect({ address, code: ran.code, error: JSON.parse(ran.stdout).error.code }).toEqual({
        address,
        code: 2,
        error: "usage",
      });
      expect(ran.stdout + ran.stderr).not.toContain("fictionalFinishCode");
    }
    expect(target.connections()).toBe(0);
  } finally {
    target.stop();
  }
  // Nothing listens at this port any more: no login is waiting there.
  const ran = await runPiped(
    process.cwd(),
    {},
    `http://127.0.0.1:${target.port}/callback?code=fictionalFinishCode&state=fictional-state\n`,
    "login",
    "--finish",
  );
  expect(ran).toEqual({
    stdout: "",
    stderr: `No bricole login is waiting at 127.0.0.1:${target.port}: the one that printed this sign-in's address has finished or stopped, so start a new one and hand it the address its browser ends on.\nTry: bunx bricole login\n`,
    code: 1,
  });
});

test("login --finish hands the waiting login its address straight, past any exported proxy", async () => {
  const origin = "https://bricole.example.invalid";
  const state = "fictional-state-0123456789";
  const proxy = decoy();
  const proxies = [
    { HTTP_PROXY: `http://127.0.0.1:${proxy.port}`, ALL_PROXY: `http://127.0.0.1:${proxy.port}` },
    { http_proxy: `http://127.0.0.1:${proxy.port}`, all_proxy: `http://127.0.0.1:${proxy.port}` },
    { HTTP_PROXY: `http://127.0.0.1:${proxy.port}`, NO_PROXY: "bricole.example.invalid" },
  ];
  try {
    for (const exported of proxies) {
      const env = { ...exported, BUN_CONFIG_VERBOSE_FETCH: "curl" };
      const listener = callbackListener(origin, state);
      try {
        const base = `http://127.0.0.1:${listener.port}/callback`;
        const other = await runPiped(
          process.cwd(),
          env,
          `${base}?code=fictionalFinishCode&state=another-state\n`,
          "login",
          "--finish",
        );
        expect(other).toEqual({
          stdout: "",
          stderr: `The bricole login waiting at 127.0.0.1:${listener.port} refused this address: it is not from the sign-in that login started.\nTry: bunx bricole login\n`,
          code: 1,
        });
        const taken = await runPiped(
          process.cwd(),
          env,
          `\n  ${base}?code=fictionalFinishCode&state=${state}&iss=${encodeURIComponent(origin)}\n`,
          "login",
          "--finish",
        );
        expect(taken).toEqual({
          stdout: `The bricole login waiting at 127.0.0.1:${listener.port} took the address; it prints whether you are signed in.\n`,
          stderr: "",
          code: 0,
        });
        expect(await listener.result).toEqual({ kind: "code", code: "fictionalFinishCode" });
        // Taken once: the same address again finds no login waiting.
        const again = await runPiped(
          process.cwd(),
          env,
          `${base}?code=fictionalFinishCode&state=${state}\n`,
          "login",
          "--finish",
          "--json",
        );
        expect({ code: again.code, error: JSON.parse(again.stdout).error.code }).toEqual({
          code: 1,
          error: "login-not-waiting",
        });
      } finally {
        await listener.stop();
      }
    }
    expect(proxy.connections()).toBe(0);
  } finally {
    proxy.stop();
  }
});

test("login --finish says a denied or failed sign-in ended the waiting login", async () => {
  const state = "fictional-state-0123456789";
  for (const [error, expected] of [
    ["access_denied", { code: "login-denied", try: null }],
    ["server_error", { code: "failed", try: "bunx bricole login" }],
  ] as const) {
    const listener = callbackListener("https://bricole.example.invalid", state);
    try {
      const ran = await runPiped(
        process.cwd(),
        {},
        `http://127.0.0.1:${listener.port}/callback?error=${error}&state=${state}\n`,
        "login",
        "--finish",
        "--json",
      );
      expect(ran.code).toBe(1);
      expect(JSON.parse(ran.stdout).error).toMatchObject(expected);
    } finally {
      await listener.stop();
    }
  }
});

test("login --finish follows no redirect and takes another program's answer for no login waiting", async () => {
  const elsewhere = decoy();
  let asked = 0;
  const answering = (response: () => Response) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        asked++;
        return response();
      },
    });
  const redirecting = answering(
    () =>
      new Response(null, {
        status: 302,
        headers: { Location: `http://127.0.0.1:${elsewhere.port}/callback?code=moved` },
      }),
  );
  const other = answering(() => new Response("<p>Signed in.</p>", { status: 200 }));
  try {
    for (const server of [redirecting, other]) {
      const ran = await runPiped(
        process.cwd(),
        {},
        `http://127.0.0.1:${server.port}/callback?code=fictionalFinishCode&state=fictional-state\n`,
        "login",
        "--finish",
        "--json",
      );
      expect({ code: ran.code, error: JSON.parse(ran.stdout).error.code }).toEqual({
        code: 1,
        error: "login-not-waiting",
      });
    }
    expect({ asked, followed: elsewhere.connections() }).toEqual({ asked: 2, followed: 0 });
  } finally {
    await redirecting.stop(true);
    await other.stop(true);
    elsewhere.stop();
  }
});

test("login --finish acts only on a whole line, and refuses one past its limit whole", async () => {
  const state = "fictional-state-0123456789";
  const listener = callbackListener("https://bricole.example.invalid", state);
  try {
    const address = `http://127.0.0.1:${listener.port}/callback?code=fictionalFinishCode&state=${state}`;
    const child = Bun.spawn(
      ["bun", join(import.meta.dir, "cli.ts"), "login", "--finish", "--json"],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...ownEnvironment, ...isolated.env },
      },
    );
    // The address with no newline yet, on a pipe still open: nothing is sent.
    child.stdin.write(address);
    await child.stdin.flush();
    const pending = Symbol("pending");
    expect(await Promise.race([listener.result, Bun.sleep(1_500).then(() => pending)])).toBe(
      pending,
    );
    // The end of input completes the line.
    await child.stdin.end();
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stdout).text()).toBe('{"taken":true}\n');
    expect(await listener.result).toEqual({ kind: "code", code: "fictionalFinishCode" });
  } finally {
    await listener.stop();
  }

  const target = decoy();
  try {
    const long = `http://127.0.0.1:${target.port}/callback?code=${"c".repeat(9_000)}`;
    for (const input of [long, `${long}\n`, `\n${long}`]) {
      const ran = await runPiped(process.cwd(), {}, input, "login", "--finish");
      expect(ran).toEqual({
        stdout: "",
        stderr:
          "The first line on stdin runs past 8,192 characters, longer than any address the browser ends on, so nothing was sent.\nTry: bunx bricole login --help\n",
        code: 2,
      });
    }
    // A prefix past the limit, with the pipe still open, is refused without waiting for the rest.
    const child = Bun.spawn(["bun", join(import.meta.dir, "cli.ts"), "login", "--finish"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...ownEnvironment, ...isolated.env },
    });
    child.stdin.write(long);
    await child.stdin.flush();
    expect(await Promise.race([child.exited, Bun.sleep(5_000).then(() => "still waiting")])).toBe(
      2,
    );
    child.kill();
    expect(target.connections()).toBe(0);
  } finally {
    target.stop();
  }
});

test("login --finish names port 80 as typed, never an empty port", async () => {
  const ran = await runPiped(
    process.cwd(),
    {},
    "http://127.0.0.1:80/callback?code=fictionalFinishCode&state=fictional-state\n",
    "login",
    "--finish",
  );
  // Nothing of this test listens there; whatever does is not a waiting login.
  expect(ran.code).toBe(1);
  expect(ran.stderr).toStartWith("No bricole login is waiting at 127.0.0.1:80: ");
});
