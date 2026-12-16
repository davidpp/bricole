// The host's components the panel draws, by the class names of apps/host/src/edge/shell/ui/, whose
// sheets the artifact page inlines (renderDocument). The shell builds this DOM in the browser and
// may not import the host, so these names are the seam: one renamed in ui/ is renamed
// here. Nothing checks it, since the host's unstyled-class test sees only server-rendered markup.

/** ui/button.ts: ink primary, outlined secondary, quiet ghost; small is 32px. */
export function buttonClass(tone: "primary" | "secondary" | "quiet", small = false): string {
  const name = { primary: "action", secondary: "secondary", quiet: "quiet" }[tone];
  return small ? `${name} is-small` : name;
}

/** ui/field.ts: input() and select(), a 40px text field. */
export const inputClass = "input";

/** ui/avatar.ts: avatar(), a 24px ink disc, squared for an agent; and actorKind(). */
export const avatarClass = (agent: boolean) => (agent ? "avatar is-agent" : "avatar");
export const actorKindClass = "actor-kind";

/** ui/empty.ts: empty(), a dashed box saying what will appear and how. */
export const emptyClass = "empty";
