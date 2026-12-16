// Each import defines its elements, which upgrades the tags the page wrote.
// oxlint-disable-next-line import/no-unassigned-import -- defines <ui-button>
import "@ui-sdk/web/button";
// oxlint-disable-next-line import/no-unassigned-import -- defines <ui-field> and its parts
import "@ui-sdk/web/field";
// oxlint-disable-next-line import/no-unassigned-import -- defines <ui-input>
import "@ui-sdk/web/input";
// oxlint-disable-next-line import/no-unassigned-import -- defines <ui-radio-group> and its parts
import "@ui-sdk/web/radio";
import { createAgent, registerTools } from "@ui-sdk/web/agent";
import { bindCopyButtons } from "../common/copy";

// People's entry: the listing filter, a new token's Copy button, and UI SDK's Web
// Components with its agent bridge, so an agent in the browser fills People's forms through
// snapshot, query and act instead of driving the DOM.
//
// The marks the page writes are courtesy to a cooperating agent, not a boundary. A step on a control
// inside `data-agent-confirm` (every revoke, disable and self-demotion) carries `step.confirm`, and
// the browser's agent may not take it: the person presses it themselves. `data-agent-hidden` keeps
// the token receipt out of the snapshot. The server's session, CSRF and grant checks decide what any
// request may do, whoever or whatever sends it.

bindCopyButtons();
// Only the list has a filter; the person, confirmation and receipt pages skip the router chunk.
if (document.querySelector("[data-host-filter]"))
  void import("./listing").then(({ bindListing }) => bindListing());

// A form whose role is a UI SDK radio group submits its choice only once the group has upgraded, so
// its submit button is rendered disabled with `data-awaits-upgrade` (uiButtonAwaitingUpgrade), beside
// a note marked the same way that says why. Once the elements are defined, the button turns on and
// the note goes; if this entry never runs, both stay.
void Promise.all(
  ["ui-radio-group", "ui-button"].map((tag) => customElements.whenDefined(tag)),
).then(() => {
  for (const marked of document.querySelectorAll("[data-awaits-upgrade]")) {
    if (marked.localName !== "ui-button") {
      marked.remove();
      continue;
    }
    marked.removeAttribute("data-awaits-upgrade");
    marked.removeAttribute("disabled");
    marked.querySelector("button")?.removeAttribute("disabled");
  }
});

const agent = createAgent();
// registerTools does nothing in a browser without WebMCP (`document.modelContext.registerTool`).
registerTools(agent, { allow: (step) => !step.confirm });
// For the console: `agent.snapshot()`, `await agent.act({ steps })`.
Object.assign(window, { agent });
