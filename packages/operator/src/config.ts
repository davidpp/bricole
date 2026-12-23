// bricole.jsonc, version 1: one installation's facts, with its identity
// block inside the same strict parse. The host never reads this file, so the schema lives here.
import {
  ceilings,
  derived,
  fixed,
  formatLimit,
  policy,
  resolveLimits,
  type CeilingName,
  type DerivedName,
  type FixedName,
  type LimitOverrides,
  type PolicyLimit,
} from "./limits.generated";
import { aliasConflict, zoneConflict } from "./managed-zones.generated";
import { appRunsPerMinute, monthlyQuota } from "./quota.generated";
import { displayValue } from "./program";
import { z } from "zod";

/** The `config` versions this release reads. */
export const readableVersions = [1] as const;

/** Names that are secrets on every installation; a variable under one would delete it. */
export const secretNames = [
  "OPERATOR_TOKEN",
  "SETUP_CODE",
  "CREATORS",
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
  "MANAGED_ACCESS_TEAM_DOMAIN",
  "MANAGED_ACCESS_AUD",
  "AUTH_SECRET",
  "OIDC_CLIENT_SECRET",
  "CLOUDFLARE_ANALYTICS_TOKEN",
] as const;

// Cloudflare allows a Worker name 255 characters (63 only with workers.dev, which Bricole turns
// off). Bricole keeps names to a DNS label's 63; 54 leaves room for `-oauth` and `-identity`.
const hostWorker = /^[a-z0-9](?:[a-z0-9-]{0,52}[a-z0-9])?$/;
const workerName = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const label = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const hostname = new RegExp(`^(?=.{1,253}$)${label}(?:\\.${label})+$`);
// Kept in step with packages/protocol's ArtifactId, which this package may not import.
const artifactId = /^art_[a-z2-7]{26}$/;
const hex32 = /^[0-9a-f]{32}$/;
// An account ID is hex in either case, as the dashboard and the API show it; the file's is lowercased.
const anyCaseHex32 = /^[0-9a-fA-F]{32}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The pattern the host's accessConfig accepts (apps/host/src/edge/identity/access.ts).
const teamDomain = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
// Artifact origins are first-level labels of the apps domain with these prefixes.
const originPrefixes = ["art-", "site-", "view-"];
// The longest derived origins, `site-<26 base32><suffix>.` and `view-…`, must leave the name within 253.
const longestOriginPrefix = "site-".length + 26 + ".".length;

const Hostname = z.string().regex(hostname, "must be a lowercase hostname such as example.com");

/** A reference to a secret by the name the Worker reads it under. */
const secretRef = <Name extends string>(name: Name) =>
  z.strictObject({ secret: z.literal(name, `must be "${name}", the name the Worker reads`) });

/**
 * An OIDC issuer: https, with a host and no credentials, query or fragment (OpenID Connect
 * Discovery 1.0 §3), kept as written. `new URL` forgives whitespace, backslashes and empty `?` and
 * `#` delimiters, so the string itself is checked first.
 */
const issuer = z.string().refine((value) => {
  if (/[\s\\?#]/.test(value) || !value.startsWith("https://")) return false;
  const authority = value.slice("https://".length).split("/")[0] ?? "";
  if (authority.includes("@")) return false;
  try {
    return new URL(value).host !== "";
  } catch {
    return false;
  }
}, "must be an https URL with no credentials, whitespace, query or fragment, exactly as the provider's discovery document states its issuer");

/**
 * The host compares an organization's issuer byte for byte, so only its one canonical spelling is
 * accepted, by the same rule the host applies.
 */
const organizationIssuer = z
  .string()
  .max(255)
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (url.href === value || url.href === value + "/") &&
      !value.includes("?") &&
      !value.includes("#") &&
      url.origin !== "https://accounts.google.com"
    );
  }, "must be a canonical https URL with no credentials, query or fragment, and not Google's issuer");

const Service = z.strictObject({
  worker: z
    .string()
    .regex(
      workerName,
      "must be a Worker name: lowercase letters, digits and inner hyphens, at most 63",
    ),
  database: z.string().regex(uuid, "must be a D1 database ID").optional(),
  secret: secretRef("AUTH_SECRET"),
});

