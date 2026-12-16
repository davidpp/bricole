// The document's tables, typed for Drizzle. drizzle-kit generates the SQL in drizzle/ from this
// file; every change here is an expand step first (SKILL.md, "Changing the schema"). The document
// is one row of settings, its tabs, and one row per top-level block holding that block's node JSON
// in the shape `document.v` names. Every change to a tab's blocks is also a row in `steps`, the
// log that collaboration and history read, with a `snapshots` row of the tab now and then so a
// read at an old rev replays a bounded run of steps. A step or snapshot names the shape it was
// written in, as `document.v` does for the block rows. A snapshot larger than one row holds is kept
// one block per row in `snapshot_blocks`.
import {
  type BaseSQLiteDatabase,
  customType,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

/** Any synchronous Drizzle SQLite database: env.DB on the platform, bun:sqlite in tests. */
export type Database = BaseSQLiteDatabase<"sync", unknown, Record<string, never>>;

export const document = sqliteTable("document", {
  /** Always "doc": an instance holds one document. */
  key: text("key").primaryKey(),
  /** The shape every block row is stored in (src/doc/document.ts, currentVersion). */
  v: integer("v").notNull(),
  /** Goes up by one on every accepted write; a write names the rev it was made against. */
  rev: integer("rev").notNull(),
  lang: text("lang").notNull(),
  textFont: text("text_font").notNull(),
  headingFont: text("heading_font").notNull(),
  wide: integer("wide", { mode: "boolean" }).notNull(),
  /** The act_ ID of the last writer; never sent to a share link's visitor. */
  updatedBy: text("updated_by"),
  updatedAt: text("updated_at").notNull(),
});

export const tabs = sqliteTable(
  "tabs",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    sort: text("sort").notNull(),
    parent: text("parent"),
    /** The document rev at which this tab or its blocks last changed. */
    rev: integer("rev").notNull(),
    /** How many steps the tab's blocks have taken: the collab version a step is posted against. */
    version: integer("version").notNull().default(0),
    /** The rev that deleted the tab, or null. A deleted tab keeps its row and log for history. */
    deleted: integer("deleted"),
  },
  (table) => [index("tabs_parent").on(table.parent)],
);

export const blocks = sqliteTable(
  "blocks",
  {
    /** The block's stable id, unique in the document. */
    id: text("id").primaryKey(),
    tab: text("tab").notNull(),
    /** The block's place in its tab, from 0. */
    position: integer("position").notNull(),
    /** The block's node JSON. */
    node: text("node").notNull(),
  },
  (table) => [index("blocks_tab_position").on(table.tab, table.position)],
);

