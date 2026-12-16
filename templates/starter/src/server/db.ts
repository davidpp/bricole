import { drizzle } from "drizzle-orm/durable-sqlite";
import type { Database } from "../schema";

/**
 * What the platform binds as `env.DB`: the artifact's SQLite storage, narrowed to
 * `sql` and `transactionSync`, so receipts, alarms and deleteAll stay out of app code's reach.
 */
export type AppDatabase = Pick<DurableObjectStorage, "sql" | "transactionSync">;

/**
 * Drizzle over `env.DB`. Its durable-sqlite driver is typed for a whole DurableObjectStorage, but it
 * calls only `sql.exec` and `transactionSync` (drizzle-orm 0.45.4, durable-sqlite/session.js), which
 * is exactly what the narrowed binding has. This is the one place that widening is asserted;
 * recheck it when Drizzle is upgraded.
 */
export function database(storage: AppDatabase): Database {
  return drizzle(storage as DurableObjectStorage);
}
