// The step log under every write: each accepted change to a tab's blocks is ProseMirror steps,
// appended at the tab's version and stamped with the document rev, the sender and the author. A
// snapshot of the tab every `snapshotEvery` steps keeps a read at an old rev to a short replay.
// Callers check permissions; idProblem is the one rule for block ids every write path checks.
import { and, asc, desc, eq, gte, inArray, lte, notInArray } from "drizzle-orm";
import { Fragment, type Node, Slice } from "prosemirror-model";
import { Step } from "prosemirror-transform";
import { blockJson, collectIds, currentVersion, type NodeJson } from "./doc/document";
import { schema } from "./doc/schema";
import { pictureTypes } from "./pictures";
import { blocks, type Database, files, snapshotBlocks, snapshots, steps, tabs } from "./schema";

/** A transaction or the database itself: both read and write the same way. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0] | Database;

export const snapshotEvery = 100;
/** The most bytes of JSON a snapshot keeps in one row. */
const maxSnapshotBytes = 1024 * 1024;

/** A tab's blocks as the `blocks` table holds them now. */
export function currentBlocks(tx: Tx, tab: string): NodeJson[] {
  return tx
    .select({ node: blocks.node })
    .from(blocks)
    .where(eq(blocks.tab, tab))
    .orderBy(asc(blocks.position))
    .all()
    .map((row) => JSON.parse(row.node) as NodeJson);
}

export const docOf = (list: readonly NodeJson[]): Node =>
  schema.nodeFromJSON({ type: "doc", content: list });

/** Every block id in stored block rows, nested ones included. */
export function idsOf(rows: readonly { node: string }[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) collectIds([JSON.parse(row.node) as NodeJson], ids);
  return ids;
}

/** Every block id in the tabs other than `written`, nested ones included. */
export function idsOutside(tx: Tx, written: readonly string[]): Set<string> {
  return idsOf(
    tx
      .select({ node: blocks.node })
      .from(blocks)
      .where(notInArray(blocks.tab, [...written]))
      .all(),
  );
}

/**
 * The document's one rule for block ids, which step posts, restores and whole-content writes all
 * check: every id in the tabs being written, nested ones included, is used once in the whole
 * document. `written` holds each tab's new blocks, already through checkDoc, which refuses an id
 * twice within one tab. Only ids a tab did not already hold are looked up in the other tabs, so
 * typing reads no other tab. Tabs `gone` (deleted by the same write) hold no ids any more.
 * Answers the problem, or undefined.
 */
export function idProblem(
  tx: Tx,
  written: ReadonlyMap<string, readonly NodeJson[]>,
  gone: readonly string[] = [],
): string | undefined {
  const ids = new Set<string>();
  for (const list of written.values())
    for (const id of collectIds(list, new Set())) {
      if (ids.has(id)) return `The block id ${id} is used twice.`;
      ids.add(id);
    }
  const tabsWritten = [...written.keys()];
  const had = idsOf(
    tx.select({ node: blocks.node }).from(blocks).where(inArray(blocks.tab, tabsWritten)).all(),
  );
  const added = [...ids].filter((id) => !had.has(id));
  if (added.length === 0) return undefined;
  const outside = idsOutside(tx, [...tabsWritten, ...gone]);
  const taken = added.find((id) => outside.has(id));
  return taken === undefined ? undefined : `The block id ${taken} is used twice.`;
}

/** The file a block cites, and whether it must be a picture: images, attachments, charts' CSVs. */
export function fileRefs(doc: Node): { file: string; picture: boolean }[] {
  const found: { file: string; picture: boolean }[] = [];
  doc.descendants((node) => {
    const name = node.type.name;
    if (name === "image" || name === "attachment")
      found.push({ file: String(node.attrs["file"]), picture: name === "image" });
    if (name === "chart") {
      const sources = node.attrs["sources"] as Record<string, { kind?: unknown; file?: unknown }>;
      for (const source of Object.values(sources ?? {}))
        if (source?.kind === "file" && typeof source.file === "string")
          found.push({ file: source.file, picture: false });
    }
    return node.isBlock && !node.isTextblock;
  });
  return found;
}

/**
 * The doc with every attachment that cites a file named and sized from it, where its block has no
 * size yet: an agent's Markdown or keyed block names only the file.
 */
