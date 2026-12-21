import type { Result } from "@bricole/protocol";
import { day, maxEmailChars } from "@bricole/protocol/constants";
import { z } from "zod";
import { checkTxt, companyDomain, recordName } from "./dns";
import { googleIssuer, googleReady } from "./google";

// External IDs and Access subjects must round-trip through SQLite exactly.
export const registryKey = z
  .string()
  .refine((value) => value.trim().length > 0 && value.isWellFormed() && !value.includes("\0"));
export const hostId = z.string().regex(/^[0-9a-f]{24}$/);
const verifiedAddress = z.email().max(maxEmailChars).toLowerCase();
export const invitation = z.strictObject({ email: z.string().trim().pipe(verifiedAddress) });
export const claim = z.strictObject({ externalId: registryKey, domain: companyDomain });
type Claim = z.infer<typeof claim>;
const actionSchema = z.discriminatedUnion("kind", [
  claim.extend({ kind: z.enum(["challenge", "verify"]) }),
  invitation.extend({ kind: z.enum(["invite", "revoke"]), id: hostId }),
  z.strictObject({ kind: z.literal("list"), id: hostId }),
]);
export type CompanyAction = z.infer<typeof actionSchema>;
type Challenge = Claim & { verified: false; name: string; value: string; expiresAt: number };
type Verified = Claim & { verified: true };
export type CompanyResult = Result<
  Challenge | Verified | { email: string; invited: boolean } | { emails: string[] },
  "conflict" | "invalid-request" | "not-found" | "unavailable" | "unverified"
>;

const conflict = { ok: false, error: "conflict" } as const;
const missing = { ok: false, error: "unverified" } as const;
const pending = z
  .object({
    value: z.string().regex(/^bricole-verification=[a-f0-9]{64}$/),
    expiresAt: z.number().int(),
  })
  .optional();

export function verifiedDomain(sql: SqlStorage, externalId: string): string | undefined {
  const row = sql
    .exec("SELECT domain FROM verified_domains WHERE external_id = ?", externalId)
    .toArray()[0];
  return z.object({ domain: companyDomain }).optional().parse(row)?.domain;
}

function prepare(
  sql: SqlStorage,
  { externalId, domain }: Claim,
  create: boolean,
): Result<Challenge | Verified, "conflict" | "unverified"> {
  const verified = verifiedDomain(sql, externalId);
  if (verified === domain) return { ok: true, value: { externalId, domain, verified: true } };
  if (
    verified ||
    sql.exec("SELECT 1 FROM verified_domains WHERE domain = ?", domain).toArray().length ||
    sql.exec("SELECT 1 FROM hosts WHERE external_id = ?", externalId).toArray().length
  )
    return conflict;

  const now = Date.now();
  const row = sql
    .exec(
      "SELECT value, expires_at AS expiresAt FROM domain_challenges WHERE domain = ? AND external_id = ? AND expires_at > ?",
      domain,
      externalId,
      now,
    )
    .toArray()[0];
  let record = pending.parse(row);
  if (!record) {
    if (!create) return missing;
    sql.exec("DELETE FROM domain_challenges WHERE expires_at <= ?", now);
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    record = { value: "bricole-verification=" + token, expiresAt: now + day };
    sql.exec(
      "INSERT INTO domain_challenges(domain,external_id,value,expires_at) VALUES(?,?,?,?)",
      domain,
      externalId,
      record.value,
      record.expiresAt,
    );
  }
  return {
    ok: true,
    value: { externalId, domain, verified: false, name: recordName(domain), ...record },
  };
}

export async function companyAction(
  storage: DurableObjectStorage,
  input: CompanyAction,
  env: Env,
): Promise<CompanyResult> {
  if (!googleReady(env)) return { ok: false, error: "not-found" };
  const parsed = actionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid-request" };
  const action = parsed.data;
  const { sql } = storage;
  if ("id" in action) {
    const { id } = action;
    const host = sql.exec(
      "SELECT 1 FROM hosts WHERE id = ? AND owner_issuer = ? AND admission = 'invited' AND company_domain IS NOT NULL",
      id,
      googleIssuer,
    );
    if (!host.toArray().length) return { ok: false, error: "not-found" };
    if (action.kind === "list") {
      const rows = sql
        .exec("SELECT email FROM invitations WHERE host_id = ? ORDER BY email", id)
        .toArray();
      return {
        ok: true,
        value: { emails: rows.map((row) => verifiedAddress.parse(row["email"])) },
      };
    }
    const { email } = action;
    const invited = action.kind === "invite";
    if (invited)
      sql.exec(
        "INSERT INTO invitations(host_id,email) VALUES(?,?) ON CONFLICT DO NOTHING",
        id,
        email,
      );
    else sql.exec("DELETE FROM invitations WHERE host_id = ? AND email = ?", id, email);
    return { ok: true, value: { email, invited } };
  }

  const result = storage.transactionSync(() => prepare(sql, action, action.kind === "challenge"));
  if (!result.ok || result.value.verified || action.kind === "challenge") return result;
  const { externalId, domain, value } = result.value;
  const answer = await checkTxt(domain, value);
  if (answer === "unavailable") return { ok: false, error: "unavailable" };
  if (answer !== "match") return missing;

  // DNS yielded control. Recheck both reservations, expiry and the exact challenge inside the write.
  return storage.transactionSync((): CompanyResult => {
    const current = prepare(sql, action, false);
    if (!current.ok || current.value.verified) return current;
    if (current.value.value !== value) return missing;
    sql.exec("INSERT INTO verified_domains(domain,external_id) VALUES(?,?)", domain, externalId);
    sql.exec(
      "DELETE FROM domain_challenges WHERE domain = ? OR external_id = ?",
      domain,
      externalId,
    );
    return { ok: true, value: { externalId, domain, verified: true } };
  });
}
