import type { Issue, Manifest } from "@bricole/protocol";

// The base rules that need nothing but manifests and times: which revision may be a base, what an
// instance serves (its effective manifest), which of its paths a base revision takes, and when a
// follower asks its base where a channel points again.

/**
 * Whether a revision may be released, and so become a base: stored, not the empty bundle and not
 * itself based (depth is one).
 */
export function isReleasable(manifest: Pick<Manifest, "files" | "base">): boolean {
  return manifest.base === undefined && manifest.files.length > 0;
}

/**
 * What an instance serves and runs: the base revision's manifest with the instance's own files
 * added. The app's fields (entry, fallback, server, bindings, migrations, mcp, tools, listing and
 * skill) are the base's; `preview` is the instance's when it sets one; `source` and `base` are the
 * instance's. A path both define is the base's: `shadowed` lists the
 * instance's paths that are stored and not served.
 */
export function effectiveManifest(
  own: Manifest,
  base: Manifest,
): { readonly manifest: Manifest; readonly shadowed: readonly string[] } {
  const taken = new Set(base.files.map((file) => file.path));
  const shadowed = own.files.filter((file) => taken.has(file.path)).map((file) => file.path);
  const { preview: basePreview, source: _baseSource, ...app } = base;
  const preview = own.preview ?? basePreview;
  return {
    manifest: {
      ...app,
      files: [...base.files, ...own.files.filter((file) => !taken.has(file.path))],
      ...(preview === undefined ? {} : { preview }),
      ...(own.source === undefined ? {} : { source: own.source }),
      ...(own.base === undefined ? {} : { base: own.base }),
    },
    shadowed,
  };
}

/** At publish, an instance may not ship a path its resolved base revision defines. */
export function baseCollisions(own: Manifest, base: Pick<Manifest, "files">): Issue[] {
  const taken = new Set(base.files.map((file) => file.path));
  return own.files.flatMap((file, index) =>
    taken.has(file.path)
      ? [
          {
            path: `manifest.files.${index}.path`,
            message: `${file.path} is a file of the base, which serves it; rename yours`,
          },
        ]
      : [],
  );
}

/** How long a follower trusts what it last learned of its channel. */
export const channelMemoryMs = 60_000;

/** Whether a follower that last asked at `checkedAt` asks its base again at `now`. */
export function channelStale(checkedAt: number | undefined, now: number): boolean {
  return checkedAt === undefined || now - checkedAt >= channelMemoryMs;
}
