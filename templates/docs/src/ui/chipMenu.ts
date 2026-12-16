// The `@` menu: typing @ after a space or at the start of a line lists the people who have access,
// the document's tabs, the person's other artifacts, today's date and a dropdown, filtered by what
// follows the @. Choosing one puts its chip in place of the @word. A space, or a word nothing
// matches, closes it, so a line `@agent <request>` still reaches the agent line's Enter. Its
// "Artifact" entry, or the slash menu's, lists artifacts alone, and says why when none can be
// listed. Drawn by BlockMenu, like the slash menu.
import type { Node } from "prosemirror-model";
import { Plugin, TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { schema } from "../doc/schema";
import { type Choice, type MenuState, menuId } from "./menu";
import { pageContext } from "./blocks";
import { newDropdown, today } from "./commands";
import { suggestingOn } from "./suggesting";

/** A choice, and the chip it puts at `pos` in `doc`, or the artifacts alone for "Artifact". */
type Option = Choice & ({ make(doc: Node, pos: number): Node } | { artifacts: true });

let artifactsOnly = false;
/** Opens the `@` menu at the caret with the person's artifacts alone, as the slash menu's entry does. */
export function linkArtifact(view: EditorView): void {
  artifactsOnly = true;
  view.dispatch(view.state.tr.insertText("@"));
}

function artifactOptions(query: string): Option[] {
  return (pageContext()?.artifacts().list ?? [])
    .filter((artifact) => (artifact.title || "Untitled").toLowerCase().includes(query))
    .slice(0, 8)
    .map((artifact) => ({
      label: artifact.title || "Untitled",
      icon: "artifact",
      detail: "Artifact",
      make: () =>
        schema.nodes["artifact_link"]!.create({
          ref: `bricole://${artifact.id}`,
          title: artifact.title.slice(0, 120),
        }),
    }));
}

function options(query: string): Option[] {
  const page = pageContext();
  const wanted = (words: string) => words.toLowerCase().includes(query);
  if (artifactsOnly) return artifactOptions(query);
  const people: Option[] = (page?.people() ?? [])
    .filter((person) => wanted(person.label))
    .slice(0, 8)
    .map((person) => ({
      label: person.label,
      icon: "person",
      make: () =>
        schema.nodes["mention"]!.create({
          person: person.id,
          name: person.label.slice(0, 120) || "?",
        }),
    }));
  const tabs: Option[] = (page?.tabs() ?? [])
    .filter((tab) => wanted(tab.title || "Untitled"))
    .slice(0, 8)
    .map((tab) => ({
      label: tab.title || "Untitled",
      icon: "tab",
      detail: "Tab",
      make: () => schema.nodes["tab_link"]!.create({ tab: tab.id, title: tab.title.slice(0, 120) }),
    }));
  const chips: Option[] = [
    {
      label: "Today",
      icon: "date",
      detail: "Date",
      keywords: "date today day",
      make: () => today(),
    },
    {
      label: "Dropdown",
      icon: "dropdown",
      detail: "Status",
      keywords: "dropdown status select",
      make: newDropdown,
    },
  ].filter((chip) => wanted(`${chip.label} ${chip.keywords}`));
  const artifact: Option[] = wanted("artifact link page document")
    ? [{ label: "Artifact", icon: "artifact", detail: "Link", artifacts: true }]
    : [];
  return [...people, ...tabs, ...artifactOptions(query), ...chips, ...artifact];
}

export function chipMenu(show: (menu: MenuState | null) => void) {
  let selected = 0;
  let matches: Option[] = [];
  let previous = "";
  let dismissed = false;
  let open = false;
  // Where the @ starts, while the menu is open.
  let from = 0;

  // The @ the artifacts were last listed for, so each opening lists them once.
  let listedFor = -1;

  function insert(view: EditorView, option: Option | undefined) {
    if (option === undefined) return;
    if ("artifacts" in option) {
      // The @word becomes a bare @, and the menu lists artifacts alone.
      artifactsOnly = true;
      const tr = view.state.tr.delete(from + 1, view.state.selection.to);
      view.dispatch(tr.setSelection(TextSelection.create(tr.doc, from + 1)));
      view.focus();
      return;
    }
    const chip = option.make(view.state.doc, from);
    try {
      chip.check();
    } catch {
      return;
    }
    const { to } = view.state.selection;
    view.dispatch(view.state.tr.replaceWith(from, to, [chip, schema.text(" ")]).scrollIntoView());
    view.focus();
  }
  function hide(view: EditorView) {
    artifactsOnly = false;
    if (!open) return;
    open = false;
    show(null);
    view.dom.removeAttribute("aria-activedescendant");
    view.dom.removeAttribute("aria-controls");
  }
  function update(view: EditorView) {
    const { $from, empty } = view.state.selection;
    const before =
      empty &&
      view.editable &&
      !suggestingOn() &&
      view.hasFocus() &&
      $from.parent.inlineContent &&
      !$from.parent.type.spec.code
        ? $from.parent.textBetween(0, $from.parentOffset, undefined, "￼")
        : "";
    const match = /(?:^|\s)@([^\s@]{0,30})$/.exec(before);
    if (!match) {
      previous = "";
      dismissed = false;
      listedFor = -1;
      hide(view);
      return;
    }
    const query = (match[1] ?? "").toLowerCase();
    from = $from.pos - query.length - 1;
    const key = `${from}:${query}`;
    if (previous !== key) {
      selected = 0;
      dismissed = false;
      previous = key;
    }
    if (listedFor !== from) {
      listedFor = from;
      void pageContext()
        ?.loadArtifacts()
        .then(() => {
          if (listedFor === from && !view.isDestroyed) update(view);
        });
    }
    matches = options(query);
    const listed = pageContext()?.artifacts();
    const note = !artifactsOnly
      ? undefined
      : (listed?.refusal ??
        (matches.length === 0
          ? !listed?.listed
            ? "Listing your artifacts…"
            : query === ""
              ? "You have no other artifacts to link yet."
              : "No artifact has that title."
          : undefined));
    if (dismissed || (matches.length === 0 && note === undefined)) {
      hide(view);
      return;
    }
    selected = Math.max(0, Math.min(selected, matches.length - 1));
    open = true;
    const caret = view.coordsAtPos($from.pos);
    view.dom.setAttribute("aria-controls", menuId);
    if (matches.length > 0) view.dom.setAttribute("aria-activedescendant", `${menuId}-${selected}`);
    else view.dom.removeAttribute("aria-activedescendant");
    show({
      entries: matches,
      selected,
      label: artifactsOnly
        ? "Link to an artifact"
        : "Insert a mention, a tab, an artifact, a date or a dropdown",
      note,
      left: caret.left,
      top: caret.top,
      bottom: caret.bottom,
      choose: (index) => insert(view, matches[index]),
    });
  }
  return new Plugin({
    view(view) {
      return {
        update,
        destroy: () => hide(view),
      };
    },
    props: {
      handleDOMEvents: {
        blur: (view) => {
          hide(view);
          return false;
        },
      },
      handleKeyDown(view, event) {
        if (!open || event.isComposing) return false;
        if (event.key === "Escape") {
          dismissed = true;
          hide(view);
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          insert(view, matches[selected]);
          return true;
        }
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
        if (matches.length === 0) return true;
        selected =
          (selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
        update(view);
        return true;
      },
    },
  });
}
