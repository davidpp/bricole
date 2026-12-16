// The tab's editor: one ProseMirror view, ported from Margin's RichText (MarkdownEditor.tsx at
// 200479f, MIT), that shows whichever tab is open. Each tab keeps its own EditorState, history
// included, in `states`, so switching tabs loses no undo. Read mode is the same view, not editable.
// Each state carries prosemirror-collab at the tab's version, so its steps can be sent and others'
// received (src/ui/collab.ts); undo takes back only this page's own steps.
import { collab } from "prosemirror-collab";
import { EditorState } from "prosemirror-state";
import { type DecorationSource, EditorView } from "prosemirror-view";
import { type RefObject, useEffect, useEffectEvent, useRef } from "react";
import { schema } from "../doc/schema";
import type { MenuState } from "./menu";
import { nodeViews, plugins } from "./plugins";
import { rewrite } from "./suggesting";

export type Tabs = Map<string, EditorState>;

/** A tab's starting state from its blocks at `version`, sending as `client`. */
export function stateFor(
  blocks: readonly unknown[],
  showMenu: (menu: MenuState | null) => void,
  version: number,
  client: string,
): EditorState {
  return EditorState.create({
    doc: schema.nodeFromJSON({ type: "doc", content: blocks }),
    plugins: [...plugins(showMenu), collab({ version, clientID: client })],
  });
}

export function Editor({
  tab,
  states,
  editable,
  lang,
  activeView,
  onChange,
  onSelection,
  decorate,
}: {
  tab: string;
  states: RefObject<Tabs>;
  editable: boolean;
  lang: string;
  activeView: RefObject<EditorView | null>;
  onChange: (tab: string) => void;
  onSelection: () => void;
  /** Decorations drawn over the open tab, such as others' cursors; `activeView.setProps({})` draws them again. */
  decorate?: (tab: string, state: EditorState) => DecorationSource | null;
}) {
  const element = useRef<HTMLDivElement>(null);
  const editableNow = useRef(editable);
  const current = useRef(tab);
  const changed = useEffectEvent(onChange);
  const selected = useEffectEvent(onSelection);
  const decorateNow = useRef(decorate);
  decorateNow.current = decorate;

  useEffect(() => {
    const mount = element.current;
    const state = states.current.get(current.current);
    if (!mount || !state) return;
    const view = new EditorView(mount, {
      state,
      nodeViews,
      editable: () => editableNow.current,
      decorations: (shown) => decorateNow.current?.(current.current, shown) ?? null,
      attributes: {
        role: "textbox",
        "aria-label": "Document text",
        "aria-multiline": "true",
        class: "prose",
        spellcheck: "true",
      },
      dispatchTransaction(made) {
        // In Suggesting mode an edit is applied as the suggestion it stands for, or not at all.
        const transaction = rewrite(view.state, made);
        if (transaction === null) return;
        const next = view.state.apply(transaction);
        view.updateState(next);
        states.current.set(current.current, next);
        if (transaction.docChanged) changed(current.current);
        selected();
      },
      handleDOMEvents: {
        focus: () => {
          selected();
          return false;
        },
        blur: () => {
          selected();
          return false;
        },
      },
    });
    activeView.current = view;
    return () => {
      activeView.current = null;
      view.destroy();
    };
  }, [states, activeView]);

  useEffect(() => {
    const view = activeView.current;
    const state = states.current.get(tab);
    current.current = tab;
    if (view && state && view.state !== state) {
      view.updateState(state);
      view.dom.closest(".page-scroll")?.scrollTo({ top: 0 });
    }
    selected();
  }, [tab, states, activeView]);

  useEffect(() => {
    editableNow.current = editable;
    activeView.current?.setProps({});
    selected();
  }, [editable, activeView]);

  return <div className="editor" lang={lang} ref={element} />;
}
