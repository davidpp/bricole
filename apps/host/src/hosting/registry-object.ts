import { DurableObject } from "cloudflare:workers";
import {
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

  provision(input: unknown): Provision {
    return provisionHost(this.ctx.storage, input, this.env.ACCESS_TEAM_DOMAIN);
  }

  setStatus(id: string, status: Host["status"]): Host | undefined {
    return setHostStatus(this.ctx.storage.sql, id, status);
  }
}
