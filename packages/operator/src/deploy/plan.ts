// The deploy plan: from the operator's file, the generated configurations and
// a description of what the account holds, everything `deploy` would create, upload and deploy,
// and every reason it refuses. Pure: the account layer reads the state and runs the steps.
import { identityWorker, type Config } from "../config";
import type { Wrangler } from "../generate";
import { secretNeeds, type SecretNeed } from "../providers";
import { parseReleaseTag, sameRelease, type ReleaseTag } from "../release-identity";
import { publicWebsitesChange } from "./public-websites";

export type Flags = {
  readonly new: boolean;
  readonly acceptChange: boolean;
  readonly promote?: boolean;
};

/**
 * Where the release comes from: a checkout, whose Git history can place a deployed commit, or
 * the installed package's bundle, which has none and so refuses any order it cannot prove.
 */
export type Source = "checkout" | "bundle";

/** A binding as `wrangler versions view --json` prints it, the API's `resources.bindings`. */
export type Binding = {
  readonly type: string;
  readonly name: string;
  readonly [field: string]: unknown;
};

/**
 * A Worker as the account reads it. `undeployed` is a Worker that exists with no active
 * deployment, which `wrangler deployments status` reports as "has no deployments".
 */
export type WorkerState =
  | { readonly state: "absent" }
  | { readonly state: "undeployed" }
  | {
      readonly state: "deployed";
      /** The active version's `workers/tag` annotation. */
      readonly tag: string | undefined;
      /** Its `workers/message` annotation, which names the commit deploy took it from. */
      readonly message?: string;
      readonly bindings: readonly Binding[];
      /** The names `wrangler secret list` answers. */
      readonly secrets: readonly string[];
      /**
       * The Worker's Durable Object migration tag, read only when the file carries
       * legacyMigrations on an upgrade: `null` when it has none, absent when it was not read.
       */
      readonly migrationTag?: string | null;
    };

export type AccountState = {
  readonly authOrigin?: "available" | "reserved" | "unknown" | undefined;
  readonly extraRoutes: readonly string[];
  readonly applied: readonly string[];
  readonly routes: readonly {
    pattern: string;
    owner: string | undefined;
    shadows?: readonly { pattern: string; worker: string }[];
  }[];
  readonly host: WorkerState;
  /** Absent when the file names no identity Worker. */
  readonly identity: WorkerState | undefined;
  /** The organization's existing identity adapter, absent when the file names none. */
  readonly organization?: WorkerState["state"] | undefined;
  readonly kv: readonly { readonly id: string; readonly title: string }[];
  readonly d1: readonly { readonly uuid: string; readonly name: string }[];
  /** Email Sending for the sender's domain, when the file names a sender. */
  readonly sender: { readonly domain: string; readonly enabled: boolean } | undefined;
};

export type SecretUpload = {
  readonly name: string;
  readonly need: SecretNeed;
  readonly reason: "first deploy" | "missing" | "--accept-change";
};

export type Step =
  | { readonly kind: "create-kv"; readonly title: string }
  | { readonly kind: "create-d1"; readonly name: string }
  | { readonly kind: "migrate-d1"; readonly worker: string }
  | {
      readonly kind: "deploy";
      readonly role: "identity" | "host";
      readonly worker: string;
      readonly secrets: readonly SecretUpload[];
    }
  | { readonly kind: "check"; readonly host: string };

export type Plan = {
  readonly refusals: readonly string[];
  readonly warnings: readonly string[];
  readonly steps: readonly Step[];
};

export type PlanInput = {
  readonly config: Config;
  /** The pass-through as the operator types it, through `--`, for the commands the refusals print. */
  readonly passThrough: string;
  readonly host: Wrangler;
  readonly identity: Wrangler | undefined;
  readonly flags: Flags;
  /** The tag this deploy gives each Worker version. */
  readonly release: string;
  /** The commit the release was built from, as the deploy message names it. */
  readonly commit: string;
  /** The message it gives them, which names the commit: a same tag from another commit differs. */
  readonly message: string;
  readonly source: Source;
  readonly ancestorOfTarget: (ref: string) => boolean | undefined;
  readonly migrations: readonly string[];
  /** Names of operator-supplied secrets present in the command's environment. */
  readonly supplied: ReadonlySet<string>;
  readonly account: AccountState;
};

/** The KV namespace `--new` creates when the file pins none. */
export const kvTitle = (config: Config) => `${config.worker}-oauth`;

export const senderDomain = (from: string) => from.slice(from.indexOf("@") + 1);

const record = (value: unknown): Wrangler =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Wrangler) : {};
const list = (value: unknown): Wrangler[] => (Array.isArray(value) ? value.map(record) : []);

/**
 * A configuration's guarded bindings in the shape the API reports them, so the generated side and
 * the deployed side compare alike. A KV namespace or database without an ID yet (one this run
 * creates) is left out.
 */
function bindingsOf(config: Wrangler): Binding[] {
  return [
    ...list(config["kv_namespaces"])
      .filter((kv) => typeof kv["id"] === "string")
      .map((kv) => ({
        type: "kv_namespace",
        name: String(kv["binding"]),
        namespace_id: kv["id"],
      })),
    ...list(config["services"]).map((s) => ({
      type: "service",
      name: String(s["binding"]),
      service: s["service"],
    })),
    ...list(record(config["durable_objects"])["bindings"]).map((d) => ({
      type: "durable_object_namespace",
      name: String(d["name"]),
      class_name: d["class_name"],
      ...(d["script_name"] === undefined ? {} : { script_name: d["script_name"] }),
    })),
    ...list(config["d1_databases"])
      .filter((db) => typeof db["database_id"] === "string")
      .map((db) => ({
        type: "d1",
        name: String(db["binding"]),
        id: db["database_id"],
      })),
    ...Object.entries(record(config["vars"]))
      .filter(([, value]) => typeof value === "string")
      .map(([name, value]) => ({ type: "plain_text", name, text: value })),
  ];
}

