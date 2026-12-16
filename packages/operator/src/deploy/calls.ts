// Every Wrangler call `deploy` makes against the account, as arguments. The plan describes the writes and
// the account layer runs them, so what the plan shows is what would run. Each names its Wrangler
// configuration with --config (the generated file, whose account_id is the operator's) so that
// Wrangler never finds this checkout's own wrangler.jsonc by searching upward.

/** The reads, all made before the first write. */
export const reads = {
  deploymentStatus: (worker: string, config: string) =>
    ["deployments", "status", "--name", worker, "--json", "--config", config] as const,
  versionView: (worker: string, version: string, config: string) =>
    ["versions", "view", version, "--name", worker, "--json", "--config", config] as const,
  secretList: (worker: string, config: string) =>
    ["secret", "list", "--name", worker, "--format", "json", "--config", config] as const,
  kvList: (config: string) => ["kv", "namespace", "list", "--config", config] as const,
  migrationLedger: (config: string, query: "table" | "names") =>
    [
      "d1",
      "execute",
      "DB",
      "--remote",
      "--json",
      "--config",
      config,
      "--command",
      query === "table"
        ? "SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations'"
        : "SELECT name FROM d1_migrations ORDER BY id",
    ] as const,
  d1List: (config: string) => ["d1", "list", "--json", "--config", config] as const,
  /** Wrangler's own credential, for Cloudflare API reads. */
  authToken: (config: string) => ["auth", "token", "--json", "--config", config] as const,
  senderSettings: (domain: string, config: string) =>
    ["email", "sending", "settings", domain, "--config", config] as const,
};

/** The writes, in the order the executor makes them. */
export const writes = {
  // --update-config=false: Wrangler would otherwise offer to write the ID into the generated file,
  // which the next run overwrites (the reason deploy refuses automatic provisioning).
  kvCreate: (title: string, config: string) =>
    ["kv", "namespace", "create", title, "--update-config=false", "--config", config] as const,
  d1Create: (name: string, config: string) =>
    ["d1", "create", name, "--update-config=false", "--config", config] as const,
  d1Migrate: (config: string) =>
    ["d1", "migrations", "apply", "DB", "--remote", "--config", config] as const,
  deploy: (config: string, tag: string, message: string, secretsFile: string | undefined) =>
    [
      "deploy",
      "--config",
      config,
      "--tag",
      tag,
      "--message",
      message,
      ...(secretsFile === undefined ? [] : ["--secrets-file", secretsFile]),
    ] as const,
};
