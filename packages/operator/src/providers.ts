// What each sign-in provider needs from the installer: the secrets on the host and on
// the identity Worker, and where each value comes from. The
// variables and bindings a provider generates are generate.ts's, and its printed steps check.ts's.
import type { Config } from "./config";

export type SecretSource =
  /** 32 random bytes, made once, uploaded with the Worker's first deploy and never again. */
  | { readonly from: "generated" }
  /** A value written in bricole.jsonc. */
  | { readonly from: "file"; readonly value: (config: Config) => string }
  /** The operator's shell, under the secret's own name, on the deploy that first needs it. */
  | { readonly from: "environment" };

export type SecretNeed = SecretSource & {
  /** Uploaded on the Worker's first deploy only; the operator may delete it afterwards. */
  readonly once?: true;
};

export type ProviderNeeds = {
  readonly host: Readonly<Record<string, SecretNeed>>;
  readonly identity: Readonly<Record<string, SecretNeed>>;
};

/** Every installation's secrets, whatever its provider. */
export const common: ProviderNeeds = {
  host: {
    OPERATOR_TOKEN: { from: "generated" },
  },
  identity: { AUTH_SECRET: { from: "generated" } },
};

const fromAccess =
  (key: "teamDomain" | "audience", managed = false) =>
  (config: Config) => {
    const access = managed ? config.tenancy?.promotion?.access : config.identity.access;
    // Each Access application has its own required pair; never fall back to the other one.
    if (access === undefined) throw new Error("Missing configured Access credentials.");
    return access[key];
  };

/**
 * One entry per provider the configuration schema accepts, so a provider the schema gains without
 * an entry here fails the type check. OIDC's client secret is the operator's: it is issued by the
 * provider, so it is never generated and never written in the file.
 */
export const providers: Readonly<Record<Config["identity"]["provider"], ProviderNeeds>> = {
  email: { host: {}, identity: {} },
  access: {
    host: {
      ACCESS_TEAM_DOMAIN: { from: "file", value: fromAccess("teamDomain") },
      ACCESS_AUD: { from: "file", value: fromAccess("audience") },
    },
    identity: {},
  },
  oidc: { host: {}, identity: { OIDC_CLIENT_SECRET: { from: "environment" } } },
};

/**
 * The host's analytics token when the file has an `analytics` block, from the operator's
 * shell. What it reads are variables (generate.ts), so a file without the block turns the page off.
 */
function analyticsNeeds(config: Config): Readonly<Record<string, SecretNeed>> {
  return config.analytics === undefined
    ? {}
    : { CLOUDFLARE_ANALYTICS_TOKEN: { from: "environment" } };
}

/** The secrets one Worker of this installation needs, by name. */
export function secretNeeds(
  config: Config,
  worker: "host" | "identity",
): Readonly<Record<string, SecretNeed>> {
  return {
    ...common[worker],
    // Each managed host gets its owner from the registry, never a Worker-wide setup code.
    ...(worker === "host" && config.tenancy === undefined
      ? { SETUP_CODE: { from: "generated", once: true } as const }
      : {}),
    ...providers[config.identity.provider][worker],
    ...(worker === "host" && config.tenancy?.promotion
      ? {
          MANAGED_ACCESS_TEAM_DOMAIN: {
            from: "file",
            value: fromAccess("teamDomain", true),
          } as const,
          MANAGED_ACCESS_AUD: { from: "file", value: fromAccess("audience", true) } as const,
        }
      : {}),
    ...(worker === "identity" && config.tenancy?.google ? providers.oidc.identity : {}),
    ...(worker === "host" ? analyticsNeeds(config) : {}),
  };
}
