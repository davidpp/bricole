// Where a reference to another artifact opens. A reference names an artifact and
// optionally one of its things, `bricole://<art_id>` or `bricole://<art_id>/<key>`, and no host:
// the host's origin is deployment configuration, which the page learns from /__bricole/context.

// Matched by hand rather than parsed with URL: browsers disagree on non-special schemes, and a
// reference is content someone typed. The id is the protocol's ArtifactId; the key, the protocol's
// EntityKey, up to 128 characters (packages/protocol/src/ids.ts), written out because that is Zod.
const reference = /^bricole:\/\/(art_[a-z2-7]{26})(?:\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127})?$/;

/** Whether `ref` is a reference, the rule `linkTo` follows, for app code that stores one. */
export function isReference(ref: string): boolean {
  return reference.test(ref);
}

/**
 * The shell's URL for `ref` on the host at `shellOrigin`, or undefined when `ref` is not a
 * reference. A reference to a thing opens its artifact until the host resolves keys.
 */
export function linkTo(shellOrigin: string, ref: string): string | undefined {
  const id = reference.exec(ref)?.[1];
  return id === undefined ? undefined : new URL(`/a/${id}`, shellOrigin).href;
}