/** One accepted step: ProseMirror's step JSON, taken by a tab from `version` to `version + 1`. */
export const steps = sqliteTable(
  "steps",
  {
    tab: text("tab").notNull(),
    version: integer("version").notNull(),
    /** The document rev of the write that carried it; one write may carry many steps. */
    rev: integer("rev").notNull(),
    step: text("step").notNull(),
    /** The document shape (`document.v`) the step was written under; rows before it, shape 1. */
    v: integer("v").notNull().default(1),
    /** The page or process that sent it, so a sender recognizes its own steps when they return. */
    client: text("client").notNull(),
    /** The act_ ID of the writer; never sent to a share link's visitor. */
    author: text("author"),
    at: text("at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tab, table.version] }),
    index("steps_rev").on(table.rev),
  ],
);

/** A tab's blocks as they stood at `version`, which the document reached at `rev`. */
export const snapshots = sqliteTable(
  "snapshots",
  {
    tab: text("tab").notNull(),
    version: integer("version").notNull(),
    rev: integer("rev").notNull(),
    /** The document shape (`document.v`) the blocks were written in; rows before it, shape 1. */
    v: integer("v").notNull().default(1),
    /**
     * The tab's top-level blocks as a JSON list of node JSON, or "" when that list is too large for
     * one row and `snapshot_blocks` holds it one block per row.
     */
    blocks: text("blocks").notNull(),
  },
  (table) => [primaryKey({ columns: [table.tab, table.version] })],
);

/** One block of a snapshot too large for one row, at its place in the tab. */
export const snapshotBlocks = sqliteTable(
  "snapshot_blocks",
  {
    tab: text("tab").notNull(),
    version: integer("version").notNull(),
    position: integer("position").notNull(),
    node: text("node").notNull(),
  },
  (table) => [primaryKey({ columns: [table.tab, table.version, table.position] })],
);

/**
 * A page's write of changes that was committed, by the id the page gave it: the same write posted
 * again (its answer was lost) is recognized by its id and changes nothing.
 */
export const writes = sqliteTable("writes", {
  id: text("id").primaryKey(),
  /** The document rev the write made. */
  rev: integer("rev").notNull(),
});

/**
 * An agent's committed call by the `opId` it gave, per caller: the same call sent again answers
 * this first answer and changes nothing (SKILL.md, "Agent tools").
 */
export const agentCalls = sqliteTable(
  "agent_calls",
  {
    /** The caller's act_ ID. */
    by: text("by").notNull(),
    opId: text("op_id").notNull(),
    /** The document rev the call made. */
    rev: integer("rev").notNull(),
    /** The call's answer as JSON, sent again on a replay. */
    ack: text("ack").notNull(),
  },
  (table) => [primaryKey({ columns: [table.by, table.opId] })],
);

/**
 * What a person asked their own agent from the page: write at a line, change a selection, or
 * rewrite it by a preset. Only that person's calls list it; their connected agent answers in place.
 */
export const requests = sqliteTable(
  "requests",
  {
    id: text("id").primaryKey(),
    /** The person who asked, as an act_ ID. */
    by: text("by").notNull(),
    /** write (fill a pending block) or edit (change a range). */
    kind: text("kind").notNull(),
    /** What they asked, in their words, or the preset's words. */
    text: text("text").notNull(),
    /** The preset they picked, if any. */
    preset: text("preset"),
    tab: text("tab").notNull(),
    /** The block the request is about: the pending block to fill, or the block holding the range. */
    block: text("block").notNull(),
    /** The selected words as they stood, and their character range in the block, for an edit. */
    quote: text("quote"),
    start: integer("start"),
    end: integer("end"),
    /** The page's view when it asked, as JSON: mode, tab, the rev it held, unsent edits. */
    context: text("context").notNull(),
    /** The document rev when it asked. */
    rev: integer("rev").notNull(),
    at: text("at").notNull(),
    /** open, done or declined. */
    state: text("state").notNull().default("open"),
    /** The agent's short note when it closed the request, and the rev of its answer. */
    note: text("note"),
    answeredRev: integer("answered_rev"),
    answeredAt: text("answered_at"),
  },
  (table) => [index("requests_by_state").on(table.by, table.state)],
);

/**
 * Bytes as a BLOB. Drizzle's own blob column needs Node's Buffer, which the Worker lacks; both the
 * platform's SQLite and bun:sqlite bind an ArrayBuffer and read back bytes.
 */
const bytes = customType<{ data: Uint8Array; driverData: ArrayBuffer | Uint8Array }>({
  dataType: () => "blob",
  toDriver: (value) =>
    value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer,
  fromDriver: (value) => (value instanceof Uint8Array ? value : new Uint8Array(value)),
});

/**
 * A file people or agents uploaded: an image, an attachment or a chart's CSV. The platform has no
 * file storage for app code yet, so its bytes are rows of
 * `file_chunks` in this database. A file is immutable once complete; new bytes are a new file.
 */
export const files = sqliteTable("files", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** The media type it was uploaded as; what it is served as is decided again on every read. */
  type: text("type").notNull(),
  size: integer("size").notNull(),
  /** A picture's size in pixels, read from its header; null for anything else. */
  width: integer("width"),
  height: integer("height"),
  /** The uploader's claim of which tool call produced the bytes, as JSON, shown to readers. */
  origin: text("origin"),
  /** How many chunks it has, and whether the last has arrived. */
  chunks: integer("chunks").notNull(),
  complete: integer("complete", { mode: "boolean" }).notNull(),
  /** The act_ ID of the uploader; never sent to a share link's visitor. */
  by: text("by"),
  at: text("at").notNull(),
});

/** One piece of a file's bytes, in order from 0. */
export const fileChunks = sqliteTable(
  "file_chunks",
  {
    file: text("file").notNull(),
    seq: integer("seq").notNull(),
    data: bytes("data").notNull(),
  },
  (table) => [primaryKey({ columns: [table.file, table.seq] })],
);

/**
 * Who made each suggestion (src/doc/suggest.ts) and what became of it. The tab holds a
 * suggestion's words as marks naming only its id; this row is the server's record of its author,
 * written when a write first carries the id, so no page can claim a suggestion is someone else's.
 */
export const suggestions = sqliteTable(
  "suggestions",
  {
    id: text("id").primaryKey(),
    /** The tab it was made in. */
    tab: text("tab").notNull(),
    /** The act_ ID of its author; never sent to a share link's visitor. */
    author: text("author"),
    at: text("at").notNull(),
    /** open, accepted, rejected or withdrawn. */
    state: text("state").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: text("decided_at"),
  },
  (table) => [index("suggestions_author").on(table.author)],
);