export function withFileFacts(tx: Tx, doc: Node): Node {
  let out = doc;
  doc.descendants((node, pos) => {
    if (node.type.name !== "attachment" || node.attrs["size"] !== 0) return node.isBlock;
    const row = tx
      .select()
      .from(files)
      .where(eq(files.id, String(node.attrs["file"])))
      .get();
    if (row === undefined) return false;
    const name = node.attrs["name"] === "file" || node.attrs["name"] === node.attrs["file"];
    out = out.replace(
      pos,
      pos + node.nodeSize,
      new Slice(
        Fragment.from(
          node.type.create({ ...node.attrs, size: row.size, ...(name ? { name: row.name } : {}) }),
        ),
        0,
        0,
      ),
    );
    return false;
  });
  return out;
}

const use = (ref: { file: string; picture: boolean }) => `${ref.file} ${ref.picture}`;

/**
 * The rule for files every write path checks, as idProblem is for ids: a block that cites a file
 * the tab did not cite before names a complete upload of this document, and an image a picture.
 */
export function fileProblem(tx: Tx, after: Node, before: readonly Node[]): string | undefined {
  // Known by file and use: a file cited as an attachment is checked again once an image cites it.
  const known = new Set(before.flatMap((doc) => fileRefs(doc).map(use)));
  for (const ref of fileRefs(after)) {
    if (known.has(use(ref))) continue;
    const row = tx.select().from(files).where(eq(files.id, ref.file)).get();
    if (row === undefined || !row.complete)
      return `No file ${ref.file} in this document: upload it first.`;
    // The same allowlist the file route serves inline: SVG is an image/ type and never a picture.
    if (ref.picture && !(pictureTypes as readonly string[]).includes(row.type))
      return `File ${ref.file} is not a PNG, JPEG, GIF or WebP picture, so it cannot be an image; attach it instead.`;
  }
  return undefined;
}

/**
 * Writes the tab's version-0 snapshot if it has none: a tab from before the log (S1) or a new one.
 * Its rev is the rev the tab was made or last written at, where its history starts.
 */
export function ensureBase(tx: Tx, tab: string, rev: number, list?: readonly NodeJson[]): void {
  const any = tx
    .select({ version: snapshots.version })
    .from(snapshots)
    .where(eq(snapshots.tab, tab))
    .limit(1)
    .get();
  if (any !== undefined) return;
  writeSnapshot(tx, tab, 0, rev, list ?? currentBlocks(tx, tab));
}

/**
 * Keeps a tab's blocks at `version`: in one row when their JSON fits well under the platform's
 * value limit (2 MB assumed, 8 MB documented), else one row per block, each at most a block's
 * 64 KiB, so a snapshot holds any tab a write may make (2,000 blocks of 64 KiB).
 */
function writeSnapshot(
  tx: Tx,
  tab: string,
  version: number,
  rev: number,
  list: readonly NodeJson[],
): void {
  const text = JSON.stringify(list);
  if (fitsOneRow(text)) {
    tx.insert(snapshots).values({ tab, version, rev, v: currentVersion, blocks: text }).run();
    return;
  }
  tx.insert(snapshots).values({ tab, version, rev, v: currentVersion, blocks: "" }).run();
  list.forEach((node, position) =>
    tx
      .insert(snapshotBlocks)
      .values({ tab, version, position, node: JSON.stringify(node) })
      .run(),
  );
}

const fitsOneRow = (text: string) => new TextEncoder().encode(text).length <= maxSnapshotBytes;

/** A snapshot row's blocks, from the row itself or from its rows in `snapshot_blocks`. */
function snapshotList(tx: Tx, row: { tab: string; version: number; blocks: string }): NodeJson[] {
  if (row.blocks !== "") return JSON.parse(row.blocks) as NodeJson[];
  return tx
    .select({ node: snapshotBlocks.node })
    .from(snapshotBlocks)
    .where(and(eq(snapshotBlocks.tab, row.tab), eq(snapshotBlocks.version, row.version)))
    .orderBy(asc(snapshotBlocks.position))
    .all()
    .map((each) => JSON.parse(each.node) as NodeJson);
}

/** Applies parsed steps to a doc, or names the first that does not apply. */
export function applySteps(doc: Node, list: readonly Step[]): { doc: Node } | { failed: string } {
  let at = doc;
  for (const step of list) {
    const result = step.apply(at);
    if (result.failed !== null || result.doc === null)
      return { failed: result.failed ?? "A step does not apply." };
    at = result.doc;
  }
  return { doc: at };
}

