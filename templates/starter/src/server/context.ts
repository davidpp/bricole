// Who is asking and what they reach: the caller, the app's database and a live notice, built once
// per request for the page's routes and the tools alike.
import { bricole, type Viewer } from "@bricole/sdk/server";
import type { Database } from "../schema";
import { type AppDatabase, database } from "./db";

export type Env = {
  /** The artifact's database, narrowed by the platform to `sql` and `transactionSync`. */
  readonly DB: AppDatabase;
  readonly LIVE?: unknown;
};

export type Context = {
  caller: Viewer;
  db: Database;
  /** Tells every open page on `channel` which keys changed. A wake-up call, never data. */
  notify(channel: string, changed: string[]): Promise<void>;
};

/** The caller of this request, or null when the platform itself calls with no one behind it. */
export function context(request: Request, env: Env): Context | null {
  const { viewer, live } = bricole(request, env);
  if (viewer === null) return null;
  return {
    caller: viewer,
    db: database(env.DB),
    notify: async (channel, changed) => {
      try {
        await live?.publish(channel, { changed });
      } catch {
        // The write stands; open pages catch up on their next load. Log no key or title, only the fact.
        console.error("a live notice could not be published");
      }
    },
  };
}
