// Generates the Wrangler configuration for one installation from the release's bases and the
// operator's file. Pure: the caller reads the bases and writes the results.
import { relative, resolve } from "node:path";
import { identityWorker, secretNames, type Config } from "./config";
import type { policy } from "./limits.generated";

export type Wrangler = { [key: string]: unknown };

const record = (value: unknown): Wrangler =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Wrangler) : {};
const list = (value: unknown): Wrangler[] => (Array.isArray(value) ? value.map(record) : []);

function without(config: Wrangler, keys: readonly string[]): Wrangler {
  return Object.fromEntries(Object.entries(config).filter(([key]) => !keys.includes(key)));
}

/** `config` with `key` set to `value`, or without `key` when the value is empty. */
function withList(config: Wrangler, key: string, value: Wrangler[]): Wrangler {
  return value.length === 0 ? without(config, [key]) : { ...config, [key]: value };
}
function withRecord(config: Wrangler, key: string, value: Wrangler): Wrangler {
  return Object.keys(value).length === 0 ? without(config, [key]) : { ...config, [key]: value };
}

/** Refuses a variable under a secret's name: deploying it would delete the secret. */
export function assertNoSecretVars(config: Wrangler): void {
  const clashes = Object.keys(record(config["vars"])).filter((key) =>
    (secretNames as readonly string[]).includes(key),
  );
  if (clashes.length > 0)
    throw new Error(
      `${String(config["name"])}: ${clashes.join(", ")} would be deployed as a variable, which deletes the secret of that name. Secrets are never variables.`,
    );
}

function route(zone_name: string, label = "*") {
  return { pattern: label + "." + zone_name + "/*", zone_name };
}

/** These are also the names that must be free before any account writes. */
export function managedRoutes(config: Config) {
  const { tenancy, domains } = config;
  if (!tenancy) return [];
  const { domain, promotion, slugSuffix, google } = tenancy;
  const apps = promotion?.apps ?? domains.apps;
  if (domain === apps) return [route(domain)];
  if (promotion && domain === domains.apps)
    return [
      route(domain, "control"),
      route(domain, "*" + slugSuffix),
      ...(google ? [route(domain, "auth")] : []),
      route(apps),
    ];
  return [route(domain), route(apps)];
}

function routes(config: Config): Wrangler[] {
  const { apps, host, hostRoute, labelSuffix } = config.domains;
  const managed = managedRoutes(config);
  if (config.tenancy && !config.tenancy.promotion) return managed;
  return [
    ...Object.keys(config.websites).map((pattern) => ({ pattern, custom_domain: true })),
    hostRoute === "custom-domain"
      ? { pattern: host, custom_domain: true }
      : { pattern: host + "/*", zone_name: apps },
    { pattern: "*" + labelSuffix + "." + apps + "/*", zone_name: apps },
    // An existing full wildcard already carries every new route in this zone.
    ...managed.filter((claim) => labelSuffix !== "" || claim.zone_name !== apps),
  ];
}

/**
 * What the Usage page reads. Variables, not secrets: every deploy replaces a Worker's
 * variables, so a file whose `analytics` block is gone turns the page off even though the token,
 * a secret, stays until the operator deletes it.
 */
function analyticsVars(config: Config): Wrangler {
  const { analytics, resources } = config;
  if (analytics === undefined) return {};
  // The schema requires resources with analytics; reaching here without it is a bug.
  if (resources === undefined) throw new Error("analytics needs resources.oauthKv.");
  return {
    CLOUDFLARE_ANALYTICS_ACCOUNT: config.account,
    CLOUDFLARE_ANALYTICS_WORKER: config.worker,
    CLOUDFLARE_ANALYTICS_KV: resources.oauthKv,
    CLOUDFLARE_ANALYTICS_ARTIFACTS: analytics.namespaces.artifacts,
    CLOUDFLARE_ANALYTICS_DIRECTORY: analytics.namespaces.directory,
  };
}