const client = {
  clientId: z.string().min(1, "must be the client ID registered at the provider"),
  clientSecret: secretRef("OIDC_CLIENT_SECRET"),
};

const Access = z.strictObject({
  teamDomain: z.string().regex(teamDomain, "must be https://<team>.cloudflareaccess.com"),
  audience: z.string().min(1, "must be the Access application's AUD tag"),
});

const Identity = z.strictObject({
  provider: z.enum(["email", "access", "oidc"], { error: 'must be "email", "access" or "oidc"' }),
  service: Service.optional(),
  email: z.strictObject({ from: z.email("must be an email address") }).optional(),
  access: Access.extend({ emailVerified: z.boolean().default(false) }).optional(),
  oidc: z.strictObject({ issuer, ...client }).optional(),
});

const limitEntries = Object.entries(policy) as [string, Record<string, PolicyLimit>][];

/** A fixed bound, a ceiling's or a derived one's; a bound set by another key moves with the file. */
function fixedBound(max: PolicyLimit["max"]): number | undefined {
  const [group, key] = max?.split(".") ?? [];
  if (group === "ceilings") return ceilings[key as CeilingName].value;
  if (group === "derived") return derived[key as DerivedName].value;
  if (group === "fixed") return fixed[key as FixedName].value;
  return undefined;
}

/** What an editor shows for the `limits` block: every key, its default and its bound. */
const limitsJsonSchema = {
  type: "object",
  description:
    "Policy limits for this host; an omitted key keeps its default. Lowering one refuses new writes only, and lowered retention drops older entries at the next prune.",
  additionalProperties: false,
  properties: Object.fromEntries(
    limitEntries.map(([group, keys]) => [
      group,
      {
        type: "object",
        additionalProperties: false,
        properties: Object.fromEntries(
          Object.entries(keys).map(([key, limit]) => {
            const bound = fixedBound(limit.max);
            const at = limit.max === undefined ? "" : `, at most ${limit.max}`;
            return [
              key,
              {
                type: "integer",
                minimum: limit.min ?? 1,
                maximum: bound ?? Number.MAX_SAFE_INTEGER,
                default: limit.default,
                description: `${limit.unit === "count" ? "" : `In ${limit.unit}. `}Default ${formatLimit(limit.default, limit.unit)}${at}${bound === undefined ? "" : ` (${formatLimit(bound, limit.unit)})`}.`,
              },
            ];
          }),
        ),
      },
    ]),
  ),
};

/** The overrides in `policy`'s order without empty groups, or undefined when there are none. */
function compact(block: unknown): LimitOverrides | undefined {
  const given = (block ?? {}) as Record<string, Record<string, number>>;
  const groups = limitEntries.flatMap(([group, keys]) => {
    const set = Object.keys(keys).filter((key) => given[group]?.[key] !== undefined);
    return set.length === 0
      ? []
      : [[group, Object.fromEntries(set.map((key) => [key, given[group]![key]!]))] as const];
  });
  return groups.length === 0 ? undefined : (Object.fromEntries(groups) as LimitOverrides);
}

/** Validated by the same `resolveLimits` the host runs on `LIMITS`, so a host never gets a value it refuses. */
const Limits = z
  .unknown()
  .superRefine((block, ctx) => {
    const resolved = resolveLimits(block);
    if (!resolved.ok)
      for (const issue of resolved.issues)
        ctx.addIssue({ code: "custom", path: [...issue.path], message: issue.message });
  })
  .transform(compact)
  .meta(limitsJsonSchema);

const className = z.string().min(1);

/** Wrangler 4.162.0's DurableObjectMigration (its config-schema.json), field for field. */
const LegacyMigration = z.strictObject({
  tag: z.string().min(1),
  new_classes: z.array(className).optional(),
  new_sqlite_classes: z.array(className).optional(),
  renamed_classes: z.array(z.strictObject({ from: className, to: className })).optional(),
  transferred_classes: z
    .array(z.strictObject({ from: className, from_script: z.string().min(1), to: className }))
    .optional(),
  deleted_classes: z.array(className).optional(),
});

