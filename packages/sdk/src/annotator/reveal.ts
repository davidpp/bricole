// Revealing a comment the reader picked in the panel. The page looks for its target; when the
// target is missing or hidden, the app gets to show the view that holds it (its onReveal handler),
// and the page looks again. An app may hide a view rather than unmount it, so a target found but
// not rendered goes to the app as well.

/** How long the page waits on the app's handler before it looks again anyway. */
export const revealDeadline = 4000;

/**
 * The second look, after the app's handler, or the first when it shows the target already.
 * `settled` is false when the handler outlived the deadline, so the answer may not be final.
 */
export async function lookWithApp<Seen>(
  look: () => Seen,
  shows: (seen: Seen) => boolean,
  app: (() => void | Promise<void>) | undefined,
  deadline = revealDeadline,
): Promise<{ seen: Seen; settled: boolean }> {
  const first = look();
  if (app === undefined || shows(first)) return { seen: first, settled: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settled = await Promise.race([
    Promise.resolve()
      .then(app)
      .then(
        () => true,
        (error: unknown) => {
          console.error("the app's onReveal handler failed", error);
          return true;
        },
      ),
    new Promise<boolean>((done) => (timer = setTimeout(done, deadline, false))),
  ]);
  clearTimeout(timer);
  return { seen: look(), settled };
}
