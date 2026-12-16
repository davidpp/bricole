import { keepAliveGap } from "@bricole/protocol/constants";
import type { NamedActor, PresentList } from "@bricole/protocol";
import type { Answer } from "./api";
import { el } from "../common/dom";

// Who else has the artifact open, in the bar beside Share (listPresence). The host keeps no list
// of its own to push, so the shell reads it again every presenceGap while the page is visible, and
// at once when it becomes visible again. A failed or refused read clears the faces and says
// nothing, since nobody is known to have left; a refusal also stops reading, since asking again
// would answer the same.

/** As often as a page using presence sends its keep-alive, so the bar is never more than one behind. */
export { keepAliveGap as presenceGap };

/** Refusals that will not change by asking again on this page. */
const final = new Set([
  "unauthenticated",
  "not-found",
  "forbidden",
  "insufficient_scope",
  "live-off",
]);

/** The faces a bar shows before `+n`: fewer on a phone, where the bar has the least room. */
const shownOn = (narrow: boolean) => (narrow ? 1 : 3);

/** What the bar does with one read. */
export type Reading =
  /**
   * Show these people. `heard` is who they are, by ID, which the status line follows; `said` is
   * its new text, or undefined when the same people are still here.
   */
  | { readonly show: readonly NamedActor[]; readonly heard: string; readonly said?: string }
  /** Clear the faces without a word; `stop` when no later read can answer otherwise. */
  | { readonly clear: true; readonly stop: boolean };

/**
 * Decides what one read changes, given who was last heard here (`heard`, their IDs in order, from
 * the last read that succeeded) and how many they were. The viewer is never listed.
 */
export function reading(
  answer: Answer<PresentList>,
  viewer: string,
  heard: string,
  had: number,
): Reading {
  if (!answer.ok) return { clear: true, stop: final.has(answer.error.code) };
  const show = answer.value.present.filter((actor) => actor.id !== viewer);
  const now = show.map((actor) => actor.id).join(" ");
  if (now === heard) return { show, heard: now };
  const said = show.length > 0 ? sayHere(show) : had > 0 ? "No one else is here now" : "";
  return { show, heard: now, said };
}

const sayHere = (present: readonly NamedActor[]) =>
  `${present.length} here now: ${present.map((actor) => actor.label).join(", ")}`;

const face = (actor: NamedActor) =>
  el(
    "span",
    { class: actor.kind === "agent" ? "face face-agent" : "face" },
    initialOf(actor.label),
  );

export function watchPresence(
  button: HTMLElement,
  said: HTMLElement,
  read: () => Promise<Answer<PresentList>>,
): void {
  const faces = button.querySelector<HTMLElement>(".here-faces");
  const name = button.querySelector<HTMLElement>(".here-name");
  const list = document.querySelector<HTMLElement>("#here-list .menu-list");
  if (faces === null || name === null || list === null) return;
  const viewer = button.dataset["viewer"] ?? "";
  const narrow = matchMedia("(max-width: 40rem)");
  let present: readonly NamedActor[] = [];
  let heard = "";
  let had = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let stopped = false;

  // Faces, names and the button's name follow every read, so a new label or kind shows at once.
  const draw = () => {
    const shown = present.slice(0, shownOn(narrow.matches));
    const more = present.length - shown.length;
    faces.replaceChildren(
      ...shown.map(face),
      ...(more > 0 ? [el("span", { class: "face face-more" }, `+${more}`)] : []),
    );
    list.replaceChildren(
      ...present.map((actor) =>
        el("li", { class: "here-person" }, face(actor), el("span", {}, actor.label)),
      ),
    );
    name.textContent = present.length === 0 ? "" : sayHere(present);
    button.hidden = present.length === 0;
    if (button.hidden) document.getElementById("here-list")?.hidePopover();
  };

  const tick = async () => {
    timer = undefined;
    if (inFlight) return;
    inFlight = true;
    const answer = await read();
    inFlight = false;
    if (stopped) return;
    const next = reading(answer, viewer, heard, had);
    if ("clear" in next) {
      // The last people heard stay known, so the same people back are not announced again.
      present = [];
      stopped = next.stop;
      // Emptied, not reworded: a live region read as empty says nothing.
      said.textContent = "";
    } else {
      present = next.show;
      heard = next.heard;
      had = present.length;
      if (next.said !== undefined) said.textContent = next.said;
    }
    draw();
    schedule();
  };
  const schedule = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (!stopped && document.visibilityState === "visible") timer = setTimeout(tick, keepAliveGap);
  };

  narrow.addEventListener("change", draw);
  // A hidden tab stops reading; showing it again reads at once, then every presenceGap.
  document.addEventListener("visibilitychange", () => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    if (document.visibilityState === "visible") void tick();
  });
  void tick();
}

function initialOf(label: string): string {
  const first = [...label.trim()][0];
  return first === undefined ? "?" : first.toLocaleUpperCase();
}