/** What a data-holding binding is called, where its value is, and why a change matters. */
type Guard = { readonly label: string; readonly type: string; readonly field: string };
const guards: Record<"host" | "identity", Record<string, Guard>> = {
  host: {
    OAUTH_KV: {
      label: "the OAUTH_KV namespace, which holds every agent's grant",
      type: "kv_namespace",
      field: "namespace_id",
    },
    IDENTITY: { label: "the IDENTITY service", type: "service", field: "service" },
    SIGN_IN_PROVIDER: {
      label: "SIGN_IN_PROVIDER, whose change makes every person a new actor",
      type: "plain_text",
      field: "text",
    },
  },
  identity: {
    DB: {
      label: "the DB database, which holds every email actor's account",
      type: "d1",
      field: "id",
    },
    OIDC_ISSUER: {
      label: "OIDC_ISSUER, whose change makes every person a new actor",
      type: "plain_text",
      field: "text",
    },
  },
};

const googleGuards = {
  ...guards.identity,
  HOST_ORIGIN: { label: "the Google callback origin", type: "plain_text", field: "text" },
  OIDC_CLIENT_ID: { label: "the Google client ID", type: "plain_text", field: "text" },
};

/** The value of a guarded binding, `undefined` when there is none, `unreadable` when its shape is unknown. */
function guarded(bindings: readonly Binding[], name: string, guard: Guard) {
  const binding = bindings.find((b) => b.name === name);
  if (binding === undefined) return undefined;
  const value = binding[guard.field];
  return binding.type === guard.type && typeof value === "string" ? value : "unreadable";
}

/**
 * How `to` stands to `from` by version alone; two commits after the same release are unknown,
 * and so is any dirty build, which is no commit.
 */
function order(to: ReleaseTag, from: ReleaseTag): "older" | "newer" | undefined {
  if (to.version === undefined || from.version === undefined || to.dirty || from.dirty) return;
  for (let i = 0; i < 3; i++)
    if (to.version[i] !== from.version[i])
      return to.version[i]! < from.version[i]! ? "older" : "newer";
  if (to.after === from.after) return undefined;
  return to.after ? "newer" : "older";
}

/** The classes a configuration declares for itself: its own bindings' classes and live exports. */
function declaredClasses(config: Wrangler): Set<string> {
  const own = list(record(config["durable_objects"])["bindings"])
    .filter((b) => b["script_name"] === undefined)
    .map((b) => String(b["class_name"]));
  const exported = Object.entries(record(config["exports"]))
    .filter(([, entry]) => record(entry)["state"] !== "deleted")
    .map(([name]) => name);
  return new Set([...own, ...exported]);
}

/**
 * The classes a deployed Worker binds for itself, from its version's `durable_object_namespace`
 * bindings (a `script_name` naming another Worker is that Worker's class), or `unreadable`.
 */
function deployedClasses(bindings: readonly Binding[], worker: string): Set<string> | "unreadable" {
  const classes = new Set<string>();
  for (const b of bindings) {
    if (b.type !== "durable_object_namespace") continue;
    const script = b["script_name"];
    if (typeof b["class_name"] !== "string") return "unreadable";
    if (script === undefined || script === null || script === worker) classes.add(b["class_name"]);
    else if (typeof script !== "string") return "unreadable";
  }
  return classes;
}

type LegacyTag = NonNullable<Config["legacyMigrations"]>[number];

/** What one migration tag does to the class set, in words. */
function describeTag(tag: LegacyTag): string {
  const parts = [
    ...(tag.new_classes ?? []).map((c) => `creates ${c}`),
    ...(tag.new_sqlite_classes ?? []).map((c) => `creates ${c}`),
    ...(tag.renamed_classes ?? []).map((c) => `renames ${c.from} to ${c.to}`),
    ...(tag.transferred_classes ?? []).map((c) => `transfers ${c.from} from ${c.from_script}`),
    ...(tag.deleted_classes ?? []).map((c) => `deletes ${c} and its stored data`),
  ];
  return `${tag.tag} (${parts.join(", ") || "no change"})`;
}

const sameSet = (a: Set<string>, b: Set<string>) =>
  a.size === b.size && [...a].every((x) => b.has(x));
const show = (set: Set<string>) => [...set].toSorted().join(", ") || "none";

/**
 * Each condition the planner refuses on, in words, for verbose plan output.
 * Kept next to planDeploy and drawn from the same guard table, so the two say the same thing.
 */
