import { artifactNavigation, visitNavigation } from "./artifact-router";
import { api, relayApi } from "./api";
import { bindCopyButtons } from "../common/copy";
import { bindFrame, type Frame, type FrameEvents } from "./frame";
import { watchFrame } from "./frame-status";
import { startPanel } from "./panel/panel";
import { watchPresence } from "./presence";
import { bindProperties } from "./properties";
import { bindShareForm } from "./share";
import { bindSkipFocus } from "./skip";
// oxlint-disable-next-line import/no-unassigned-import -- Vite emits it as the entry's stylesheet in the manifest.
import "./shell.css";

// The shell's entry on the host origin: it binds the channel with the app in the frame
// and runs the comment panel in the card that floats over its edge. The page the host renders is
// complete without it: the frame, who has access and how to connect an agent need no script.

bindCopyButtons();
rememberChoices();
bindShareForm();
bindSkipFocus();

/**
 * A choice the page answers in CSS, such as which agent the reader connects from, is kept for this
 * browser's next page: each `input[type=radio][data-remember]` is restored and saved by its group's
 * name. Storage may be refused or cleared; the page's own default then stands.
 */
function rememberChoices(): void {
  for (const input of document.querySelectorAll<HTMLInputElement>(
    'input[type="radio"][data-remember]',
  )) {
    const key = `bricole:${input.name}`;
    try {
      if (localStorage.getItem(key) === input.value) input.checked = true;
    } catch {
      // No storage: keep what the page checked.
    }
    input.addEventListener("change", () => {
      try {
        localStorage.setItem(key, input.value);
      } catch {
        // No storage: the choice lasts for this page only.
      }
    });
  }
}

{
  const panel = document.querySelector<HTMLElement>(".comments-panel[data-artifact]");
  const frame = document.querySelector<HTMLIFrameElement>("iframe.app-frame[data-app-origin]");
  if (frame !== null) {
    // A share-link visitor's frame: its view is mirrored to the visitor's own
    // address, which keeps the link, and it relays no calls to other artifacts.
    const visit = frame.dataset["visit"];
    watchFrame(frame, visit !== undefined);
    const artifact = frame.dataset["artifact"] ?? "";
    const csrf = document.querySelector<HTMLMetaElement>('meta[name="bricole-csrf"]')?.content;
    const host = api(artifact, csrf);
    bindProperties(host);
    const here = document.querySelector<HTMLElement>(".host-bar .here-button");
    const said = document.querySelector<HTMLElement>(".host-bar .here-said");
    if (here !== null && said !== null) watchPresence(here, said, host.presence);
    let channel: Frame | undefined;
    const events = panel === null ? undefined : panelEvents(panel, artifact, () => channel);
    channel = bindFrame(
      frame,
      frame.dataset["appOrigin"] ?? "",
      artifact,
      visit === undefined
        ? artifactNavigation(artifact, (path) => channel?.restore(path))
        : visitNavigation(visit),
      events,
      frame.dataset["relay"] === "off" ? undefined : relayApi(artifact, csrfToken()),
    );
  }
}

function csrfToken(): string | undefined {
  return document.querySelector<HTMLMetaElement>('meta[name="bricole-csrf"]')?.content;
}

function panelEvents(
  aside: HTMLElement,
  artifact: string,
  frame: () => Frame | undefined,
): FrameEvents | undefined {
  const actions = new Set((aside.dataset["actions"] ?? "").split(" "));
  const mount = document.getElementById("comments-mount");
  const csrf = csrfToken();
  if (mount === null || !actions.has("comments.read")) return;
  const panel = startPanel(
    {
      mount,
      api: api(artifact, csrf),
      actor: aside.dataset["actor"] ?? "",
      revision: Number(aside.dataset["revision"]),
      ...(aside.dataset["base"] === undefined ? {} : { base: Number(aside.dataset["base"]) }),
      canWrite: actions.has("comments.write"),
      canResolve: actions.has("comments.resolve"),
    },
    frame,
  );
  // The card opens on its own when the reader points at something in the app, so a selection's
  // Comment button or a click on a highlight lands in a visible composer or thread.
  const open = () => {
    if (!aside.matches(":popover-open")) aside.showPopover();
  };
  // A manual popover ignores Escape; the card closes on it and hands focus back to the bar.
  aside.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    aside.hidePopover();
    document.querySelector<HTMLElement>('[popovertarget="comments"]')?.focus();
  });
  return {
    ...panel,
    propose: (target, point) => {
      if (!actions.has("comments.write")) return;
      open();
      panel.propose(target, point);
    },
    select: (id) => {
      open();
      panel.select(id);
    },
  };
}
