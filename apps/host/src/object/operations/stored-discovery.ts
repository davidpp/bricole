import { Discovery, Revision, ToolList, type Action } from "@bricole/protocol";
import { selectRevisionTools } from "../storage/revision-read";
import { readRecordedBase } from "./stored-base";
import { readServedManifest } from "./stored-bundles";
import { registryOf, visibleTools } from "./stored-tools";
import { encode, type Wire } from "./stored-wire";

// What discovery reads of a revision's tool registry: in the same read as the
// caller's grant and the head, so the role, the revision and the tools come from one decision, the
// one stored-tools.ts makes for tools/list too.

/** The tools discovery lists, as its answer carries them: what tools/list would show this caller. */
export const discoveredTools = Discovery.shape.tools.unwrap().shape.list;
export type DiscoveredTools = ReturnType<typeof discoveredTools.parse>;

/**
 * The registry `revision` serves, as stored JSON: its own, or for a based revision the one held
 * with the base revision it serves, as tools/list reads it. Undefined when there is
 * none, or the base revision is not held yet.
 */
function servedRegistry(sql: SqlStorage, revision: number): string | undefined {
  if (readRecordedBase(sql, revision) !== undefined)
    return readServedManifest(sql, Revision.parse(revision))?.base?.held.registry;
  const row = selectRevisionTools(sql, revision);
  const stored = row?.["registry"];
  if (row === undefined) return undefined;
  if (typeof stored !== "string") throw new Error(`revision ${revision}'s registry is not text`);
  return stored;
}

/**
 * Revision `revision`'s tools this caller may see, as wire text, since a tool's schemas are open
 * JSON that RPC's types cannot carry; undefined when the revision serves no registry.
 */
export function readDiscoveredTools(
  sql: SqlStorage,
  revision: number,
  actions: ReadonlySet<Action>,
): Wire<DiscoveredTools> | undefined {
  const stored = servedRegistry(sql, revision);
  if (stored === undefined) return undefined;
  const visible = visibleTools(registryOf(ToolList.parse(JSON.parse(stored))), actions);
  return encode(
    discoveredTools,
    visible.map(({ name, description, inputSchema, pages, meta }) => ({
      name,
      description,
      inputSchema,
      ...(pages === undefined ? {} : { pages }),
      ...(meta === undefined ? {} : { meta }),
    })),
  );
}