export function refusalConditions(config: Config, flags: Flags, source: Source): string[] {
  const { worker } = config;
  const identity = identityWorker(config);
  const service = identity?.service;
  const from = config.identity.email?.from;
  const guardedNames = [
    ...Object.keys(guards.host).map((b) => `${b} on ${worker}`),
    ...(service === undefined
      ? []
      : Object.keys(guards.identity).map((b) => `${b} on ${service.worker}`)),
  ];
  return [
    source === "checkout"
      ? "the deployable checkout has uncommitted changes"
      : "the release bundle holds a file its release.json does not list, or one whose digest differs",
    ...(service
      ? [`the Durable Object classes on ${service.worker} differ or cannot be read`]
      : []),
    source === "checkout"
      ? "a deployed revision is not an ancestor of the checkout"
      : "a deployed Worker runs a commit or an untagged version, which only a checkout can place before this release",
    "a configured route belongs to another Worker or is disabled",
    "the identity database contains a migration absent from this release",
    flags.new ? `a Worker named ${worker} exists` : `no Worker named ${worker} exists`,
    "a Worker this run deploys exists with no active deployment (the refusal prints the recovery)",
    "a Worker's traffic is split between versions",
    'any read fails, other than Cloudflare\'s structured "Worker not found" (code 10007), or answers in a shape this release does not read',
    ...(flags.new
      ? [
          ...(config.legacyMigrations === undefined
            ? []
            : ["always: legacyMigrations is set on --new"]),
          config.resources === undefined
            ? `a KV namespace titled ${kvTitle(config)} exists (pin its ID to adopt it)`
            : "resources.oauthKv is not a KV namespace in the account",
          ...(service === undefined
            ? []
            : [
                service.database === undefined
                  ? `a D1 database named ${service.worker} exists (pin its ID to adopt it)`
                  : `${identity?.path}.database is not a D1 database in the account`,
                `a Worker named ${service.worker} exists, without --accept-change`,
              ]),
        ]
      : [
          `a deployed ${worker} or identity Worker carries a newer host-v release tag than this ${source === "checkout" ? "checkout" : "release"}`,
          config.resources === undefined
            ? "always: resources.oauthKv is missing from the file"
            : "resources.oauthKv is not a KV namespace in the account",
          ...(config.tenancy?.google
            ? [
                "when adding Google, the control host cannot confirm that the auth origin is free",
                "when adding Google, the identity Worker already exists without --accept-change, or its D1 name is taken and tenancy.google.service.database is not pinned",
                "when upgrading Google, the identity Worker is missing or tenancy.google.service.database is not pinned to its database",
              ]
            : service === undefined
              ? []
              : [
                  service.database === undefined
                    ? "always: identity.service.database is missing from the file"
                    : "identity.service.database is not a D1 database in the account",
                  `no Worker named ${service.worker} exists (a new identity service is a fresh install, not an upgrade)`,
                ]),
          ...(config.legacyMigrations === undefined
            ? []
            : [
                `${worker}'s migration tag is not the last tag of legacyMigrations (a tag missing from the history, or pending tags)`,
              ]),
          flags.promote
            ? "the only permitted class change is adding the local HostRegistry to the original Artifact and Directory"
            : `the Durable Object classes ${worker} binds differ from the generated ones, or cannot be read (never accepted)`,
          config.tenancy === undefined
            ? `${worker} has a managed binding (never accepted)`
            : config.tenancy.promotion
              ? "promotion is not an explicit one-time transition, or the original routes, storage, identity, secrets or managed zones differ"
              : `${worker}'s MANAGED_DOMAIN, local HOST_REGISTRY, Access provider, deployed Google service, apps domain, trust setting or slug restriction differs or is missing, or a single-host setting is present (never accepted)`,
        ]),
    ...(config.tenancy?.google
      ? [
          "the deployed Google service, callback origin, client ID, issuer or database differs (never accepted)",
        ]
      : []),
    ...(config.tenancy?.organization
      ? [
          `the organization's identity Worker ${config.tenancy.organization.worker} has no active deployment in the account`,
        ]
      : []),
    ...(flags.new
      ? []
      : [
          "PROVISIONING_TOKEN is not a secret or organization sign-in is not both deployed and configured (never accepted)",
        ]),
    ...(config.tenancy && !flags.new
      ? [
          "public websites are turned off on the deployed Worker and tenancy.publicWebsites is omitted (never accepted)",
          "the deployed organization issuer or identity Worker differs or is removed (never accepted)",
        ]
      : []),
    "a generated exports entry deletes a class (never accepted)",
    ...(from === undefined ? [] : [`Email Sending is not enabled for ${senderDomain(from)}`]),
    `a deployed ${guardedNames.join(", ")} differs from the generated one${config.tenancy?.promotion ? " (never accepted)" : ", without --accept-change"}`,
    `a deployed ${guardedNames.join(", ")} binding is in a shape this release does not read (never accepted)`,
    "a required secret is missing on an existing Worker and the command would have to generate it, or an operator-supplied one is in neither the Worker nor this shell",
    "a generated variable has the name of a secret on its Worker",
  ];
}

type Deployed = Extract<WorkerState, { state: "deployed" }>;

function hasBinding(host: Deployed, name: string) {
  return host.secrets.includes(name) || host.bindings.some((binding) => binding.name === name);
}

export const hasGoogle = (host: Deployed) =>
  hasBinding(host, "MANAGED_GOOGLE") || hasBinding(host, "GOOGLE_IDENTITY");

const hasOrganization = (host: Deployed) =>
  hasBinding(host, "MANAGED_ORGANIZATION_ISSUER") || hasBinding(host, "ORGANIZATION_IDENTITY");

// Wrangler retains secrets on upgrade. Enabling organization sign-in must never activate a
// leftover credential, and a visible variable must never be treated as a secret.
function unsafeProvisioningToken(host: Deployed, tenancy: Config["tenancy"]): boolean {
  const name = "PROVISIONING_TOKEN";
  if (!hasBinding(host, name)) return false;
  if (!tenancy?.organization || !hasOrganization(host)) return true;
  return (
    !host.secrets.includes(name) ||
    host.bindings.some((binding) => binding.name === name && binding.type !== "secret_text")
  );
}

