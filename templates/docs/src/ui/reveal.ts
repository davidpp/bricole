// Revealing a comment from the shell's panel. Versions and the Markdown source view stand in for the
// editor and hold none of its anchors, so before the SDK looks again the page shows the live editor
// on the comment's tab.

/**
 * The tab whose live editor the page shows before a reveal, or null to change nothing: the comment
 * names a tab that is gone (its thread shows detached), or the editor already shows its tab. A
 * comment that names no tab is on the open one.
 */
export function revealTab(at: {
  /** The tab the comment's path names, if any. */
  named: string | null;
  open: string;
  exists: (tab: string) => boolean;
  /** Versions or the source view stands in for the editor. */
  away: boolean;
}): string | null {
  const tab = at.named ?? at.open;
  if (!at.exists(tab)) return null;
  return tab === at.open && !at.away ? null : tab;
}

/** Resolves on the first frame `ready` holds, or false after `frames` frames without it. */
export function untilFrame(ready: () => boolean, frames = 30): Promise<boolean> {
  return new Promise((done) => {
    const look = (left: number) => {
      if (ready()) done(true);
      else if (left === 0) done(false);
      else requestAnimationFrame(() => look(left - 1));
    };
    look(frames);
  });
}