export const Config = z
  .strictObject({
    $schema: z.string().optional(),
    config: z.literal(1),
    account: z
      .string()
      .regex(anyCaseHex32, "must be a Cloudflare account ID, 32 hex characters")
      .transform((id) => id.toLowerCase()),
    worker: z
      .string()
      .regex(
        hostWorker,
        "must be a Worker name: lowercase letters, digits and inner hyphens, at most 54",
      ),
    tenancy: z
      .strictObject({
        domain: Hostname,
        trustedApps: z.literal(true).optional(),
        promotion: z.strictObject({ apps: Hostname, access: Access }).optional(),
        monthlyQuota: monthlyQuota.optional(),
        // No default: a deploy must tell an omitted policy from an explicit true.
        publicWebsites: z
          .boolean()
          .optional()
          .describe(
            "Whether workspaces may publish and serve public websites. Omitted, they may. Once false is deployed, only an explicit true turns them back on.",
          ),
        appRunsPerMinute: appRunsPerMinute.optional(),
        slugSuffix: z
          .string()
          .regex(/^-[a-z0-9]{1,31}$/, "must be a hyphen and 1 to 31 lowercase letters or digits")
          .optional(),
        google: z.strictObject({ service: Service, ...client }).optional(),
        // The operator binds this existing private Worker but never deploys it.
        organization: z
          .strictObject({ issuer: organizationIssuer, worker: Service.shape.worker })
          .optional(),
      })
      .optional(),
    domains: z.strictObject({
      apps: Hostname,
      host: Hostname,
      hostRoute: z.enum(["custom-domain", "zone-route"]).default("custom-domain"),
      labelSuffix: z
        .string()
        .regex(/^(?:-[a-z0-9]{1,31})?$/, 'must be "" or a hyphen and 1 to 31 letters or digits')
        .default(""),
    }),
    websites: z
      .record(Hostname, z.string().regex(artifactId, "must be an artifact ID, art_ and 26 base32"))
      .default({}),
    resources: z
      .strictObject({ oauthKv: z.string().regex(hex32, "must be a KV namespace ID") })
      .optional(),
    identity: Identity,
    // The admin Usage page reads Cloudflare's analytics with a read-only Account Analytics token
    // from the operator's shell, over the host's two Durable Object namespaces, which
    // exist from the first deploy on. Without this block the page says it is not set up.
    analytics: z
      .strictObject({
        token: secretRef("CLOUDFLARE_ANALYTICS_TOKEN"),
        namespaces: z.strictObject({
          artifacts: z.string().regex(hex32, "must be the Artifact class's namespace ID"),
          directory: z.string().regex(hex32, "must be the Directory class's namespace ID"),
        }),
      })
      .optional(),
    limits: Limits.optional(),
    // Copied verbatim from an existing Worker's Wrangler file; the only key passed through untouched.
    legacyMigrations: z
      .array(LegacyMigration)
      .min(1)
      .refine((tags) => new Set(tags.map((m) => m.tag)).size === tags.length, "repeats a tag")
      .optional(),
  })
  .superRefine((file, ctx) => {
    const { apps, host, labelSuffix } = file.domains;
    const { tenancy } = file;
    const promotion = tenancy?.promotion;
    const refuseAt = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: path.split("."), message });
    const checkApps = (path: string, zone: string, suffix: string) => {
      if (longestOriginPrefix + suffix.length + zone.length > 253)
        refuseAt(path, `is too long: site-<26>${suffix}.${zone} would pass DNS's 253 characters`);
    };

    if (tenancy === undefined || promotion !== undefined) {
      const hostLabel = host.endsWith(`.${apps}`) ? host.slice(0, -apps.length - 1) : undefined;
      if (hostLabel === undefined || hostLabel.includes("."))
        refuseAt("domains.host", `must be a first-level subdomain of ${apps}`);
      else if (originPrefixes.some((prefix) => hostLabel.startsWith(prefix)))
        refuseAt(
          "domains.host",
          "must not start with art-, site- or view-, which name artifact origins",
        );
      checkApps("domains.apps", apps, labelSuffix);
    } else {
      if (host !== `control.${tenancy.domain}`)
        refuseAt("domains.host", `must be control.${tenancy.domain} for managed hosts`);
      if (labelSuffix !== "")
        refuseAt("domains.labelSuffix", "is assigned separately to each managed host");
      if (Object.keys(file.websites).length > 0)
        refuseAt("websites", "aliases are not supported for managed hosts");
      if (file.identity.provider !== "access")
        refuseAt("identity.provider", "must be access for managed hosts");
      if (file.identity.service !== undefined)
        refuseAt(
          "identity.service",
          "is not supported for managed hosts; configure Google under tenancy.google",
        );
      if (file.identity.email !== undefined)
        refuseAt("identity.email", "managed hosts have no mail sender");
    }

    if (tenancy !== undefined) {
      const { domain } = tenancy;
      const managedApps = promotion?.apps ?? apps;
      const appsPath = promotion ? "tenancy.promotion.apps" : "domains.apps";
      const conflict = zoneConflict(
        domain,
        managedApps,
        tenancy.trustedApps === true,
        tenancy.slugSuffix,
        promotion && file.domains,
      );
      if (conflict)
        refuseAt(
          promotion &&
            domain !== apps &&
            (domain.endsWith("." + apps) || apps.endsWith("." + domain))
            ? "tenancy.domain"
            : appsPath,
          conflict,
        );
      checkApps(appsPath, managedApps, `-${"0".repeat(24)}`);
      for (const [path, zone] of [
        ["tenancy.domain", domain],
        [appsPath, managedApps],
      ] as const) {
        if (
          !hostname.test(`control.${zone}`) ||
          URL.parse(`https://control.${zone}`)?.hostname !== `control.${zone}`
        )
          refuseAt(path, "must be a DNS name");
      }
      if (promotion) {
        if (file.resources === undefined)
          refuseAt("resources.oauthKv", "is required to keep the original host's KV namespace");
        if (file.identity.access?.audience === promotion.access.audience)
          refuseAt(
            "tenancy.promotion.access.audience",
            "must differ from identity.access.audience",
          );
        if (tenancy.google && file.identity.service)
          refuseAt("tenancy.google", "cannot be combined with identity.service");
      }
      const { organization } = tenancy;
      if (organization) {
        if (tenancy.google)
          refuseAt("tenancy.organization", "cannot be combined with tenancy.google");
        if (organization.worker === file.worker)
          refuseAt(
            "tenancy.organization.worker",
            `must differ from worker (${file.worker}): the host cannot be its own identity adapter`,
          );
        if (organization.worker === file.identity.service?.worker)
          refuseAt(
            "tenancy.organization.worker",
            "must differ from identity.service.worker, which this command deploys",
          );
        // Workspaces are matched to a provider by issuer, so the two must never share one.
        if (organization.issuer === (promotion?.access ?? file.identity.access)?.teamDomain)
          refuseAt("tenancy.organization.issuer", "must differ from the managed Access teamDomain");
      }
      if (file.analytics !== undefined) refuseAt("analytics", "is not supported for managed hosts");
      if (file.legacyMigrations !== undefined)
        refuseAt("legacyMigrations", "is not supported for managed hosts");
    }
    for (const name of Object.keys(file.websites)) {
      const first = name.split(".")[0] ?? "";
      if (
        promotion &&
        aliasConflict(name, tenancy.domain, promotion.apps, apps, tenancy.slugSuffix)
      )
        ctx.addIssue({
          code: "custom",
          path: ["websites", name],
          message: "must not overlap managed addresses",
        });
      if (name === host)
        ctx.addIssue({
          code: "custom",
          path: ["websites", name],
          message: "is the host's own name",
        });
      else if (
        name === `${first}.${apps}` &&
        originPrefixes.some((prefix) => first.startsWith(prefix))
      )
        ctx.addIssue({
          code: "custom",
          path: ["websites", name],
          message: "collides with the artifact origins' art-, site- and view- labels",
        });
    }

    // The page reads the OAuth KV namespace's operations by its ID, which only a pinned one has.
    if (file.analytics !== undefined && file.resources === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["analytics"],
        message: "needs resources.oauthKv, the KV namespace whose operations the Usage page reads",
      });
    const namespaces = file.analytics?.namespaces;
    if (namespaces !== undefined && namespaces.artifacts === namespaces.directory)
      ctx.addIssue({
        code: "custom",
        path: ["analytics", "namespaces"],
        message:
          "names one namespace twice: the Artifact and Directory classes each have their own",
      });

    const id = file.identity;
    const refuse = (key: string, message: string) =>
      ctx.addIssue({ code: "custom", path: ["identity", key], message });
    if ((file.tenancy?.google?.service ?? id.service)?.worker === file.worker)
      ctx.addIssue({
        code: "custom",
        path: file.tenancy?.google
          ? ["tenancy", "google", "service", "worker"]
          : ["identity", "service", "worker"],
        message: `must differ from worker (${file.worker}): two bundles cannot deploy to one Worker`,
      });
    if (id.provider === "email") {
      if (id.service === undefined) refuse("service", "is required for the email provider");
      if (id.email === undefined) refuse("email", "is required for the email provider");
    }
    if (id.provider === "oidc" && id.service === undefined)
      refuse(
        "service",
        "is required for the oidc provider, which signs in through the identity Worker",
      );
    if (id.provider !== "email" && id.email !== undefined && id.service === undefined)
      refuse("email", "needs identity.service, the Worker that sends it");
    if (id.provider === "access" && id.access === undefined)
      refuse("access", "is required for the access provider");
    if (id.provider !== "access" && id.access !== undefined)
      refuse("access", `is only for the access provider, not ${id.provider}`);
    if (id.provider === "oidc" && id.oidc === undefined)
      refuse("oidc", "is required for the oidc provider");
    if (id.provider !== "oidc" && id.oidc !== undefined)
      refuse("oidc", `is only for the oidc provider, not ${id.provider}`);
  });