/** A partial managed installation is not a static one, even when its class set happens to match. */
function tenancyRefusals(config: Config, host: Deployed, transition: boolean): string[] {
  const { worker, tenancy } = config;
  if (unsafeProvisioningToken(host, tenancy))
    return [
      `${worker}: remove PROVISIONING_TOKEN. Set it as a Worker secret only after installing organization sign-in.`,
    ];
  const domain = host.bindings.find((binding) => binding.name === "MANAGED_DOMAIN");
  const registry = host.bindings.find((binding) => binding.name === "HOST_REGISTRY");
  if (
    !tenancy?.promotion &&
    ["MANAGED_APPS_DOMAIN", "MANAGED_ACCESS_TEAM_DOMAIN", "MANAGED_ACCESS_AUD"].some((name) =>
      hasBinding(host, name),
    )
  )
    return [`${worker}: cannot remove promotion from a Worker with promoted bindings.`];
  if (tenancy === undefined) {
    if (
      hasBinding(host, "MANAGED_DOMAIN") ||
      hasBinding(host, "HOST_REGISTRY") ||
      hasGoogle(host) ||
      hasOrganization(host) ||
      hasBinding(host, "MANAGED_SLUG_SUFFIX") ||
      hasBinding(host, "MANAGED_TRUSTED_APPS")
    )
      return [`${worker}: cannot switch a Worker with managed bindings to a single host.`];
    return [];
  }

  const refusals = [];
  if (!transition && (domain?.type !== "plain_text" || domain["text"] !== tenancy.domain))
    refusals.push(
      `${worker}: MANAGED_DOMAIN is missing or differs. Install managed hosts on a new Worker.`,
    );
  if (
    !transition &&
    (registry?.type !== "durable_object_namespace" ||
      registry["class_name"] !== "HostRegistry" ||
      (registry["script_name"] != null && registry["script_name"] !== worker))
  )
    refusals.push(`${worker}: HOST_REGISTRY must bind this Worker's HostRegistry class.`);
  // A new Google service is opt-in. Once either binding exists, both must match the file.
  if (hasGoogle(host)) {
    const identity = identityWorker(config);
    const origin = host.bindings.find((b) => b.name === "MANAGED_GOOGLE");
    const service = host.bindings.find((b) => b.name === "GOOGLE_IDENTITY");
    if (
      !identity ||
      origin?.type !== "plain_text" ||
      origin["text"] !== identity.host ||
      service?.type !== "service" ||
      service["service"] !== identity.service.worker ||
      (service["environment"] != null && service["environment"] !== "production") ||
      service["entrypoint"] != null
    )
      refusals.push(
        `${worker}: MANAGED_GOOGLE and GOOGLE_IDENTITY must match the deployed Google sign-in service. Removing or rebinding it is refused.`,
      );
  }
  // Organization sign-in is opt-in too, and its issuer names every workspace owner it admitted.
  if (hasOrganization(host)) {
    const { organization } = tenancy;
    const issuer = host.bindings.find((b) => b.name === "MANAGED_ORGANIZATION_ISSUER");
    const service = host.bindings.find((b) => b.name === "ORGANIZATION_IDENTITY");
    if (
      !organization ||
      issuer?.type !== "plain_text" ||
      issuer["text"] !== organization.issuer ||
      service?.type !== "service" ||
      service["service"] !== organization.worker ||
      (service["environment"] != null && service["environment"] !== "production") ||
      service["entrypoint"] != null
    )
      refusals.push(
        `${worker}: MANAGED_ORGANIZATION_ISSUER and ORGANIZATION_IDENTITY must match the deployed organization sign-in. Removing or rebinding it is refused.`,
      );
  }
  if (!transition) {
    for (const [name, expected] of [
      ["MANAGED_SLUG_SUFFIX", tenancy.slugSuffix],
      ["MANAGED_TRUSTED_APPS", tenancy.trustedApps ? "true" : undefined],
      ...(!tenancy.promotion
        ? [
            ["APPS_DOMAIN", config.domains.apps] as const,
            ["HOST_DOMAIN", config.domains.host] as const,
          ]
        : []),
    ] as const) {
      const binding = host.bindings.find((b) => b.name === name);
      if (
        expected === undefined
          ? hasBinding(host, name)
          : binding?.type !== "plain_text" || binding["text"] !== expected
      )
        refusals.push(
          worker + ": " + name + " must match the deployed managed routing configuration.",
        );
    }
  }
  // Wrangler retains secrets across deploys, even those absent from the new configuration.
  for (const name of [
    ...(tenancy.promotion ? [] : ["CREATORS", "IDENTITY"]),
    "SETUP_CODE",
    "CLOUDFLARE_ANALYTICS_TOKEN",
    "AUTH_SECRET",
    "OIDC_CLIENT_SECRET",
    "MANAGED_GOOGLE_HOST",
    "MANAGED_ORGANIZATION_ID",
  ])
    if (hasBinding(host, name))
      refusals.push(`${worker}: remove ${name} before upgrading managed hosts.`);
  return refusals;
}