/** The throttles the identity Worker applies itself, to the codes it mails. */
export const identityThrottles = [
  "codeExpirySeconds",
  "codeAttempts",
  "codeRequests",
  "codeWindowSeconds",
] as const satisfies readonly (keyof typeof policy.throttles)[];

/**
 * `LIMITS`, the file's overrides as compact JSON, which the Worker resolves itself. A file that
 * sets none writes no variable, so a host without the block deploys exactly as before.
 */
const limitsVar = (overrides: object | undefined): Wrangler =>
  overrides === undefined || Object.keys(overrides).length === 0
    ? {}
    : { LIMITS: JSON.stringify(overrides) };

/** The identity Worker's own throttles the file sets; only email-code sign-in applies them. */
function identityLimits(config: Config): object | undefined {
  const throttles = config.limits?.throttles;
  if (config.identity.provider !== "email" || throttles === undefined) return undefined;
  const set = identityThrottles.filter((key) => throttles[key] !== undefined);
  return set.length === 0
    ? undefined
    : { throttles: Object.fromEntries(set.map((key) => [key, throttles[key]])) };
}

export function generateHost(base: Wrangler, config: Config): Wrangler {
  const { identity, tenancy } = config;
  const worker = identityWorker(config);
  let generated: Wrangler = {
    ...without(base, ["$schema", "exports", "migrations"]),
    name: config.worker,
    account_id: config.account,
    kv_namespaces: list(base["kv_namespaces"]).map((kv) =>
      kv["binding"] === "OAUTH_KV" && config.resources !== undefined
        ? { ...kv, id: config.resources.oauthKv }
        : kv,
    ),
    vars: {
      ...record(base["vars"]),
      PUBLIC_WEBSITE_HOSTS: config.websites,
      APPS_DOMAIN: config.domains.apps,
      HOST_DOMAIN: config.domains.host,
      ...(!tenancy || tenancy.promotion ? { APPS_LABEL_SUFFIX: config.domains.labelSuffix } : {}),
      ...(tenancy?.trustedApps ? { MANAGED_TRUSTED_APPS: "true" } : {}),
      ...(tenancy ? { MANAGED_DOMAIN: tenancy.domain } : {}),
      ...(tenancy?.promotion ? { MANAGED_APPS_DOMAIN: tenancy.promotion.apps } : {}),
      ...(tenancy?.monthlyQuota === undefined
        ? {}
        : { MANAGED_MONTHLY_QUOTA: JSON.stringify(tenancy.monthlyQuota) }),
      ...(tenancy?.publicWebsites === undefined
        ? {}
        : { MANAGED_PUBLIC_WEBSITES: String(tenancy.publicWebsites) }),
      ...(tenancy?.appRunsPerMinute === undefined
        ? {}
        : { MANAGED_APP_RUNS_PER_MINUTE: JSON.stringify(tenancy.appRunsPerMinute) }),
      ...(tenancy?.slugSuffix === undefined ? {} : { MANAGED_SLUG_SUFFIX: tenancy.slugSuffix }),
      ...(worker?.binding === "GOOGLE_IDENTITY" ? { MANAGED_GOOGLE: worker.host } : {}),
      ...(tenancy?.organization
        ? { MANAGED_ORGANIZATION_ISSUER: tenancy.organization.issuer }
        : {}),
      SIGN_IN_PROVIDER: identity.provider,
      ...(identity.access?.emailVerified === true ? { ACCESS_EMAIL_VERIFIED: "true" } : {}),
      ...analyticsVars(config),
      ...limitsVar(config.limits),
    },
    routes: routes(config),
    // SETUP_CODE and CREATORS are not required: the operator may delete them.
    secrets: {
      required: [
        "OPERATOR_TOKEN",
        ...(identity.provider === "access" ? ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD"] : []),
        ...(tenancy?.promotion ? ["MANAGED_ACCESS_TEAM_DOMAIN", "MANAGED_ACCESS_AUD"] : []),
      ],
    },
  };
  generated = withList(generated, "services", [
    ...list(base["services"]),
    ...(worker === undefined ? [] : [{ binding: worker.binding, service: worker.service.worker }]),
    ...(tenancy?.organization
      ? [{ binding: "ORGANIZATION_IDENTITY", service: tenancy.organization.worker }]
      : []),
  ]);
  if (config.tenancy !== undefined) {
    const objects = record(base["durable_objects"]);
    generated["durable_objects"] = {
      ...objects,
      bindings: [
        ...list(objects["bindings"]),
        { name: "HOST_REGISTRY", class_name: "HostRegistry" },
      ],
    };
    generated["exports"] = {
      ...record(base["exports"]),
      HostRegistry: { type: "durable-object", storage: "sqlite" },
    };
  } else if (config.legacyMigrations === undefined) generated["exports"] = base["exports"];
  else generated["migrations"] = config.legacyMigrations;
  assertNoSecretVars(generated);
  return generated;
}

/** The private identity Worker, when the installation names one. */
export function generateIdentity(base: Wrangler, config: Config): Wrangler | undefined {
  const worker = identityWorker(config);
  if (worker === undefined) return undefined;
  const { service, host, oidc } = worker;
  const { email } = config.identity;
  let generated: Wrangler = {
    ...without(base, ["$schema"]),
    name: service.worker,
    account_id: config.account,
    d1_databases: list(base["d1_databases"]).map((db) =>
      db["binding"] === "DB"
        ? {
            ...db,
            database_name: service.worker,
            ...(service.database === undefined ? {} : { database_id: service.database }),
          }
        : db,
    ),
    // Without its client secret an OIDC Worker deploys with sign-in off, so it is required.
    secrets: {
      required: [service.secret.secret, ...(oidc === undefined ? [] : [oidc.clientSecret.secret])],
    },
  };
  const vars = {
    ...record(base["vars"]),
    ...(email === undefined ? {} : { EMAIL_FROM: email.from }),
    // Managed Google redirects to the shared auth origin, never a tenant or the control origin.
    ...(oidc === undefined
      ? {}
      : {
          HOST_ORIGIN: `https://${host}`,
          OIDC_ISSUER: oidc.issuer,
          OIDC_CLIENT_ID: oidc.clientId,
        }),
    ...limitsVar(identityLimits(config)),
  };
  generated = withRecord(generated, "vars", vars);
  if (email !== undefined)
    generated = {
      ...generated,
      send_email: [...list(base["send_email"]), { name: "EMAIL" }],
    };

  assertNoSecretVars(generated);
  return generated;
}

/**
 * Applies `move` to every path-valued key Wrangler resolves against the configuration file's
 * folder. An absent D1 `migrations_dir` is written out as its default, `migrations`, which is
 * itself relative to the file and would move with it; a value of another type is left as found.
 */
export function mapPaths(config: Wrangler, move: (path: string) => string): Wrangler {
  const assets = record(config["assets"]);
  return {
    ...config,
    ...(typeof config["main"] === "string" ? { main: move(config["main"]) } : {}),
    ...(typeof assets["directory"] === "string"
      ? { assets: { ...assets, directory: move(assets["directory"]) } }
      : {}),
    ...(Array.isArray(config["d1_databases"])
      ? {
          d1_databases: list(config["d1_databases"]).map((db) => {
            const dir = db["migrations_dir"];
            if (dir === undefined) return { ...db, migrations_dir: move("migrations") };
            return typeof dir === "string" ? { ...db, migrations_dir: move(dir) } : db;
          }),
        }
      : {}),
  };
}

/** A configuration read from `fromDir`, with its paths rewritten to hold when written into `toDir`. */
export function relocate(config: Wrangler, fromDir: string, toDir: string): Wrangler {
  return mapPaths(config, (path) => relative(toDir, resolve(fromDir, path)));
}
