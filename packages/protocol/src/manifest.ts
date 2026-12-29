import { z } from "zod";
import { reservedPathPrefix } from "./constants";
import { ArtifactId, Digest, Revision } from "./ids";
import { ceilings, defaultLimits, derived, formatBytes, formatLimit, type Limits } from "./limits";
import { utf8Length, type Issue } from "./primitives";
import { PropertyFilters } from "./properties";
import { ToolList } from "./tools";

// The bundle an artifact revision is: its files and what the host must know to serve and run them.
// The same shape travels in the publish request, in storage and in every read. It
// names no kind, template or renderer: a one-page site and a server app differ only in their files.

/** What a revision may use. Nothing is bound unless declared. */
export const Binding = z.enum(["database", "files", "live"]);
export type Binding = z.infer<typeof Binding>;

const mebibyte = 1024 * 1024;

/**
 * The publish limits at their compiled defaults, which a host may set otherwise (its GET /api
 * answers the values it enforces), and the fixed bounds of a manifest's fields. Exceeding a
 * publish limit answers 413 too-large; previewBytes is checked by manifestIssues, so it answers
 * 400 like any invalid field.
 */
export const limits = {
  ...defaultLimits.publish,
  statementBytes: ceilings.doStatementBytes.value,
  sourceBytes: 4096,
  pathBytes: 512,
  previewBytes: mebibyte,
  /** A listing request's filters, as JSON: small enough for a form to carry back. */
  listingBytes: 2048,
} as const;

/**
 * The media types a preview may have: raster only, so it never carries script. Exactly
 * these, with at most a plain charset parameter, so the type is always a valid header value.
 */
const previewType = /^image\/(png|jpeg|webp)(; ?charset=[A-Za-z0-9._-]+)?$/i;

