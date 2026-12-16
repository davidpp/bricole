const args = process.argv.slice(2);

/** A Wrangler flag's value, given as `--name value` or `--name=value`. */
function flag(name: string): string | undefined {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  if (index === -1) return undefined;
  const arg = args[index]!;
  return arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[index + 1];
}

const port = Number(flag("--port") ?? "8787");
const protocol = flag("--local-protocol") ?? "http";
const url = `${protocol}://localhost:${port}`;

/**
 * Whether something already listens on the port on either loopback address, whose health check
 * would not be this host's. Wrangler listens on both; the check below asks the IPv4 one.
 */
function taken(): boolean {
  return ["127.0.0.1", "::1"].some((hostname) => {
    try {
      Bun.listen({ hostname, port, socket: { data() {} } }).stop(true);
      return false;
    } catch {
      return true;
    }
  });
}
const announce = !taken();

// Keep the local request origin even when a generated config declares production routes.
// /auth/dev only allows localhost.
const dev = Bun.spawn(["wrangler", "dev", "--infer-origin-from-routes=false", ...args], {
  stdio: ["inherit", "inherit", "inherit"],
});
// Stay up until Wrangler has shut down, so the terminal is not handed back while workerd still runs.
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => dev.kill(signal));

// Wrangler's ready line sits above its bindings table and hotkeys; once the host answers, say
// where it is as the last thing printed. The local certificate is Wrangler's self-signed one.
if (announce)
  void (async () => {
    while (dev.exitCode === null) {
      const healthy = await fetch(`${protocol}://127.0.0.1:${port}/healthz`, {
        tls: { rejectUnauthorized: false },
        signal: AbortSignal.timeout(2_000),
      }).then(
        (response) => response.ok,
        () => false,
      );
      if (healthy) {
        // Wrangler logs the health check just after answering it; let that line come first.
        await Bun.sleep(300);
        console.log(`\nBricole is running at ${url}.`);
        return;
      }
      await Bun.sleep(250);
    }
  })();
process.exit(await dev.exited);
