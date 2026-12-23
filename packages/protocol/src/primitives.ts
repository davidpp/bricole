import { z } from "zod";
import { scopeNames } from "./constants";

// Text a person or agent writes. A lone UTF-16 surrogate cannot be stored as UTF-8, so SQLite would
// keep U+FFFD in its place and a saved value would no longer read back as it was written.
export const Text = z
  .string()
  .refine((text) => text.isWellFormed(), "must be valid Unicode, with no unpaired surrogate");

/** The UTF-8 length of well-formed text, counted without a TextEncoder so protocol stays runtime-neutral. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * A key the caller picks once per request it means to make, such as a UUID, and sends again with
 * every retry of that same request. A repeat answers what the first attempt stored, so a retry
 * after a lost answer acts once.
 */
export const RequestKey = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,128}$/, "16 to 128 letters, digits, - or _, such as a UUID");

/** Where a request failed: a dotted path into it, and a sentence about that part. */
export const Issue = z.object({ path: z.string(), message: z.string() });
export type Issue = z.infer<typeof Issue>;

/** A grant gives one actor one of these on one artifact; each includes the ones before it. */
export const Role = z.enum(["viewer", "contributor", "editor", "owner"]);
export type Role = z.infer<typeof Role>;

/** What everyone signed in to the workspace may hold without a grant. Publishing and sharing need one. */
export const WorkspaceRole = Role.extract(["viewer", "contributor"]);
export type WorkspaceRole = z.infer<typeof WorkspaceRole>;

/**
 * What a caller may do on one artifact, named by the resource it acts on: `artifact.*` the
 * published artifact and its revisions, `data.*` the records its running app keeps. Code asks for an action, never for a role, so a later
 * per-action permission system changes the host's role-to-action table alone.
 */
export const Action = z.enum([
  "artifact.read",
  "people.list",
  "comments.read",
  "comments.write",
  "comments.resolve",
  "properties.write",
  "data.read",
  "data.write",
  "data.writeAll",
  "artifact.publish",
  "grants.manage",
  /** Publish revisions that name this artifact as their base, and list its releases. */
  "artifact.base",
]);
export type Action = z.infer<typeof Action>;

/** What a delegated token may carry; each action needs exactly one. */
export const Scope = z.enum(scopeNames);
export type Scope = z.infer<typeof Scope>;

const readOnly: ReadonlySet<Action> = new Set([
  "artifact.read",
  "data.read",
  "people.list",
  "comments.read",
]);

/**
 * The scope a delegated token needs for `action`: read for the read-only actions, share for
 * sharing, write for the rest. `artifact.base` is write: it is only used to create or publish.
 */
export function scopeFor(action: Action): Scope {
  if (readOnly.has(action)) return "bricole:read";
  return action === "grants.manage" ? "bricole:share" : "bricole:write";
}
