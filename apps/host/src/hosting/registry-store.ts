import type { Result } from "@bricole/protocol";
import { z } from "zod";
import { applyMigrations } from "../object/sqlite-migrations";
import { hostId, registryKey, verifiedDomain } from "./company";
import { companyDomain } from "./dns";
import { originalId } from "./promotion";
import {
  googleClaims,
  googleIssuer,
  googleReady,
  reservedOrigin,
  routedSlug,
  type GoogleProof,
  type Workspace,
} from "./google";
import { organizationIssuer, organizationReady } from "./organization";

const migrations = [
  `CREATE TABLE hosts (
    id TEXT NOT NULL PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    external_id TEXT NOT NULL UNIQUE,
    owner_issuer TEXT NOT NULL,
    owner_subject TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'suspended'))
  )`,
  `CREATE TABLE domain_challenges (
    domain TEXT NOT NULL,
    external_id TEXT NOT NULL,
    value TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY(domain, external_id)
  )`,
  `CREATE TABLE verified_domains (
    domain TEXT NOT NULL PRIMARY KEY,
    external_id TEXT NOT NULL UNIQUE
  )`,
  "ALTER TABLE hosts ADD COLUMN company_domain TEXT",
  "ALTER TABLE hosts ADD COLUMN admission TEXT CHECK (admission IN ('domain','invited'))",
  "ALTER TABLE hosts ADD COLUMN default_role TEXT CHECK (default_role IN ('member','creator'))",
  "CREATE UNIQUE INDEX company_host ON hosts(company_domain)",
  "CREATE INDEX personal_hosts ON hosts(owner_subject, owner_issuer)",
  `CREATE TABLE invitations (
    host_id TEXT NOT NULL REFERENCES hosts(id),
    email TEXT NOT NULL,
    PRIMARY KEY(host_id, email)
  )`,
  "ALTER TABLE hosts ADD COLUMN origin_label TEXT CHECK (origin_label IS NULL OR origin_label = 'slug')",
  // An organization host has no owner: owner_subject is empty and owner_issuer is its bound issuer.
  "ALTER TABLE hosts ADD COLUMN kind TEXT CHECK (kind IS NULL OR (kind = 'organization' AND owner_subject = '' AND company_domain IS NULL))",
  "ALTER TABLE hosts ADD COLUMN email_domain TEXT CHECK (email_domain IS NULL OR (company_domain IS NULL AND admission IS NULL AND kind IS NULL AND default_role IS NOT NULL))",
  "CREATE INDEX email_hosts ON hosts(email_domain)",
  // Roles, actions and results are closed in code, so a new word needs no table rebuild.
  `CREATE TABLE audit (
    seq INTEGER PRIMARY KEY,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    role TEXT NOT NULL,
    action TEXT NOT NULL,
    host_id TEXT,
    result TEXT
  )`,
];

export function migrateRegistry(storage: DurableObjectStorage): void {
  applyMigrations(storage, migrations, "host registry");
}

export const hostSlug = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
  .refine((s) => s !== "control");

const admissionMode = z.enum(["domain", "invited"]);
const role = z.enum(["member", "creator"]);
export const defaultRoleChange = z.strictObject({ defaultRole: role });
export type DefaultRole = z.infer<typeof role>;
const policy = z.strictObject({
  domain: companyDomain,
  admission: admissionMode.default("domain"),
  defaultRole: role.default("member"),
});
const emailPolicy = z.strictObject({
  emailDomain: companyDomain,
  defaultRole: role.default("member"),
});
const reservation = z.strictObject({
  externalId: registryKey,
  slug: hostSlug,
  ownerSubject: registryKey.optional(),
  originLabel: z.literal("slug").optional(),
});
export const provisionInput = reservation
  .extend({
    google: z.union([policy, emailPolicy, z.strictObject({})]).optional(),
    organization: z.strictObject({ issuer: organizationIssuer }).optional(),
  })
  .refine(({ originLabel, slug }) => !originLabel || (slug.length <= 23 && !slug.includes("--")))
  .refine(
    ({ google, ownerSubject }) =>
      !google || (ownerSubject !== undefined && /^[!-~]{1,255}$/.test(ownerSubject)),
  )
  // Exactly one authority admits people: a reserved owner, or the organization's issuer.
  .refine(({ google, organization, ownerSubject }) =>
    organization ? !google && ownerSubject === undefined : ownerSubject !== undefined,
  );

const identity = {
  ownerIssuer: registryKey,
  id: hostId.refine((id) => id !== originalId),
  status: z.enum(["active", "suspended"]),
};
const storedHost = provisionInput.safeExtend(identity);
const storedRow = reservation.extend({
  ...identity,
  ownerSubject: z.string(),
  kind: z.literal("organization").nullable(),
  originLabel: z.literal("slug").nullable(),
  domain: companyDomain.nullable(),
  emailDomain: companyDomain.nullable(),
  admission: admissionMode.nullable(),
  defaultRole: role.nullable(),
});

