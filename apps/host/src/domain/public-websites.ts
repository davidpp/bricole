declare global {
  interface Env {
    /** Whether a managed installation serves public websites: "true" or "false". Absent, it does. */
    readonly MANAGED_PUBLIC_WEBSITES?: string;
  }
}

/**
 * The installation's policy on public websites, or undefined when the value is neither spelling.
 * A caller permits a website only on `true`, so a value nobody can read never opens one.
 */
export function publicWebsites(raw: unknown): boolean | undefined {
  if (raw === undefined || raw === "true") return true;
  return raw === "false" ? false : undefined;
}
