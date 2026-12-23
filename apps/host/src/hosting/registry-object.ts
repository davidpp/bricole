import {
  beginAudit,
  finishAudit,
  readAudit,
  type AuditIntent,
  type AuditOutcome,
  type AuditPage,
  type AuditQuery,
} from "./audit";
import { companyAction, type CompanyAction, type CompanyResult } from "./company";
import { DurableObject } from "cloudflare:workers";
import { allowStart, brokerFlow, type BrokerAction, type BrokerResult } from "./broker-store";
import type { GoogleProof, Workspace } from "./google";
import { listHosts, type Inventory, type InventoryQuery } from "./inventory";
import {
  admitHost,
  discoverHosts,
  findHost,
  migrateRegistry,
  provisionHost,
  setDefaultRole,
  setHostStatus,
  type DefaultRole,
  type Host,
  type HostKey,
  type ExternalLookup,
  type Original,
  type Provision,
} from "./registry-store";

/** A single authority for a deployment's slug and external ID reservations. */
export class HostRegistry extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateRegistry(ctx.storage);
  }

  lookup(key: HostKey | ExternalLookup): Host | Original | undefined {
    return findHost(this.ctx.storage, key, this.env);
  }

  allowStart(client: string, id?: string, organization = false): boolean {
    return allowStart(this.ctx.storage, client, id, organization);
  }

  broker(action: BrokerAction): BrokerResult {
    return brokerFlow(this.ctx.storage, action);
  }

  discover(proof: GoogleProof): Workspace[] {
    return discoverHosts(this.ctx.storage.sql, proof, this.env);
  }

  admit(id: string, proof: GoogleProof): Workspace | undefined {
    return admitHost(this.ctx.storage.sql, id, proof, this.env);
  }

  company(action: CompanyAction): Promise<CompanyResult> {
    return companyAction(this.ctx.storage, action, this.env);
  }

  provision(input: unknown): Provision {
    return provisionHost(this.ctx.storage, input, this.env);
  }

  setStatus(id: string, status: Host["status"]): Host | Original | undefined {
    return setHostStatus(this.ctx.storage, id, status, this.env);
  }

  setDefaultRole(id: string, role: DefaultRole): Host | undefined {
    return setDefaultRole(this.ctx.storage, id, role);
  }

  inventory(query: InventoryQuery): Inventory {
    return listHosts(this.ctx.storage, query, this.env);
  }

  audit(query: AuditQuery): AuditPage {
    return readAudit(this.ctx.storage, query);
  }

  beginAudit(intent: AuditIntent): number {
    return beginAudit(this.ctx.storage, intent);
  }

  finishAudit(entry: number, outcome: AuditOutcome): void {
    finishAudit(this.ctx.storage, entry, outcome);
  }
}