// Inventory and the provisioner's view strip every other field from a full reservation.
export const hostSummary = z.object({
  id: identity.id,
  externalId: registryKey,
  slug: hostSlug,
  status: identity.status,
});
export type HostSummary = z.infer<typeof hostSummary>;

// A stored row is reshaped into the reservation it was made from, then held to the same rules.
function reservationOf(row: z.infer<typeof storedRow>): Record<string, unknown> {
  const { domain, emailDomain, admission, defaultRole, originLabel, kind, ownerSubject, ...rest } =
    row;
  const base = originLabel ? { ...rest, originLabel } : rest;
  if (kind) return { ...base, organization: { issuer: rest.ownerIssuer } };
  const fields = { ...base, ownerSubject };
  if (emailDomain !== null) return { ...fields, google: { emailDomain, defaultRole } };
  if (domain !== null || admission !== null || defaultRole !== null)
    return { ...fields, google: { domain, admission, defaultRole } };
  return fields.ownerIssuer === googleIssuer ? { ...fields, google: {} } : fields;
}

const hostRow = {
  parse: (row: unknown): Host => storedHost.parse(reservationOf(storedRow.parse(row))),
};
const optionalHost = {
  parse: (row: unknown): Host | undefined => (row === undefined ? undefined : hostRow.parse(row)),
};

export type Host = z.infer<typeof storedHost>;
export type Original = { id: typeof originalId; status: Host["status"] };
export type HostKey = { slug: string } | { id: string };
export type Provision = Result<
  { host: Host; created: boolean },
  "invalid-request" | "conflict" | "unverified"
>;

const columns =
  "id, slug, origin_label AS originLabel, external_id AS externalId, owner_issuer AS ownerIssuer, owner_subject AS ownerSubject, status, company_domain AS domain, email_domain AS emailDomain, admission, default_role AS defaultRole, kind";

// The original has no reservation or slug. Its status survives independently of every tenant row.
const originalStatus = "original-status";

export const externalLookup = z.strictObject({ externalId: registryKey });
export type ExternalLookup = z.infer<typeof externalLookup>;

export function findHost(
  storage: DurableObjectStorage,
  where: HostKey | ExternalLookup,
  env: Env,
): Host | Original | undefined {
  if ("id" in where && where.id === originalId) {
    if (!env.MANAGED_APPS_DOMAIN) return undefined;
    const status = identity.status.default("active").parse(storage.kv.get(originalStatus));
    return { id: originalId, status };
  }
  const { sql } = storage;
  if ("externalId" in where) {
    const row = sql.exec(`SELECT ${columns} FROM hosts WHERE external_id = ?`, where.externalId);
    return optionalHost.parse(row.toArray()[0]);
  }
  const row =
    "slug" in where
      ? sql.exec(`SELECT ${columns} FROM hosts WHERE slug = ?`, where.slug)
      : sql.exec(`SELECT ${columns} FROM hosts WHERE id = ?`, where.id);
  return optionalHost.parse(row.toArray()[0]);
}

export function managedTeam(env: Env): string | undefined {
  return env.MANAGED_APPS_DOMAIN === undefined
    ? env.ACCESS_TEAM_DOMAIN
    : env.MANAGED_ACCESS_TEAM_DOMAIN;
}

export function provisionHost(storage: DurableObjectStorage, input: unknown, env: Env): Provision {
  const parsed = provisionInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-request" };
  const { externalId, slug, ownerSubject, google, organization } = parsed.data;
  if (reservedOrigin(env, slug)) return { ok: false, error: "invalid-request" };
  const ownerIssuer = organization ? organization.issuer : google ? googleIssuer : managedTeam(env);
  // An organization host binds the one issuer this deployment verifies, never the Access team.
  const allowed = organization
    ? organizationReady(env) &&
      ownerIssuer === env.MANAGED_ORGANIZATION_ISSUER &&
      ownerIssuer !== managedTeam(env)
    : google
      ? googleReady(env)
      : registryKey.safeParse(ownerIssuer).success && ownerIssuer !== googleIssuer;
  if (!allowed) return { ok: false, error: "invalid-request" };
  const company = google && "domain" in google ? google : undefined;
  const email = google && "emailDomain" in google ? google : undefined;
  const { sql } = storage;
  return storage.transactionSync((): Provision => {
    // Existing reservations, including legacy Access slugs, survive suspension and routing changes.
    const row = sql
      .exec(`SELECT ${columns} FROM hosts WHERE external_id = ? OR slug = ?`, externalId, slug)
      .toArray()[0];
    if (row !== undefined) {
      const existing = hostRow.parse(row);
      const current = existing.google && "domain" in existing.google ? existing.google : undefined;
      const previousEmail =
        existing.google && "emailDomain" in existing.google ? existing.google : undefined;
      if (
        existing.externalId !== externalId ||
        existing.slug !== slug ||
        existing.originLabel !== parsed.data.originLabel ||
        existing.ownerIssuer !== ownerIssuer ||
        existing.ownerSubject !== ownerSubject ||
        (existing.organization === undefined) !== (organization === undefined) ||
        previousEmail?.emailDomain !== email?.emailDomain ||
        previousEmail?.defaultRole !== email?.defaultRole ||
        current?.domain !== company?.domain ||
        current?.admission !== company?.admission ||
        current?.defaultRole !== company?.defaultRole
      )
        return { ok: false, error: "conflict" };
      return { ok: true, value: { host: existing, created: false } };
    }
    if (slug === "auth" || !routedSlug(env, slug)) return { ok: false, error: "invalid-request" };
    const verified = verifiedDomain(sql, externalId);
    if (verified && verified !== company?.domain) return { ok: false, error: "conflict" };
    if (company && !verified) return { ok: false, error: "unverified" };

    const id = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    if (id === originalId) return { ok: false, error: "conflict" };
    const inserted = sql.exec(
      `INSERT INTO hosts (id, slug, external_id, owner_issuer, owner_subject, status, company_domain, admission, default_role, origin_label, kind, email_domain)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?) RETURNING ${columns}`,
      id,
      slug,
      externalId,
      ownerIssuer,
      ownerSubject ?? "",
      company?.domain ?? null,
      company?.admission ?? null,
      company?.defaultRole ?? email?.defaultRole ?? null,
      parsed.data.originLabel ?? null,
      organization ? "organization" : null,
      email?.emailDomain ?? null,
    );
    return { ok: true, value: { host: hostRow.parse(inserted.one()), created: true } };
  });
}

