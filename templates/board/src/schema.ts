// The board's tables, typed for Drizzle. drizzle-kit generates the SQL in drizzle/ from this file;
// every change here is an expand step first (SKILL.md, "Changing the schema").
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const items = sqliteTable(
  "items",
  {
    /** The item's stable id and EntityKey: what comments name it by, and what upsert_items matches on. */
    key: text("key").primaryKey(),
    title: text("title").notNull(),
    /** The act_ ID of the person or agent who owns the item, picked from people.list(); null for nobody. */
    owner: text("owner"),
    /**
     * One of statuses in src/items.ts. The set is checked in code, not by a CHECK constraint, so a
     * new status is a code change and never a table rebuild.
     */
    status: text("status").notNull(),
    note: text("note"),
    /** The act_ ID that added it: they, and the board's Owners, may change it later. */
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("items_status").on(table.status)],
);