export function parseStep(json: unknown): Step | undefined {
  try {
    return Step.fromJSON(schema, json);
  } catch {
    return undefined;
  }
}

/**
 * Appends steps already checked against the tab at `from`, rewrites the block rows that changed and
 * moves the tab to its new version. Snapshots the result when the last snapshot is far enough back.
 */
export function appendSteps(
  tx: Tx,
  entry: {
    tab: string;
    from: number;
    steps: readonly Step[];
    doc: Node;
    rev: number;
    client: string;
    author: string | null;
    at: string;
  },
): number {
  const { tab, from, rev } = entry;
  entry.steps.forEach((step, index) =>
    tx
      .insert(steps)
      .values({
        tab,
        version: from + index,
        rev,
        v: currentVersion,
        step: JSON.stringify(step.toJSON()),
        client: entry.client,
        author: entry.author,
        at: entry.at,
      })
      .run(),
  );
  const version = from + entry.steps.length;
  writeBlocks(tx, tab, blockJson(entry.doc));
  tx.update(tabs).set({ version, rev }).where(eq(tabs.id, tab)).run();
  const last = tx
    .select({ version: snapshots.version })
    .from(snapshots)
    .where(eq(snapshots.tab, tab))
    .orderBy(desc(snapshots.version))
    .limit(1)
    .get();
  if (version - (last?.version ?? 0) >= snapshotEvery) {
    // Past one row, a tab keeps only its base snapshot, spread over rows, and replays from it,
    // rather than write its whole size again every `snapshotEvery` steps.
    const list = blockJson(entry.doc);
    if (fitsOneRow(JSON.stringify(list))) writeSnapshot(tx, tab, version, rev, list);
  }
  return version;
}

/** Makes the tab's block rows hold `list`, touching only rows whose place or JSON changed. */
export function writeBlocks(tx: Tx, tab: string, list: readonly NodeJson[]): void {
  const stored = new Map(
    tx
      .select()
      .from(blocks)
      .where(eq(blocks.tab, tab))
      .all()
      .map((row) => [row.id, row]),
  );
  const keep = new Set<string>();
  // One statement per block, each under SQLite's statement size on the platform.
  list.forEach((node, position) => {
    const id = String(node.attrs?.["id"]);
    const text = JSON.stringify(node);
    keep.add(id);
    const row = stored.get(id);
    if (row !== undefined && row.position === position && row.node === text) return;
    tx.insert(blocks)
      .values({ id, tab, position, node: text })
      .onConflictDoUpdate({ target: blocks.id, set: { tab, position, node: text } })
      .run();
  });
  for (const id of stored.keys())
    if (!keep.has(id)) tx.delete(blocks).where(eq(blocks.id, id)).run();
}

/**
 * A tab's blocks as they stood at document rev `rev`: the last snapshot at or before it, then the
 * steps after that snapshot written at or before it. Undefined when the tab's history does not
 * reach back that far, or when it did not exist yet.
 */
export function tabAt(tx: Tx, tab: string, rev: number): NodeJson[] | undefined {
  const snapshot = tx
    .select()
    .from(snapshots)
    .where(and(eq(snapshots.tab, tab), lte(snapshots.rev, rev)))
    .orderBy(desc(snapshots.version))
    .limit(1)
    .get();
  if (snapshot === undefined) {
    // A tab with no snapshot has never taken a step: as it is now, since the rev it was written at.
    const row = tx.select().from(tabs).where(eq(tabs.id, tab)).get();
    const based = tx.select().from(snapshots).where(eq(snapshots.tab, tab)).limit(1).get();
    if (row === undefined || based !== undefined || row.rev > rev || row.deleted !== null)
      return undefined;
    return currentBlocks(tx, tab);
  }
  const later = tx
    .select({ step: steps.step, v: steps.v })
    .from(steps)
    .where(and(eq(steps.tab, tab), gte(steps.version, snapshot.version), lte(steps.rev, rev)))
    .orderBy(asc(steps.version))
    .all();
  // A step or snapshot in a newer shape (written before a rollback) is not one this release reads.
  if (snapshot.v > currentVersion || later.some((row) => row.v > currentVersion)) return undefined;
  let doc = docOf(snapshotList(tx, snapshot));
  for (const row of later) {
    const step = parseStep(JSON.parse(row.step));
    const result = step?.apply(doc);
    if (result?.doc == null) return undefined;
    doc = result.doc;
  }
  return blockJson(doc);
}