function promotionRefusals(input: PlanInput, host: Deployed, transition: boolean): string[] {
  const { config, account } = input;
  const { worker, domains, websites, tenancy } = config;
  const refusals: string[] = [];
  const names = [...host.bindings.map((b) => b.name), ...host.secrets];
  if (
    transition &&
    (tenancy?.google ||
      names.some(
        (name) =>
          name.startsWith("MANAGED_") ||
          name === "HOST_REGISTRY" ||
          name === "GOOGLE_IDENTITY" ||
          name === "ORGANIZATION_IDENTITY",
      ))
  )
    refusals.push("Promotion requires a single host without managed bindings or managed Google.");
  if (names.some((name) => name.startsWith("CLOUDFLARE_ANALYTICS_") || name === "DEV_SIGNIN"))
    refusals.push("Remove analytics and development sign-in before promotion.");

  const checkVar = (state: Deployed, name: string, expected: string | undefined) => {
    const b = state.bindings.find((binding) => binding.name === name);
    if (
      expected === undefined
        ? hasBinding(state, name)
        : b?.type !== "plain_text" || b["text"] !== expected
    )
      refusals.push(`${name} must match the original installation.`);
  };
  checkVar(host, "HOST_DOMAIN", domains.host);
  checkVar(host, "APPS_DOMAIN", domains.apps);
  checkVar(host, "APPS_LABEL_SUFFIX", domains.labelSuffix);
  checkVar(
    host,
    "ACCESS_EMAIL_VERIFIED",
    config.identity.access?.emailVerified ? "true" : undefined,
  );
  if (!transition) checkVar(host, "MANAGED_APPS_DOMAIN", tenancy?.promotion?.apps);
  const aliases = host.bindings.find((b) => b.name === "PUBLIC_WEBSITE_HOSTS");
  if (aliases?.type !== "json" || !Bun.deepEquals(aliases["json"], websites))
    refusals.push("PUBLIC_WEBSITE_HOSTS must keep the original website aliases and artifact IDs.");
  const originals = [
    domains.hostRoute === "custom-domain" ? domains.host : domains.host + "/*",
    "*" + domains.labelSuffix + "." + domains.apps + "/*",
    ...Object.keys(websites),
  ];
  if (
    account.extraRoutes.length ||
    originals.some(
      (pattern) => !account.routes.some((r) => r.pattern === pattern && r.owner === worker),
    )
  )
    refusals.push(
      "Promotion must retain the original host, artifact and website routes on their Worker.",
    );

  // Class sets alone cannot detect a renamed binding or two bindings with their classes swapped.
  const local = host.bindings.filter((b) => b.type === "durable_object_namespace");
  const objects = Object.entries({
    ARTIFACTS: "Artifact",
    DIRECTORY: "Directory",
    ...(transition ? {} : { HOST_REGISTRY: "HostRegistry" }),
  });
  if (
    local.length !== objects.length ||
    !objects.every(([name, cls]) =>
      local.some(
        (b) =>
          b.name === name &&
          b["class_name"] === cls &&
          (b["script_name"] == null || b["script_name"] === worker) &&
          (b["environment"] == null || b["environment"] === "production"),
      ),
    )
  )
    refusals.push("Promotion must retain the exact local Durable Object bindings and classes.");

  const service = host.bindings.find((b) => b.name === "IDENTITY");
  if (
    service &&
    ((service["environment"] != null && service["environment"] !== "production") ||
      service["entrypoint"] != null)
  )
    refusals.push("IDENTITY must keep the original production service and default entrypoint.");
  if (config.identity.service && account.identity?.state === "deployed") {
    const id = account.identity;
    checkVar(id, "EMAIL_FROM", config.identity.email?.from);
    checkVar(id, "HOST_ORIGIN", config.identity.oidc ? "https://" + domains.host : undefined);
    checkVar(id, "OIDC_CLIENT_ID", config.identity.oidc?.clientId);
    if (
      config.identity.email &&
      !id.bindings.some((b) => b.name === "EMAIL" && b.type === "send_email")
    )
      refusals.push("The original identity Worker must retain its EMAIL binding.");
  }
  return refusals;
}

/** The same release can still need a deploy after a binding or variable changes. */
function workerMatches(
  state: WorkerState | undefined,
  generated: Wrangler,
  release: string,
  message: string,
) {
  if (state?.state !== "deployed" || state.tag !== release || state.message !== message)
    return false;
  const vars = record(generated["vars"]);
  const live = state.bindings.filter((b) => b.type === "plain_text" || b.type === "json");
  if (
    live.length !== Object.keys(vars).length ||
    !live.every(
      (b) =>
        Object.hasOwn(vars, b.name) &&
        Bun.deepEquals(vars[b.name], b.type === "plain_text" ? b["text"] : b["json"]),
    )
  )
    return false;
  const expected = [
    ...bindingsOf(generated).filter((b) => b.type !== "plain_text"),
    ...list(generated["send_email"]).map((b) => ({ name: b["name"], type: "send_email" })),
    ...list(generated["worker_loaders"]).map((b) => ({
      name: b["binding"],
      type: "worker_loader",
    })),
  ];
  const assets = record(generated["assets"])["binding"];
  if (assets) expected.push({ name: assets, type: "assets" });
  const resources = state.bindings.filter(
    (b) => !["plain_text", "json", "secret_text"].includes(b.type),
  );
  return (
    resources.length === expected.length &&
    expected.every((wanted) =>
      state.bindings.some((actual) =>
        Object.entries(wanted).every(([key, value]) => actual[key] === value),
      ),
    )
  );
}

function classEffect(name: string, state: WorkerState | undefined, generated: Wrangler) {
  const wanted = show(declaredClasses(generated));
  if (state?.state !== "deployed")
    return `${name} Durable Object classes: ${state?.state ?? "absent"} → ${wanted}.`;
  const live = deployedClasses(state.bindings, name);
  return `${name} Durable Object classes: ${live === "unreadable" ? "unknown" : show(live)} → ${wanted}.`;
}

