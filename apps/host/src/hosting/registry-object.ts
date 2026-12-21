import { companyAction, type CompanyAction, type CompanyResult } from "./company";
import { DurableObject } from "cloudflare:workers";
import { allowStart, brokerFlow, type BrokerAction, type BrokerResult } from "./broker-store";
import type { GoogleProof, Workspace } from "./google";
import {
  admitHost,
  discoverHosts,
  findHost,
  migrateRegistry,
  provisionHost,
  setHostStatus,
  type Host,
  type HostKey,
  type Provision,
} from "./registry-store";

/** A single authority for a deployment's slug and external ID reservations. */
export class HostRegistry extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateRegistry(ctx.storage);
  }

  lookup(key: HostKey): Host | undefined {
    return findHost(this.ctx.storage.sql, key);
  }

  allowStart(client: string, id?: string): boolean {
    return allowStart(this.ctx.storage, client, id);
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

  setStatus(id: string, status: Host["status"]): Host | undefined {
    return setHostStatus(this.ctx.storage.sql, id, status);
  }
}
