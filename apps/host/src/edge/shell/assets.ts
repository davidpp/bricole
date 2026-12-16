/** The shell's built files, as a host page links them. */
export type ShellAssets = { readonly scriptSrc: string; readonly styleHrefs: readonly string[] };

// The Vite manifest key of a shell entry: its source path inside @bricole/shell, the artifact
// chrome, the library and Connected agents, or People.
type Entry = "src/chrome/shell.ts" | "src/admin/library.ts" | "src/admin/people.ts";

/**
 * The shell's fingerprinted script and stylesheets, read from @bricole/shell's Vite manifest
 * through the ASSETS binding (the host reads the built manifest, never shell source).
 * Undefined when the shell was not built or the manifest has no shell entry. A host page still
 * renders and its links and plain forms work, but what an entry adds does not: the listing filter
 * stays disabled, and People's role forms keep their submit buttons off beside a note saying the
 * page script is needed. Read on each page, not cached in the isolate, so the page never links a
 * file name from an earlier build; ASSETS answers from the same deployment without a network hop.
 * (`wrangler dev` itself may keep serving the previous files until it restarts.)
 */
export async function shellAssets(
  env: Env,
  requestUrl: string,
  entry: Entry = "src/chrome/shell.ts",
): Promise<ShellAssets | undefined> {
  try {
    const response = await env.ASSETS.fetch(new URL("/.vite/manifest.json", requestUrl));
    if (!response.ok) {
      console.warn(`shell manifest answered ${response.status}; serving pages without it`);
      return undefined;
    }
    return shellEntry(await response.json(), entry);
  } catch (error) {
    console.warn("shell manifest unreadable; serving pages without it", error);
    return undefined;
  }
}

/** The shell entry of a parsed Vite manifest, or undefined when it has none. */
export function shellEntry(
  manifest: unknown,
  entry: Entry = "src/chrome/shell.ts",
): ShellAssets | undefined {
  if (typeof manifest !== "object" || manifest === null || !(entry in manifest)) return undefined;
  const chunk = (manifest as Record<string, unknown>)[entry];
  if (typeof chunk !== "object" || chunk === null || !("file" in chunk)) return undefined;
  const { file } = chunk;
  if (typeof file !== "string") return undefined;
  const css = "css" in chunk && Array.isArray(chunk.css) ? chunk.css : [];
  const styles = css.filter((href): href is string => typeof href === "string");
  return { scriptSrc: `/${file}`, styleHrefs: styles.map((href) => `/${href}`) };
}
