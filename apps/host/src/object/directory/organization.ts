import { ActorLabel, formatId } from "@bricole/protocol";
import { minute } from "@bricole/protocol/constants";
import { z } from "zod";
import { selectAccessLink, selectActor } from "./actor-read";
import { setHostRole } from "./actor-write";
import { closeSetup, linkAccess } from "./actors";
import { deleteExpiredSessions, insertAgentToken, insertSession } from "./credential-write";
import { isDisabled, toActor } from "./decode";
import { endCredentials, type Run } from "./revocation";

// Credentials an organization vouches for. The organization decides who may sign in and with which
// role, and is asked again at least every five minutes, so offboarding there needs no call here.

const longestLifetime = 5 * minute;

const OrganizationCredential = z.strictObject({
  issuer: z.string().min(1),
  subject: z.string().min(1),
  label: ActorLabel,
  // Never admin: an organization's workspace has no local administrator.
  role: z.enum(["member", "creator"]),
  expiresAt: z.date(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  kind: z.enum(["session", "agent"]),
});
export type OrganizationCredential = z.infer<typeof OrganizationCredential>;

/**
 * Starts one credential for the actor linked to exactly this issuer and subject, creating it at its
 * first sign-in, and gives the actor the role the organization names now. False, with nothing
 * written, for an issuer other than `issuer`, an end past or over five minutes away, or a disabled
 * actor. A role change ends every earlier credential: roles are read live from the actor, so one
 * kept through a downgrade would regain the old role at the next upgrade.
 */
export function startOrganizationCredential(
  storage: DurableObjectStorage,
  input: OrganizationCredential,
  issuer: string | undefined,
): boolean {
  const parsed = OrganizationCredential.safeParse(input);
  if (!parsed.success || parsed.data.issuer !== issuer) return false;
  const { subject, label, role, expiresAt, digest, kind } = parsed.data;
  const { sql } = storage;
  return storage.transactionSync(() => {
    const at = Date.now();
    const remaining = expiresAt.getTime() - at;
    if (remaining <= 0 || remaining > longestLifetime) return false;
    const now = new Date(at).toISOString();
    const linked = toActor(selectAccessLink(sql, issuer, subject));
    if (linked !== undefined) {
      const row = selectActor(sql, linked.id);
      if (row === undefined || isDisabled(row)) return false;
      if (linked.hostRole !== role) {
        const run: Run = (query, ...bindings) => sql.exec(query, ...bindings).toArray();
        endCredentials(run, linked.id, now);
        setHostRole(sql, linked.id, role);
      }
    }
    const actor = linked ?? linkAccess(storage, issuer, subject, label, role === "creator");
    // The organization decides every role, so nobody may claim this host as its first admin.
    closeSetup(sql, null, now);
    const end = expiresAt.toISOString();
    if (kind === "session") {
      deleteExpiredSessions(sql, now);
      insertSession(sql, digest, actor.id, now, end);
    } else {
      const id = formatId("tok", crypto.getRandomValues(new Uint8Array(26)));
      insertAgentToken(sql, id, digest, actor.id, now, end);
    }
    return true;
  });
}
