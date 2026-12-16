import type { DiscoverInput, DiscoverResult } from "../../object/operations/discover";

/** How long the artifact page waits for an instance's base move before it renders without it. */
export const settleWait = 2500;

/**
 * Discovery for the artifact page: first with the settle that moves an instance to the base
 * revision it should serve, so the page can name the base its frame will run. The
 * settle is best effort: one that fails, or takes longer than `wait`, gives way to discovery
 * without it, and `settled` is false, so the page names no base and the panel takes its first
 * read as the baseline instead. The move itself goes on in the object, and the frame's own
 * request waits for it.
 */
export async function discoverForPage(
  discover: (input: DiscoverInput) => Promise<DiscoverResult>,
  artifact: string,
  wait: number = settleWait,
): Promise<{ readonly found: DiscoverResult; readonly settled: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), wait);
  });
  const settling = discover({ settle: true });
  try {
    const answer = await Promise.race([settling, late]);
    if (answer !== "late") return { found: answer, settled: true };
    console.error(`the base move for ${artifact} took over ${wait} ms; the page names no base`);
  } catch (error) {
    console.error(`the base move for ${artifact} failed; the page names no base`, error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  // Whatever the abandoned settle does later is no one's to handle here.
  settling.catch(() => undefined);
  return { found: await discover({}), settled: false };
}