export function planDeploy(input: PlanInput) {
  const { config, flags, account, passThrough } = input;
  const refusals: string[] = [];
  const warnings: string[] = [];
  const steps: Step[] = [];
  const { worker } = config;
  const identity = identityWorker(config);
  const service = identity?.service;
  const host = account.host;
  const promotion = config.tenancy?.promotion;
  const transition =
    !!promotion && host.state === "deployed" && !hasBinding(host, "MANAGED_APPS_DOMAIN");
  if ((flags.new || transition) && config.tenancy?.trustedApps)
    warnings.push(
      "Only run trusted apps on zones shared with sign-in. Sibling origins can set parent-domain cookies. Keep untrusted apps on a separate registered domain.",
    );
  if (transition) {
    warnings.push(
      "Promotion is one-way. The existing OPERATOR_TOKEN will administer every workspace. Rotate it before promotion if anyone outside the deployment team has access.",
    );
    const quota = config.tenancy?.monthlyQuota;
    if (quota)
      warnings.push(
        `The original workspace will share one monthly quota across all its users: creates ${quota.creates ?? "unlimited"}, publishes ${quota.publishes ?? "unlimited"}, upload bytes ${quota.uploadBytes ?? "unlimited"}, app runs ${quota.appRuns ?? "unlimited"}. Set an override after promotion to change it.`,
      );
    const perMinute = config.tenancy?.appRunsPerMinute;
    if (perMinute !== undefined)
      warnings.push(
        `The original workspace will be limited to ${perMinute} app runs per UTC minute across all its users. A workspace override cannot change this limit.`,
      );
  }
  if (flags.promote && (!transition || flags.new || flags.acceptChange))
    refusals.push(
      "--promote is only for a single-host transition, without --new or --accept-change.",
    );
  if (promotion && flags.new)
    refusals.push("Promotion requires an existing single host, not --new.");
  if (transition && !flags.promote)
    refusals.push("Use --promote to promote the existing single host.");
  const pending = input.migrations.filter((m) => !account.applied.includes(m));
  const unknown = account.applied.filter((m) => !input.migrations.includes(m));
  if (unknown.length)
    refusals.push(
      `The identity database has migrations this release cannot read: ${unknown.join(", ")}.`,
    );

  for (const route of account.routes) {
    if (route.owner !== undefined && route.owner !== worker)
      refusals.push(`Route ${route.pattern} belongs to ${route.owner}.`);

    for (const shadow of route.shadows ?? []) {
      const fix =
        route.pattern === config.domains.host
          ? 'Set hostRoute: "zone-route" in the operator file, or remove the other route.'
          : "Remove the other route or choose another website hostname.";
      refusals.push(
        `Route ${shadow.pattern} on Worker ${shadow.worker} takes precedence over custom domain ${route.pattern}. ${fix}`,
      );
    }
  }

  /** A Worker with no active deployment: refuse, and say how to recover it by hand. */
  const undeployed = (name: string) =>
    refusals.push(
      `${name} exists but has no active deployment: a version was uploaded and never deployed. Its secrets belong to the Worker, not to a version, so deploying a version keeps them. List its versions with ${passThrough} versions list --name ${name}, deploy the one you mean with ${passThrough} versions deploy <version-id>@100% --name ${name} --yes, then re-run this command.`,
    );

  // The host Worker exists, or --new says it does not.
  if (host.state === "undeployed") undeployed(worker);
  else if (flags.new && host.state === "deployed")
    refusals.push(
      `A Worker named ${worker} exists in account ${config.account}. --new is only for an installation that does not exist yet; drop it to upgrade.`,
    );
  if (!flags.new && host.state === "absent")
    refusals.push(
      `No Worker named ${worker} in account ${config.account}. Run with --new to install it.`,
    );
  if (flags.new && config.legacyMigrations !== undefined)
    refusals.push(
      "legacyMigrations is an existing Worker's tag history; a new installation is created with exports. Remove it.",
    );

  // Only promotion may add HostRegistry. No change may delete a class or its stored data.
  const deleted = Object.entries(record(input.host["exports"]))
    .filter(([, entry]) => record(entry)["state"] === "deleted")
    .map(([name]) => name);
  if (deleted.length > 0)
    refusals.push(
      `${worker}: exports deletes the Durable Object class ${deleted.join(", ")} and its stored data. This command never deletes a class; do it by hand.`,
    );
  if (!flags.new && host.state === "deployed") {
    refusals.push(...tenancyRefusals(config, host, transition));
    if (config.tenancy) {
      const { refusal, warning } = publicWebsitesChange(
        worker,
        config.tenancy.publicWebsites,
        host.bindings,
      );
      if (refusal) refusals.push(refusal);
      if (warning) warnings.push(warning);
    }
    if (config.tenancy?.google && !hasGoogle(host) && account.authOrigin !== "available")
      refusals.push(
        account.authOrigin === "reserved"
          ? `${worker}: the auth slug is already reserved. Do not enable Google on this domain.`
          : `${worker}: cannot confirm the auth slug is free. Upgrade the control Worker without Google first, then retry.`,
      );
    if (promotion) refusals.push(...promotionRefusals(input, host, transition));
    const legacy = config.legacyMigrations;
    if (legacy !== undefined) {
      const tags = legacy.map((t) => t.tag);
      const tag = host.migrationTag;
      const at = tag === undefined || tag === null ? -1 : tags.indexOf(tag);
      if (tag === undefined)
        refusals.push(`${worker}: its Durable Object migration tag was not read.`);
      else if (at === -1)
        refusals.push(
          `${worker}'s migration tag is ${tag ?? "absent"}, which legacyMigrations (${tags.join(", ")}) does not contain, so Wrangler would apply every tag again. Copy the Worker's own history into legacyMigrations.`,
        );
      else if (at !== tags.length - 1)
        refusals.push(
          `${worker} is at migration tag ${tag}; legacyMigrations would apply ${legacy
            .slice(at + 1)
            .map(describeTag)
            .join(
              "; ",
            )}. This command never changes the class set; apply a class change by hand, outside it.`,
        );
    }
    const deployedSet = deployedClasses(host.bindings, worker);
    const generatedSet = declaredClasses(input.host);
    if (transition && !generatedSet.delete("HostRegistry"))
      refusals.push("Promotion must add HostRegistry.");
    if (deployedSet === "unreadable")
      refusals.push(
        `${worker}: its deployed Durable Object bindings are not in a shape this release reads, so a class change cannot be ruled out.`,
      );
    else if (!sameSet(deployedSet, generatedSet))
      refusals.push(
        `${worker} binds the Durable Object classes ${show(deployedSet)}; this release declares ${show(generatedSet)}. This command never changes the class set; apply a class change by hand, outside it.`,
      );
  }

  if (service && input.identity && account.identity?.state === "deployed") {
    const live = deployedClasses(account.identity.bindings, service.worker);
    if (live === "unreadable" || !sameSet(live, declaredClasses(input.identity)))
      refusals.push(`${service.worker}: its Durable Object class set differs or cannot be read.`);
  }

  // The release, for every existing Worker this run deploys.
  const subject = input.source === "checkout" ? "This checkout" : "This release";
  const release = (name: string, state: WorkerState | undefined) => {
    if (state?.state !== "deployed") return;
    const active = state.tag;
    if (sameRelease(active, input.release)) {
      // The same release from another build: a bundle cannot tell which came first. The same clean
      // commit is the same release, redeployed.
      const deployed = /^bricole-operator deploy of (\S+)/.exec(state.message ?? "")?.[1];
      const same = deployed === input.commit && !deployed.endsWith("-dirty");
      if (input.source === "bundle" && state.message !== input.message && !same)
        refusals.push(
          `${name} runs ${active} built from ${deployed ?? "an unrecorded commit"}, and this release is ${active} built from ${input.commit}; their order cannot be told. Deploy from a checkout of the repository that contains the deployed commit.`,
        );
      return;
    }
    const [from, to] = [parseReleaseTag(active), parseReleaseTag(input.release)];
    const known = from !== undefined && to !== undefined ? order(to, from) : undefined;
    const ancestor = active === undefined ? undefined : input.ancestorOfTarget(active);
    if (known === "older")
      refusals.push(
        `${subject} is ${input.release} and ${name} runs ${active}. Deploying an older release is refused.`,
      );
    else if (ancestor === false)
      refusals.push(
        `${name} runs ${active}, which is not an ancestor of this checkout (${input.release}).`,
      );
    else if (ancestor === undefined && known === undefined) {
      if (input.source === "bundle")
        refusals.push(
          `${name} runs ${active ?? "an untagged version"}, which this release (${input.release}) cannot place before itself. Deploy from a checkout of the repository that contains it, or install the @bricole/operator release it came from.`,
        );
      else if (active !== undefined)
        warnings.push(`${name} runs ${active}; its order relative to ${input.release} is unknown.`);
    } else if (active !== undefined)
      warnings.push(`${name} runs ${active}; this deploy is tagged ${input.release}.`);
  };
  release(worker, host);
  if (service !== undefined) release(service.worker, account.identity);

  // A host upgrade must keep its pinned namespace.
  const oauthKv = config.resources?.oauthKv;
  if (oauthKv === undefined) {
    if (!flags.new)
      refusals.push(
        "resources.oauthKv is required on an upgrade: the ID of the host's OAUTH_KV namespace.",
      );
    else if (account.kv.some((kv) => kv.title === kvTitle(config)))
      refusals.push(
        `A KV namespace titled ${kvTitle(config)} exists. A name does not prove it is this installation's: if an interrupted first run created it, add the ID it printed as resources.oauthKv; otherwise rename or delete it.`,
      );
    else steps.push({ kind: "create-kv", title: kvTitle(config) });
  } else if (!account.kv.some((kv) => kv.id === oauthKv))
    refusals.push(
      `resources.oauthKv ${oauthKv} is not a KV namespace in account ${config.account}.`,
    );

  if (identity !== undefined) {
    const {
      path,
      service: { worker: name, database },
    } = identity;
    // Adding Google to a managed Access deployment installs a new private service, not a new host.
    const installing =
      flags.new ||
      (config.tenancy?.google !== undefined && host.state === "deployed" && !hasGoogle(host));
    if (database === undefined) {
      if (!installing)
        refusals.push(
          `${path}.database is required on an upgrade: the ID of the identity Worker's D1 database.`,
        );
      else if (account.d1.some((db) => db.name === name))
        refusals.push(
          `A D1 database named ${name} exists. A name does not prove it is this installation's: if an interrupted first run created it, add the ID it printed as ${path}.database; otherwise rename or delete it.`,
        );
      else steps.push({ kind: "create-d1", name });
    } else if (!account.d1.some((db) => db.uuid === database))
      refusals.push(
        `${path}.database ${database} is not a D1 database in account ${config.account}.`,
      );

    const state = account.identity;
    if (!state || !input.identity)
      refusals.push(`${name}: identity Worker configuration or account state was not read.`);
    else if (state.state === "undeployed") undeployed(name);
    else if (state.state === "deployed") {
      if (installing && !flags.acceptChange)
        refusals.push(
          `A Worker named ${name} exists. If an interrupted first run of this installation deployed it, re-run with --accept-change; otherwise name another ${path}.worker.`,
        );
    } else if (!installing)
      refusals.push(
        `No identity Worker named ${name} in account ${config.account}. Adding or replacing an identity service is not an upgrade: it is done as a fresh install, with --new and a new worker name.`,
      );
  }

  // The host cannot bind a Worker that is not there, and this command never deploys the adapter.
  const adapter = config.tenancy?.organization?.worker;
  if (adapter !== undefined && account.organization !== "deployed")
    refusals.push(
      `${adapter}: tenancy.organization.worker needs an active deployment in account ${config.account} (${account.organization ?? "not read"}). Deploy the identity adapter first; this command only binds it.`,
    );

  // The sender's domain must already send, since enabling it adds DNS records.
  const from = config.identity.email?.from;
  if (from !== undefined) {
    const domain = senderDomain(from);
    if (account.sender?.domain !== domain || !account.sender.enabled)
      refusals.push(
        `Email Sending is not enabled for ${domain}. Enable it first; it adds DNS records you should see go in: ${passThrough} email sending enable ${domain}`,
      );
  }

  // Nothing that holds data changes without --accept-change.
  const created = (kind: Step["kind"]) =>
    steps.some((s) => s.kind === kind) ? "a resource this run creates" : undefined;
  const compare = (
    role: "host" | "identity",
    name: string,
    state: WorkerState | undefined,
    generated: Wrangler | undefined,
  ) => {
    if (state?.state !== "deployed" || generated === undefined) return;
    const next = bindingsOf(generated);
    const google = role === "identity" && config.tenancy?.google !== undefined;
    for (const [binding, guard] of Object.entries(google ? googleGuards : guards[role])) {
      const current = guarded(state.bindings, binding, guard);
      const wanted =
        guarded(next, binding, guard) ??
        (binding === "OAUTH_KV"
          ? created("create-kv")
          : binding === "DB"
            ? created("create-d1")
            : undefined);
      if (current === "unreadable") {
        refusals.push(
          `${name}: the deployed ${binding} binding is not in a shape this release reads, so a change to ${guard.label} cannot be ruled out.`,
        );
        continue;
      }
      if (current === wanted) continue;
      const change = `${name}: ${guard.label} would change from ${current ?? "(none)"} to ${wanted ?? "(none)"}.`;
      if (promotion)
        refusals.push(`${change} Promoted storage and identity bindings cannot be replaced.`);
      else if (google || (config.tenancy && binding === "SIGN_IN_PROVIDER"))
        refusals.push(
          `${name}: ${binding} differs or is missing. Managed sign-in cannot be rebound.`,
        );
      else if (flags.acceptChange) warnings.push(`${change} Accepted with --accept-change.`);
      else refusals.push(`${change} Re-run with --accept-change if that is meant.`);
    }
  };
  compare("host", worker, host, input.host);
  if (service !== undefined) compare("identity", service.worker, account.identity, input.identity);

  // Secrets, per Worker, inventoried before the first write.
  const secrets = (
    role: "host" | "identity",
    name: string,
    state: WorkerState | undefined,
    generated: Wrangler,
  ): SecretUpload[] => {
    // A Worker with no active deployment is refused above; its secrets were not read.
    if (state?.state === "undeployed") return [];
    const needs = secretNeeds(config, role);
    const required = record(generated["secrets"])["required"];
    for (const key of Array.isArray(required) ? required : [])
      if (!(String(key) in needs))
        throw new Error(
          `${name} requires the secret ${String(key)}, which providers.ts gives no source.`,
        );
    const present = state?.state === "deployed" ? state.secrets : [];
    const isNew = state === undefined || state.state === "absent";
    const uploads: SecretUpload[] = [];
    const set = `${passThrough} secret put`;
    for (const [secret, need] of Object.entries(needs)) {
      if (present.includes(secret)) {
        if (need.from === "file" && flags.acceptChange && !promotion)
          uploads.push({ name: secret, need, reason: "--accept-change" });
        continue;
      }
      if (
        promotion &&
        !isNew &&
        !(
          role === "identity" &&
          config.tenancy?.google &&
          host.state === "deployed" &&
          !hasGoogle(host)
        ) &&
        !(transition && secret.startsWith("MANAGED_ACCESS_"))
      ) {
        refusals.push(`${name}: promotion must retain the deployed ${secret} secret.`);
        continue;
      }
      if (need.from === "environment" && !input.supplied.has(secret)) {
        refusals.push(
          `${name} needs the secret ${secret}: set it in this shell's environment under that name, or on the Worker with ${set} ${secret} --name ${name}.`,
        );
        continue;
      }
      if (isNew) uploads.push({ name: secret, need, reason: "first deploy" });
      else if (need.from === "generated") {
        if (need.once !== true)
          refusals.push(
            `${name} has no ${secret}, and the command never regenerates one. Set it with ${set} ${secret} --name ${name}.`,
          );
      } else uploads.push({ name: secret, need, reason: "missing" });
    }
    const clashes = Object.keys(record(generated["vars"])).filter((key) => present.includes(key));
    for (const clash of clashes)
      refusals.push(
        `${name}: ${clash} is a secret on the Worker and would be deployed as a variable, which deletes the secret.`,
      );
    return uploads;
  };

  if (service !== undefined && input.identity !== undefined) {
    const uploads = secrets("identity", service.worker, account.identity, input.identity);
    if (pending.length) steps.push({ kind: "migrate-d1", worker: service.worker });
    steps.push({ kind: "deploy", role: "identity", worker: service.worker, secrets: uploads });
  }
  const hostUploads = secrets("host", worker, host, input.host);
  steps.push({ kind: "deploy", role: "host", worker, secrets: hostUploads });
  steps.push({ kind: "check", host: config.domains.host });

  if (account.extraRoutes.length)
    warnings.push(`Deployed routes outside the file: ${account.extraRoutes.join(", ")}.`);
  const unchanged =
    !pending.length &&
    !flags.new &&
    warnings.length === 0 &&
    workerMatches(host, input.host, input.release, input.message) &&
    (input.identity === undefined ||
      workerMatches(account.identity, input.identity, input.release, input.message)) &&
    account.routes.every((r) => r.owner === worker) &&
    !steps.some((s) => s.kind === "deploy" && s.secrets.length > 0);
  const verdict = refusals.length
    ? "Refused"
    : transition
      ? `Ready to promote ${config.domains.host} in place. This change is one-way.`
      : flags.new
        ? "Ready to install"
        : unchanged
          ? "Nothing to do"
          : `Ready to upgrade from ${host.state === "deployed" ? (host.tag ?? "(untagged)") : "(absent)"} to ${input.release}`;
  const classes = [classEffect(worker, host, input.host)];
  if (service && input.identity)
    classes.push(classEffect(service.worker, account.identity, input.identity));
  return {
    verdict,
    classes,
    pending,
    refusals,
    warnings,
    steps: refusals.length || unchanged ? [] : steps,
  };
}