// Built from code points, so the source holds no raw control character.
const control = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`,
);

/**
 * A file's place in the bundle: relative and case-sensitive, at most 512 bytes of UTF-8, with no
 * empty, `.` or `..` segment, no backslash and no control character. `__bricole/` is the host's.
 */
export const FilePath = z
  .string()
  .min(1)
  .refine((path) => path.isWellFormed() && utf8Length(path) <= limits.pathBytes, {
    message: "a path is well-formed text of at most 512 bytes",
  })
  .refine((path) => !path.includes("\\") && !control.test(path), {
    message: "a path has no backslash or control character",
  })
  .refine((path) => path.split("/").every((segment) => !["", ".", ".."].includes(segment)), {
    message: "a path is relative, with no empty, . or .. segment",
  })
  .refine((path) => !path.startsWith(reservedPathPrefix), {
    message: `${reservedPathPrefix} is reserved for the host`,
  });

export const ManifestFile = z.object({
  path: FilePath,
  digest: Digest,
  size: z.number().int().nonnegative(),
  type: z
    .string()
    .max(255)
    .regex(/^[\w.+-]+\/[\w.+-]+(\s*;.*)?$/, 'a media type, such as "text/html; charset=utf-8"'),
});
export type ManifestFile = z.infer<typeof ManifestFile>;

export const MigrationEntry = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, "letters, digits, ., _ or -"),
  path: FilePath.refine((path) => path.endsWith(".sql"), { message: "a migration is a .sql file" }),
});
export type MigrationEntry = z.infer<typeof MigrationEntry>;

export const ServerEntry = z.object({
  /** A Workers ES module whose default export has fetch(request, env, ctx). */
  main: FilePath,
  /** The other code files it imports. */
  modules: z.array(FilePath).optional(),
  compatibilityDate: z.iso.date(),
  /** Exact POST routes an explicitly published website accepts without a viewer. */
  publicPostPaths: z
    .array(
      z
        .string()
        .max(limits.pathBytes)
        .regex(/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/)
        .refine(
          (path) => !["mcp", "__bricole"].includes(path.split("/")[1] ?? ""),
          "reserved platform path",
        ),
    )
    .optional(),
});

/**
 * The name of one of an artifact's release channels: a pointer its publishers move to one of its
 * revisions, which instances may follow. `website` is reserved.
 */
export const ReleaseChannel = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,31}$/, "1 to 32 lowercase letters, digits or -, starting with a letter")
  .refine((channel) => channel !== "website", { message: "website is reserved" });
export type ReleaseChannel = z.infer<typeof ReleaseChannel>;

/**
 * The artifact whose released app this revision runs, pinned to one of its revisions or following
 * one of its release channels; exactly one of the two, with no default.
 */
export const BaseRef = z.union(
  [
    z.strictObject({ artifact: ArtifactId, revision: Revision }),
    z.strictObject({ artifact: ArtifactId, channel: ReleaseChannel }),
  ],
  { error: "an artifact and exactly one of revision or channel" },
);
export type BaseRef = z.infer<typeof BaseRef>;

/** The fields a based revision takes from its base, so it may not declare them. */
const fromBase = [
  "entry",
  "fallback",
  "server",
  "bindings",
  "migrations",
  "mcp",
  "tools",
  "listing",
  "skill",
] as const;

export const Manifest = z.strictObject({
  files: z.array(ManifestFile),
  /** The asset served at `/`. */
  entry: FilePath.optional(),
  /** The asset served with 200 to a GET that matches no asset and reaches no server code. */
  fallback: FilePath.optional(),
  /** The asset that pictures this revision, such as on a card listing it. */
  preview: FilePath.optional(),
  server: ServerEntry.optional(),
  bindings: z.array(Binding).optional(),
  /** Ordered SQL files for `database`; the order here is authoritative. */
  migrations: z.array(MigrationEntry).optional(),
  /** `server.main` answers POST /mcp. */
  mcp: z.boolean().optional(),
  /**
   * The build-time tool list, while the isolated probe is unverified. Judged at publish
   * step 8 by toolIssues, so a broken list answers 422 tools-invalid.
   */
  tools: ToolList.optional(),
  /**
   * What the page asks to list of the viewer's artifacts: those matching every `property` filter,
   * or all of them without one. Only a request: the viewer or an admin allows it, and a grant
   * answers only while the head asks for the scope it allowed.
   */
  listing: z
    .strictObject({
      property: PropertyFilters.refine(
        (property) => utf8Length(JSON.stringify(property)) <= limits.listingBytes,
        { message: "listing.property is at most 2 KiB of JSON" },
      ).optional(),
    })
    .optional(),
  /** Provenance the host stores and returns but never reads: at most 4 KiB of JSON. */
  source: z
    .record(z.string(), z.unknown())
    .refine((source) => utf8Length(JSON.stringify(source)) <= limits.sourceBytes, {
      message: "source is at most 4 KiB of JSON",
    })
    .optional(),
  /**
   * The asset that teaches an agent to use this app, named over MCP. The host reads
   * nothing in it but its frontmatter.
   */
  skill: FilePath.optional(),
  /** Run this artifact on another's released app, supplying only its own files. */
  base: BaseRef.optional(),
});
export type Manifest = z.infer<typeof Manifest>;

/** A migration as history compares it: its name and its file's digest. */
export const FileRef = z.object({ name: z.string(), digest: Digest });
export type FileRef = z.infer<typeof FileRef>;

export const AppliedMigration = FileRef.extend({ appliedAt: z.iso.datetime() });
export type AppliedMigration = z.infer<typeof AppliedMigration>;

/** The files only code and schema use: never served. */
export function codePaths(manifest: Pick<Manifest, "server" | "migrations">): ReadonlySet<string> {
  return new Set([
    ...(manifest.server === undefined
      ? []
      : [manifest.server.main, ...(manifest.server.modules ?? [])]),
    ...(manifest.migrations ?? []).map((migration) => migration.path),
  ]);
}

/**
 * Why a manifest breaks the validity rules, or [] when it holds. A create may also send
 * the empty bundle, and provisions nothing: no server, bindings, migrations or mcp. A based
 * manifest is the third case, at create and publish alike: its own files, preview and source, and
 * nothing its base supplies. Limits are
 * checked apart, by `exceededLimit`, because they answer 413 rather than 400.
 */
export function manifestIssues(manifest: Manifest, purpose: "create" | "publish"): Issue[] {
  const issues: Issue[] = [];
  const issue = (path: string, message: string) =>
    issues.push({ path: `manifest.${path}`, message });
  const paths = new Set<string>();
  manifest.files.forEach((file, index) => {
    if (paths.has(file.path)) issue(`files.${index}.path`, `${file.path} is listed twice`);
    paths.add(file.path);
  });
  if (manifest.base !== undefined) {
    for (const field of fromBase)
      if (manifest[field] !== undefined)
        issue(
          field,
          "A revision with a base takes this from the base. Remove it, or remove base to publish your own app.",
        );
    previewIssues(manifest, paths, issue);
    return issues;
  }
  const code = codePaths(manifest);
  const isAsset = (path: string) => paths.has(path) && !code.has(path);
  const bindings = manifest.bindings ?? [];
  if (new Set(bindings).size !== bindings.length) issue("bindings", "a binding is declared twice");
  const empty = manifest.files.length === 0 && manifest.entry === undefined;

  if (manifest.entry !== undefined && !isAsset(manifest.entry))
    issue("entry", `entry names ${manifest.entry}, which is not an asset in files`);
  if (manifest.fallback !== undefined && !isAsset(manifest.fallback))
    issue("fallback", `fallback names ${manifest.fallback}, which is not an asset in files`);
  previewIssues(manifest, new Set([...paths].filter(isAsset)), issue);
  if (manifest.skill !== undefined && !isAsset(manifest.skill))
    issue("skill", `skill names ${manifest.skill}, which is not an asset in files`);
  if (manifest.server !== undefined) {
    for (const [at, path] of [
      ["server.main", manifest.server.main] as const,
      ...(manifest.server.modules ?? []).map(
        (module, i) => [`server.modules.${i}`, module] as const,
      ),
    ])
      if (!paths.has(path)) issue(at, `${path} is not in files`);
  }
  (manifest.migrations ?? []).forEach((migration, index) => {
    if (!paths.has(migration.path))
      issue(`migrations.${index}.path`, `${migration.path} is not in files`);
  });
  if ((manifest.migrations ?? []).length > 0 && !bindings.includes("database"))
    issue("migrations", "migrations need the database binding");
  if (manifest.mcp === true && manifest.server === undefined)
    issue("mcp", "mcp needs server: only server code answers /mcp");
  if (manifest.tools !== undefined && manifest.mcp !== true) issue("tools", "tools need mcp");

  if (purpose === "create") {
    if (manifest.server !== undefined)
      issue("server", "create a server app empty or static, then publish its server");
    if (bindings.length > 0)
      issue("bindings", "a create provisions nothing: publish bindings after it");
    if (manifest.mcp === true) issue("mcp", "a create registers no tools: publish mcp after it");
    if (!empty && manifest.entry === undefined)
      issue("entry", "a static bundle needs an entry asset");
  } else if (manifest.server === undefined) {
    if (manifest.entry === undefined)
      issue("entry", "a revision without server code needs an entry asset");
    if (bindings.some((binding) => binding !== "live"))
      issue("bindings", "a revision without server code may declare only live");
  }
  return issues;
}

/** Why `preview` does not name a raster image of at most 1 MiB among `assets`. */
function previewIssues(
  manifest: Manifest,
  assets: ReadonlySet<string>,
  issue: (path: string, message: string) => void,
): void {
  if (manifest.preview === undefined) return;
  const file = manifest.files.find((candidate) => candidate.path === manifest.preview);
  if (file === undefined || !assets.has(file.path))
    issue("preview", `preview names ${manifest.preview}, which is not an asset in files`);
  else if (!previewType.test(file.type))
    issue(
      "preview",
      `preview ${file.path} is ${file.type}; a preview is exactly image/png, image/jpeg or image/webp, never SVG`,
    );
  else if (file.size > limits.previewBytes)
    issue("preview", `preview ${file.path} is ${file.size} bytes; a preview is at most 1 MiB`);
}

/**
 * The sentence naming the first publish limit a manifest exceeds, or undefined within every
 * limit. A file whose digest `held` says the artifact already stores is not judged against
 * fileBytes: its bytes do not arrive again. Files the host reads whole, its code and its skill,
 * never take the larger bound of an upload in parts.
 */
export function exceededLimit(
  manifest: Manifest,
  publish: Limits["publish"] = defaultLimits.publish,
  held: (digest: Digest) => boolean = () => false,
): string | undefined {
  if (manifest.files.length > publish.filesPerRevision)
    return `A revision lists at most ${formatLimit(publish.filesPerRevision, "count")} files; this one lists ${formatLimit(manifest.files.length, "count")}.`;
  const fileBytes = Math.max(publish.fileBytes, publish.largeFileBytes);
  const large = manifest.files.find((file) => file.size > fileBytes && !held(file.digest));
  if (large !== undefined)
    return `A file is at most ${formatBytes(fileBytes)}; ${large.path} is ${formatBytes(large.size)}.`;
  const whole = codePaths(manifest);
  const heavy = manifest.files.find(
    (file) =>
      (whole.has(file.path) || file.path === manifest.skill) &&
      file.size > (held(file.digest) ? derived.rpcPayloadBytes.value : publish.fileBytes),
  );
  if (heavy !== undefined)
    return `Server code, a migration or a skill is at most ${formatBytes(publish.fileBytes)} a file; ${heavy.path} is ${formatBytes(heavy.size)}.`;
  const total = manifest.files.reduce((sum, file) => sum + file.size, 0);
  if (total > publish.revisionBytes)
    return `A revision's files total at most ${formatBytes(publish.revisionBytes)}; these total ${formatBytes(total)}.`;
  return undefined;
}

/**
 * The runtime's limit on a revision's server code, main and modules together: the code one
 * Worker Loader isolate loads, a ceiling inferred from the Workers size limit.
 */
export function serverCodeExceeded(manifest: Manifest): string | undefined {
  const serverCodeBytes = ceilings.loaderCodeBytes.value;
  if (manifest.server === undefined) return undefined;
  const code = new Set([manifest.server.main, ...(manifest.server.modules ?? [])]);
  const total = manifest.files
    .filter((file) => code.has(file.path))
    .reduce((sum, file) => sum + file.size, 0);
  return total > serverCodeBytes
    ? `A revision's server code, main and modules together, is at most ${formatBytes(serverCodeBytes)}; this one is ${formatBytes(total)}.`
    : undefined;
}