export function setHostStatus(
  storage: DurableObjectStorage,
  id: string,
  status: Host["status"],
  env: Env,
): Host | Original | undefined {
  if (id === originalId) {
    if (!env.MANAGED_APPS_DOMAIN) return undefined;
    storage.kv.put(originalStatus, identity.status.parse(status));
    return { id: originalId, status };
  }
  const updated = storage.sql.exec(
    `UPDATE hosts SET status = ? WHERE id = ? RETURNING ${columns}`,
    status,
    id,
  );
  return optionalHost.parse(updated.toArray()[0]);
}

/**
 * Changes the role a workspace gives people on their first sign-in. Only a workspace that admits
 * people by domain has one, so any other is left alone and answers undefined. People who have
 * already signed in keep the role they hold.
 */
export function setDefaultRole(
  storage: DurableObjectStorage,
  id: string,
  defaultRole: DefaultRole,
): Host | undefined {
  const updated = storage.sql.exec(
    `UPDATE hosts SET default_role = ? WHERE id = ? AND default_role IS NOT NULL RETURNING ${columns}`,
    role.parse(defaultRole),
    id,
  );
  return optionalHost.parse(updated.toArray()[0]);
}

export function admitHost(
  sql: SqlStorage,
  id: string,
  proof: GoogleProof,
  env: Env,
): Workspace | undefined {
  if (!hostId.safeParse(id).success) return undefined;
  return workspaces(sql, proof, env, id)[0];
}

export function discoverHosts(sql: SqlStorage, proof: GoogleProof, env: Env): Workspace[] {
  return workspaces(sql, proof, env);
}

// The same current policy gates discovery and each redemption. Company owners bypass only the invitation.
function workspaces(sql: SqlStorage, proof: GoogleProof, env: Env, id?: string): Workspace[] {
  if (!googleReady(env)) return [];
  const claims = googleClaims.safeParse(proof);
  if (!claims.success) return [];
  const { subject, hostedDomain, email } = claims.data;
  const hd = companyDomain.safeParse(hostedDomain);
  // The address is validated before splitting. A policy matches one exact domain, not its subdomains.
  const emailDomain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  const rows = sql
    .exec(
      `SELECT ${columns} FROM hosts WHERE status = 'active' AND owner_issuer = ?
     AND ((company_domain IS NULL AND email_domain IS NULL AND owner_subject = ?)
       OR company_domain = ? OR email_domain = ?)
     ${id === undefined ? "" : "AND id = ?"} ORDER BY slug`,
      googleIssuer,
      subject,
      hd.success ? hd.data : null,
      emailDomain,
      ...(id === undefined ? [] : [id]),
    )
    .toArray();
  const result: Workspace[] = [];
  for (const row of rows) {
    const host = hostRow.parse(row);
    if (!routedSlug(env, host.slug)) continue;
    const owner = host.ownerSubject === subject;
    const company = host.google && "domain" in host.google ? host.google : undefined;
    if (company) {
      if (verifiedDomain(sql, host.externalId) !== company.domain) continue;
      if (
        !owner &&
        company.admission === "invited" &&
        !sql
          .exec(
            "SELECT 1 FROM invitations WHERE host_id = ? AND email = ?",
            host.id,
            email.toLowerCase(),
          )
          .toArray().length
      )
        continue;
    }
    result.push({
      id: host.id,
      slug: host.slug,
      owner,
      creator:
        !!host.google && "defaultRole" in host.google && host.google.defaultRole === "creator",
    });
  }
  return result;
}
