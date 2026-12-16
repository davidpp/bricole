// The starter's one table, typed for Drizzle. drizzle-kit generates the SQL in drizzle/ from this
// file; every change here is an expand step first (REFERENCE.md, "Change the schema").
import { type BaseSQLiteDatabase, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Any synchronous Drizzle SQLite database: env.DB on the platform, bun:sqlite in tests. */
export type Database = BaseSQLiteDatabase<"sync", unknown, Record<string, never>>;

export const todos = sqliteTable("todos", {
  /** The todo's EntityKey: what comments name it by, and what save_todos matches on. */
  key: text("key").primaryKey(),
  title: text("title").notNull(),
  /** Who ticked it and when; both null while it is open. */
  doneBy: text("done_by"),
  doneAt: text("done_at"),
  /** The act_ ID that added it. */
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