export type Config = z.output<typeof Config>;

/** A managed Google service and the original host's identity service are mutually exclusive. */
export function identityWorker(config: Config) {
  const tenancy = config.tenancy;
  if (tenancy?.google !== undefined) {
    const { service, clientId, clientSecret } = tenancy.google;
    return {
      service,
      path: "tenancy.google.service",
      binding: "GOOGLE_IDENTITY",
      host: `auth.${tenancy.domain}`,
      oidc: { issuer: "https://accounts.google.com", clientId, clientSecret },
    };
  }
  const { service, oidc } = config.identity;
  if (service === undefined) return undefined;
  return {
    service,
    path: "identity.service",
    binding: "IDENTITY",
    host: config.domains.host,
    oidc,
  };
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** One line per issue, each with its path: `identity.access.teamDomain: must be …`. */
function describe(error: z.ZodError): string {
  const fields = new Map<string, string>();
  for (const issue of error.issues) {
    const path = issue.path.map(String).join(".");
    // A record key's own rule says more than Zod's "Invalid key in record".
    // A missing key or a wrong type says so in the file's terms, never in Zod's own words.
    const message =
      issue.code === "invalid_key"
        ? (issue.issues[0]?.message ?? issue.message)
        : issue.code === "invalid_type"
          ? issue.message.endsWith("received undefined")
            ? "is required"
            : `must be ${issue.expected === "object" ? "an object" : issue.expected === "array" ? "an array" : `a ${issue.expected}`}`
          : issue.message;
    if (!fields.has(path)) fields.set(path, path === "" ? message : `${path}: ${message}`);
  }
  return [...fields.values()].join("\n");
}

/**
 * Parses a bricole.jsonc text. A version this release does not read is refused before anything
 * else, so a newer file fails on its version rather than on a key this release has never seen.
 */
export function parseConfig(text: string): Config {
  let raw: unknown;
  try {
    raw = Bun.JSONC.parse(text);
  } catch (error) {
    const detail = displayValue(error instanceof Error ? error.message : String(error));
    throw new ConfigError(`Correct the JSONC syntax so the file holds one object. ${detail}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new ConfigError("The file must hold one JSON object.");
  const version = (raw as { config?: unknown }).config;
  if (version === undefined)
    throw new ConfigError('config: is required; this release reads "config": 1.');
  if (!(readableVersions as readonly unknown[]).includes(version))
    throw new ConfigError(
      `config: ${displayValue(JSON.stringify(version))} is not a version this release reads (it reads ${readableVersions.join(", ")}).`,
    );
  const parsed = Config.safeParse(raw);
  if (!parsed.success) throw new ConfigError(describe(parsed.error));
  // Validated against Wrangler's shape, then passed on as written: entries, order and key order.
  const legacy = (raw as { legacyMigrations?: unknown }).legacyMigrations;
  return legacy === undefined
    ? parsed.data
    : { ...parsed.data, legacyMigrations: structuredClone(legacy) as Config["legacyMigrations"] };
}
