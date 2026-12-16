import { el } from "../common/dom";

// What the shell shows over the frame while the artifact opens, and when the host refused to open
// it. The frame's first document is the host's entry page, which posts its ticket to
// the artifact's origin. The shell can read a document in the frame only while it is on the host's
// own origin, so a document it cannot read is the artifact itself: an app need not speak the
// channel for the shell to know it arrived. A host page in the frame that is not the entry's form
// is the entry's refusal, which the shell says again in its own words around the host's.

/**
 * `visit`: the frame is a share-link visitor's. A host page in it then means the visit ended, and
 * the way back is to reload the shell's own address, which still holds the link, rather than to
 * sign in or go to a member's artifacts.
 */
export function watchFrame(frame: HTMLIFrameElement, visit = false): void {
  const shell = frame.parentElement;
  if (shell === null) return;
  const name = frame.title === "" ? "the artifact" : frame.title;
  const status = el(
    "div",
    { class: "frame-status", role: "status" },
    el("span", { class: "frame-progress", "aria-hidden": "true" }),
    el("p", { class: "frame-opening" }, `Opening ${name}…`),
  );
  // `load` waits for every image the artifact loads, so the cover also lifts as soon as the frame
  // holds a document this page cannot read: the artifact can paint as it arrives.
  const opening = () => {
    if (!status.isConnected) shell.append(status);
    const watch = () => {
      if (!status.isConnected) return;
      if (frame.contentDocument === null) return status.remove();
      setTimeout(watch, 100);
    };
    watch();
  };
  opening();

  const settle = () => {
    // Null for a document on another origin: the artifact's own.
    const page = frame.contentDocument;
    if (page === null) return status.remove();
    if (
      page.URL === "about:blank" ||
      page.querySelector('form[action$="/__bricole/enter"]') !== null
    )
      return opening();
    status.remove();
    const problem = visit
      ? ended()
      : refusal(page, () => {
          shell.querySelector(".frame-problem")?.remove();
          opening();
          // Back through the entry page, which signs the frame in again.
          frame.setAttribute("src", frame.getAttribute("src") ?? "");
        });
    // Focus left on the frame or nowhere would sit behind the refusal; the reader lands on the way
    // out of it. Focus anywhere else, such as a draft in the comments, stays where the reader put it.
    const active = document.activeElement;
    const idle = active === null || active === document.body || active === frame;
    shell.append(problem);
    if (idle) problem.querySelector<HTMLElement>(".action")?.focus();
  };
  frame.addEventListener("load", () => {
    shell.querySelector(".frame-problem")?.remove();
    settle();
  });
  settle();
}

/** The host's own page in the frame, restated over it with a way to try again or leave. */
function refusal(page: Document, retry: () => void): HTMLElement {
  const said = [...(page.body?.querySelectorAll("p") ?? [])].map((p) => {
    const copy = document.importNode(p, true);
    // The host's links lead out of the frame; they keep doing so from the shell's page.
    for (const link of copy.querySelectorAll("a")) link.target = "_top";
    return copy;
  });
  const again = el("button", { type: "button", class: "action" }, "Try again");
  again.addEventListener("click", retry);
  return el(
    "div",
    { class: "frame-problem", role: "alert" },
    el("h2", {}, page.title === "" ? "This artifact couldn’t open" : page.title),
    ...said,
    el(
      "div",
      { class: "frame-problem-actions" },
      again,
      el("a", { class: "secondary", href: "/" }, "All artifacts"),
    ),
  );
}

/** A visitor's frame left on a host page: their visit ended, and reopening the link renews it. */
function ended(): HTMLElement {
  const again = el("button", { type: "button", class: "action" }, "Reopen");
  again.addEventListener("click", () => location.reload());
  return el(
    "div",
    { class: "frame-problem", role: "alert" },
    el("h2", {}, "This page needs to reopen"),
    el("p", {}, "Your view of it has ended. Reopen it to keep looking."),
    el("div", { class: "frame-problem-actions" }, again),
  );
}
