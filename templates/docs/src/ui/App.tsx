// The document page: the tab rail, the editing toolbar, and the open tab's editor. Several people
// edit at once: each tab's steps go to the server as they are typed and everyone else's arrive over
// live, through the sync engine in collab.ts. Versions open from the Document menu.
//
// The host bar above the frame already shows the title, sharing and who has access, the comments,
// the artifact's releases and who is here now. The toolbar holds only what this document owns, in
// one quiet row: the Document menu and whether edits are saved on the left; a contributor's
// Suggesting status, Suggestions while any are open, the tab's comment button and, for editors, the
// page menu (Markdown and page setup) on the right. There is no mode to choose: it follows the role.
import type { BrowserBricole } from "@bricole/sdk/browser";
import { ListChecks, MessageSquare, PanelLeft, PenLine, Sparkles, X } from "lucide-react";
import type { Node } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { fonts, orderTabs, type Settings, type TabMeta } from "../doc/document";
import { fromMarkdown, toMarkdown } from "../doc/markdown";
import { newId } from "../doc/schema";
import {
  settled,
  type Suggestion,
  suggestionParts,
  suggestionsIn,
  suggestionVersion,
} from "../doc/suggest";
import {
  type AgentRequest,
  type Ask,
  api,
  type Change,
  type Decision,
  type DocumentRead,
  type SuggestionRecord,
} from "./api";
import type { MenuState } from "./menu";
import { BlockMenu } from "./BlockMenu.tsx";
import { closeSource, Collab, type LostTab, lostMarkdown, type SyncStatus } from "./collab";
import { Editor, stateFor } from "./Editor.tsx";
import { VersionsPanel } from "./Versions.tsx";
import { revealTab, untilFrame } from "./reveal";
import { DocMenu, download, fileName, PageMenu } from "./Menus.tsx";
import { type PageArtifacts, type PagePerson, setPageContext } from "./blocks";
import { onAgentLine } from "./plugins";
import { cursorDecorations } from "./cursors";
import { cursorOf, Here, type Peer, StepLog } from "./presence";
import { SelectionBar } from "./SelectionBar.tsx";
import { TabRail } from "./TabRail.tsx";
import { rewrite, setSuggesting } from "./suggesting";
import { setUploadTabs } from "./uploads";
import { SuggestionsPanel } from "./Suggestions.tsx";

const narrow = matchMedia("(max-width: 52rem)");
const watchNarrow = (notify: () => void) => {
  narrow.addEventListener("change", notify);
  return () => narrow.removeEventListener("change", notify);
};

const server = api();

type Mode = "read" | "suggest" | "write";

/** A tab deleted elsewhere, with this page's unsaved edits, as its own Markdown file. */
const downloadLost = (gone: LostTab) =>
  download(`${fileName(gone.title)}.md`, "text/markdown", lostMarkdown(gone));

/** The tab a view's path names (`?tab=<id>`), the way comments and the address bar carry it. */
const tabOfPath = (path: string | undefined): string | null => {
  if (path === undefined) return null;
  try {
    return new URL(path, location.origin).searchParams.get("tab");
  } catch {
    return null;
  }
};

const viewPath = () => `${location.pathname}${location.search}`;

export function App({ bricole, initial }: { bricole: BrowserBricole; initial: DocumentRead }) {
  const canWrite = bricole.viewer.can("data.write");
  // A contributor writes data but does not publish: in this document they only suggest, and an
  // editor or owner decides (src/suggestions.ts).
  const decides = canWrite && bricole.viewer.can("artifact.publish");
  const me = bricole.viewer.kind === "anonymous" ? undefined : bricole.viewer.id;
  const title = bricole.artifact.title;
  const [menu, setMenu] = useState<MenuState | null>(null);
  const showMenu = useCallback((next: MenuState | null) => setMenu(next), []);

  const [settings, setSettings] = useState<Settings>(initial);
  const [tabs, setTabs] = useState<TabMeta[]>(() => orderTabs(initial.tabs));
  const [tab, setTab] = useState(() => {
    const named = tabOfPath(`${location.pathname}${location.search}`);
    const ordered = orderTabs(initial.tabs);
    return ordered.find((each) => each.id === named)?.id ?? ordered[0]?.id ?? "";
  });
  // The mode follows the role: a viewer reads, a contributor suggests (the server holds every edit of
  // theirs to a suggestion), and an editor or owner writes.
  const mode: Mode = !canWrite ? "read" : decides ? "write" : "suggest";
  const [source, setSource] = useState<string | null>(null);
  const [status, setStatus] = useState<SyncStatus>("saved");
  const [refused, setRefused] = useState("");
  // Tabs someone else deleted while they held this page's unsaved edits, as this page had them.
  const [lost, setLost] = useState<readonly LostTab[]>([]);
  // Blocks kept twice because someone else changed them while this page edited the Markdown: their
  // ids, and which one the selection shows.
  const [conflicts, setConflicts] = useState<{
    tab: string;
    ids: string[];
    shown: number;
  } | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const versionsOpenNow = useRef(versionsOpen);
  versionsOpenNow.current = versionsOpen;
  // What this person asked their own agent from the page, newest first, and the last one to show.
  const canAsk = canWrite && bricole.viewer.kind !== "anonymous";
  const [asks, setAsks] = useState<readonly AgentRequest[]>([]);
  const [askShown, setAskShown] = useState<string | null>(null);
  const [askError, setAskError] = useState("");
  const [, setTick] = useState(0);
  const isNarrow = useSyncExternalStore(watchNarrow, () => narrow.matches);
  const [railOpen, setRailOpen] = useState(false);
  // The toolbar wraps into rows on the narrowest screens; panels placed without anchor positioning
  // hang under its real height.
  const toolbar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = toolbar.current;
    if (!element) return;
    const measure = new ResizeObserver(() =>
      document.documentElement.style.setProperty("--toolbar-height", `${element.offsetHeight}px`),
    );
    measure.observe(element);
    return () => measure.disconnect();
  }, []);

  const view = useRef<EditorView | null>(null);
  // The Markdown source view: the tab it was opened on, the tab as it stood then, and the text it
  // started from. The text is applied once, on leaving the view, rebased onto what others changed
  // meanwhile; until then, leaving the page asks first.
  const sourceTab = useRef("");
  const sourceBase = useRef<Node | null>(null);
  const sourceStart = useRef("");
  // The source tab's title as last listed, to keep its text under if the tab is deleted elsewhere.
  const sourceTitle = useRef("");
  const sourceNow = useRef(source);
  sourceNow.current = source;
  const openTab = useRef(tab);
  openTab.current = tab;

  // Who else is here: their pages' states, and the confirmed steps their cursors are mapped through.
  const steps = useRef(new StepLog());
  const here = useRef<Here | null>(null);
  const [peers, setPeers] = useState<readonly Peer[]>([]);
  const peersNow = useRef(peers);
  peersNow.current = peers;
  /** Shares where this page is, once the open tab's selection or version moved. */
  const shareHere = () => {
    const shown = view.current;
    if (shown) here.current?.share(cursorOf(openTab.current, shown.state));
  };

  // One engine for the page's life: it holds every tab's state and its place in the step log.
  const engine = useRef<Collab | null>(null);
  if (engine.current === null) {
    const client = `page-${crypto.randomUUID().replaceAll("-", "")}`;
    engine.current = new Collab(
      {
        client,
        transport: server.transport,
        make: (blocks, version) => stateFor(blocks, showMenu, version, client),
        onState: (id, state) => {
          const shown = view.current;
          if (id === openTab.current && shown && shown.state !== state) {
            shown.updateState(state);
            shareHere();
          }
          setTick((n) => n + 1);
        },
        onTabs: (next, nextSettings) => {
          const listed = next.find((each) => each.id === sourceTab.current);
          if (listed) sourceTitle.current = listed.title;
          setTabs(orderTabs(next));
          setSettings(nextSettings);
          setTab((open) =>
            engine.current?.states.has(open) ? open : (orderTabs(next)[0]?.id ?? ""),
          );
        },
        onStatus: setStatus,
        onConfirmed: (id, version, confirmed) => steps.current.record(id, version, confirmed),
        onRefused: setRefused,
        onLost: setLost,
        onConflict: (id, ids) => {
          if (id !== openTab.current) return;
          setConflicts((before) => {
            const kept = before?.tab === id ? before.ids : [];
            return {
              tab: id,
              ids: [...kept, ...ids.filter((each) => !kept.includes(each))],
              shown: kept.length,
            };
          });
          requestAnimationFrame(() => selectBlock(ids[0]));
        },
      },
      initial,
    );
  }
  const sync = engine.current;
  const states = useRef(sync.states);

  // One presence while the page is open: it announces this page at once, so others list it.
  useEffect(() => {
    const presence = new Here(bricole.live, (now) => {
      setPeers(now);
      peersNow.current = now;
      view.current?.setProps({});
    });
    here.current = presence;
    shareHere();
    return () => {
      presence.stop();
      here.current = null;
    };
  }, [bricole]);

  useEffect(() => {
    if (!bricole.live) return;
    const off = bricole.live.subscribe("doc", (event) => sync.event(event));
    const offReconnect = bricole.live.onReconnect(() => void sync.catchUp());
    // Anything written between the first read and the subscription.
    void sync.catchUp();
    return () => {
      off();
      offReconnect();
    };
  }, [bricole, sync]);

  // Requests to the person's agent: read once, then again whenever one is asked or answered.
  useEffect(() => {
    if (!canAsk) return;
    const load = () =>
      void server
        .requests()
        .then((answer) => setAsks(answer.requests))
        .catch(() => undefined);
    load();
    const off = bricole.live?.subscribe("requests", load);
    return () => off?.();
  }, [bricole, canAsk]);

  const ask = useCallback(
    async (request: Omit<Ask, "context">) => {
      setAskError("");
      try {
        const made = await server.ask({
          ...request,
          context: {
            mode,
            tab: openTab.current,
            rev: sync.rev,
            unsaved: sync.pending,
          },
        });
        setAsks((before) => [made, ...before.filter((each) => each.id !== made.id)]);
        setAskShown(made.id);
      } catch (error) {
        setAskError(error instanceof Error ? error.message : "Your agent could not be asked.");
      }
    },
    [sync],
  );

  // What the document's views need from the page: its tabs, opening one, and who has access (for
  // the `@` menu; a share link's visitor lists nobody). Chips redraw when the tabs change.
  const [people, setPeople] = useState<readonly PagePerson[]>([]);
  useEffect(() => {
    let live = true;
    bricole.people.list().then(
      (members) => {
        if (!live) return;
        setPeople(members.map((member) => ({ id: member.id, label: member.label })));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [bricole]);
  // Other artifacts to link from the `@` menu, once the person (or an admin) allowed this page to
  // list them in the bar above it. Listed on load and again each time the menu opens.
  const artifacts = useRef<PageArtifacts>({
    list: [],
    refusal: null,
    listed: false,
  });
  const loadArtifacts = useCallback(
    () =>
      bricole.artifacts.list().then(
        (listed) => {
          artifacts.current = {
            list: listed.map((each) => ({ id: each.id, title: each.title })),
            refusal: null,
            listed: true,
          };
        },
        (error: unknown) => {
          const code = (error as { code?: unknown } | null)?.code;
          artifacts.current = {
            list: [],
            listed: true,
            refusal:
              code === "forbidden"
                ? "To link your other artifacts here, allow this page to list them in the bar above it."
                : code === "disconnected"
                  ? "Open this document in Bricole to link your other artifacts."
                  : "Your artifacts couldn’t be listed just now.",
          };
        },
      ),
    [bricole],
  );
  useEffect(() => {
    void loadArtifacts();
  }, [loadArtifacts]);
  const goToNow = useRef(goTo);
  goToNow.current = goTo;
  useEffect(() => {
    setPageContext({
      tabs: () => tabs.map((each) => ({ id: each.id, title: each.title })),
      openTab: (id) => goToNow.current(id),
      people: () => people,
      artifacts: () => artifacts.current,
      loadArtifacts,
    });
    return () => setPageContext(null);
  }, [tabs, people, loadArtifacts]);

  // The open tab is in the address, so a comment remembers the tab its block is in, the shell
  // shows each tab's comments on that tab, and a thread whose block is gone shows detached.
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.get("tab") === tab) return;
    url.searchParams.set("tab", tab);
    history.replaceState(history.state, "", url);
  }, [tab]);

  // Comments are the platform's: the shell draws and posts them; the page anchors them to blocks,
  // chart marks and suggestions. When the panel reveals one the page cannot find, it leaves Versions
  // and the source view, opens the comment's tab, and waits for its live editor before the SDK
  // looks again.
  useEffect(() => {
    const { comments } = bricole;
    const stop = comments.annotate();
    comments.enableElementPicking();
    comments.onReveal(async (target) => {
      const showing = revealTab({
        named: tabOfPath(target.path),
        open: openTab.current,
        exists: (id) => sync.states.has(id),
        away: versionsOpenNow.current || sourceNow.current !== null,
      });
      if (showing === null) return;
      setVersionsOpen(false);
      if (showing === openTab.current) leaveSourceNow.current(false);
      else goToNow.current(showing, false);
      await untilFrame(() => {
        const shown = view.current;
        return (
          !versionsOpenNow.current &&
          sourceNow.current === null &&
          shown !== null &&
          !shown.isDestroyed &&
          shown.state === sync.states.get(showing) &&
          tabOfPath(viewPath()) === showing
        );
      });
    });
    return stop;
  }, [bricole, sync]);

  // Suggestions: the server's record of who made each, read again whenever one is made or decided.
  const [records, setRecords] = useState<ReadonlyMap<string, SuggestionRecord>>(new Map());
  const [suggestHint, setSuggestHint] = useState("");
  const [exportRefused, setExportRefused] = useState("");
  const madeHere = useRef(new Set<string>());
  const loadRecords = useCallback(
    () =>
      void server
        .suggestions()
        .then((answer) => setRecords(new Map(answer.suggestions.map((each) => [each.id, each]))))
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    loadRecords();
    const off = bricole.live?.subscribe("suggestions", loadRecords);
    return () => off?.();
  }, [bricole, loadRecords]);
  const recordsNow = useRef(records);
  recordsNow.current = records;
  useEffect(() => {
    setSuggesting({
      on: mode === "suggest",
      mine: (id) =>
        madeHere.current.has(id) || (me !== undefined && recordsNow.current.get(id)?.author === me),
      made: (ids) => {
        for (const id of ids) madeHere.current.add(id);
      },
      refused: setSuggestHint,
    });
    return () => setSuggesting(null);
  }, [mode, me]);
  // An upload that lands after the page moved to another tab, or while Versions stood in for the
  // editor, goes in the tab it started in, as an edit of this person's there: a suggestion in
  // Suggesting mode, sent like any other. An editor showing that tab by then is shown it too.
  useEffect(() => {
    setUploadTabs({
      states: () => sync.states.entries(),
      edit: (id, tr) => {
        const state = sync.states.get(id);
        const made = state && rewrite(state, tr);
        if (!state || !made) return false;
        const next = state.apply(made);
        sync.states.set(id, next);
        const shown = view.current;
        if (shown && !shown.isDestroyed && id === openTab.current) shown.updateState(next);
        sync.edited();
        return true;
      },
      tell: setSuggestHint,
    });
    return () => setUploadTabs(null);
  }, [sync]);
  useEffect(() => {
    if (!suggestHint) return;
    const timer = setTimeout(() => setSuggestHint(""), 6000);
    return () => clearTimeout(timer);
  }, [suggestHint]);

  // An `@agent` line becomes a pending block in the tab, and a request for the person's agent.
  useEffect(() => {
    if (!canAsk || mode !== "write") return;
    onAgentLine(
      ({ block, text }) => void ask({ kind: "write", text, tab: openTab.current, block }),
    );
    return () => onAgentLine(null);
  }, [canAsk, mode, ask]);

  const askAboutSelection = (text: string, preset?: string) => {
    const shown = view.current;
    if (!shown) return;
    const { $from, $to, from, to } = shown.state.selection;
    const quote = shown.state.doc.textBetween(from, to, "\n", "\uFFFC");
    const same = $from.parent === $to.parent && $from.parent.isTextblock;
    const holder = (() => {
      for (let depth = $from.depth; depth > 0; depth--) {
        const id = $from.node(depth).attrs["id"];
        if (typeof id === "string") return { id, start: $from.start(depth) };
      }
      return null;
    })();
    if (holder === null) return;
    void ask({
      kind: "edit",
      text,
      ...(preset === undefined ? {} : { preset }),
      tab: openTab.current,
      block: holder.id,
      quote,
      start: same ? from - holder.start : 0,
      end: same ? to - holder.start : 0,
    });
  };

  // Open and close pair up, so StrictMode's second mount sends again.
  useEffect(() => {
    sync.open();
    return () => sync.close();
  }, [sync]);

  useEffect(() => {
    const leave = (event: BeforeUnloadEvent) => {
      const unapplied = sourceNow.current !== null && sourceNow.current !== sourceStart.current;
      if (sync.pending || unapplied || sync.lost.length > 0) event.preventDefault();
    };
    addEventListener("beforeunload", leave);
    return () => removeEventListener("beforeunload", leave);
  }, [sync]);

  useEffect(() => {
    document.documentElement.lang = settings.lang;
  }, [settings.lang]);

  const onChange = useCallback(() => sync.edited(), [sync]);

  function changeSettings(next: Partial<Settings>) {
    sync.change([{ op: "settings", ...next }]);
  }

  function changeTabs(
    _next: TabMeta[],
    touched: TabMeta[],
    deleted: string[] = [],
    created: string[] = [],
  ) {
    const changes: Change[] = [
      ...touched.map((meta): Change => ({ op: "tab", ...meta })),
      ...created.map((id): Change => ({
        op: "content",
        tab: id,
        blocks: [{ type: "paragraph", attrs: { id: newId(), align: null } }],
      })),
      ...deleted.map((id): Change => ({ op: "deleteTab", id })),
    ];
    sync.change(changes);
  }

  function goTo(id: string, focus = true) {
    leaveSource(focus);
    setConflicts(null);
    setTab(id);
    setRailOpen(false);
  }

  function enterSource() {
    const state = states.current.get(tab);
    if (!state) return;
    const text = toMarkdown(state.doc);
    sourceTab.current = tab;
    sourceTitle.current = tabs.find((each) => each.id === tab)?.title ?? "";
    sourceBase.current = state.doc;
    sourceStart.current = text;
    setSource(text);
  }
  /**
   * Makes the open tab hold what the source says, as steps: only the blocks the text changed from
   * the tab it was opened on, so others' edits that arrived meanwhile stay. Changed text for a tab
   * deleted elsewhere meanwhile is not applied to another: the deletion stands, and the text goes
   * to the couldn't-save notice with that tab's edits.
   */
  function leaveSource(focus = true) {
    if (source === null) return;
    const shown = view.current;
    const base = sourceBase.current;
    let kept: string[] = [];
    if (shown && base && openTab.current === sourceTab.current) {
      const closed = closeSource(shown.state, base, sourceStart.current, source);
      if (closed.tr.docChanged) shown.dispatch(closed.tr);
      kept = closed.conflicts;
    } else if (!sync.states.has(sourceTab.current) && source !== sourceStart.current) {
      sync.lose({
        id: sourceTab.current,
        title: sourceTitle.current || "Untitled",
        doc: fromMarkdown(source),
        source,
      });
    }
    sourceBase.current = null;
    setSource(null);
    setConflicts(kept.length > 0 ? { tab: sourceTab.current, ids: kept, shown: 0 } : null);
    // A reveal leaves the source view without taking focus from the comment panel.
    if (!focus) return;
    const left = sourceTab.current;
    requestAnimationFrame(() => {
      view.current?.focus();
      if (openTab.current === left) selectBlock(kept[0]);
    });
  }
  const leaveSourceNow = useRef(leaveSource);
  leaveSourceNow.current = leaveSource;

  /** Selects the text of the block with this id in the open tab, and scrolls to it. */
  function selectBlock(id: string | undefined) {
    const shown = view.current;
    if (!shown || id === undefined) return;
    const { doc } = shown.state;
    let range: { from: number; to: number } | undefined;
    doc.descendants((node, pos) => {
      if (range) return false;
      if (node.attrs["id"] === id) range = { from: pos + 1, to: pos + node.nodeSize - 1 };
      return range === undefined;
    });
    if (!range) return;
    const selection = TextSelection.between(doc.resolve(range.from), doc.resolve(range.to));
    shown.dispatch(shown.state.tr.setSelection(selection).scrollIntoView());
    shown.focus();
  }

  function showNextConflict() {
    if (!conflicts) return;
    const shown = (conflicts.shown + 1) % conflicts.ids.length;
    setConflicts({ ...conflicts, shown });
    selectBlock(conflicts.ids[shown]);
  }

  const writing = canWrite && mode !== "read" && !versionsOpen;
  const current = tabs.find((item) => item.id === tab);
  const openDoc = states.current.get(tab)?.doc;
  const suggestions = openDoc === undefined ? [] : suggestionsIn(openDoc);
  // A card names a suggestion the server had no record of when last read: read them again, once
  // per new id.
  const askedAbout = useRef(new Set<string>());
  const unknown = suggestions.filter(
    (each) => !records.has(each.id) && !askedAbout.current.has(each.id),
  );
  useEffect(() => {
    if (unknown.length === 0) return;
    for (const each of unknown) askedAbout.current.add(each.id);
    loadRecords();
  });
  // A suggestion may change words in other tabs too, and a decision covers them all: its card
  // lists them before Accept, and a decision names the version of the words this render shows.
  const held = tabs.flatMap((meta) => {
    const state = states.current.get(meta.id);
    return state ? [[meta.id, state.doc] as const] : [];
  });
  const shownVersions = new Map(
    suggestions.map((each) => [each.id, suggestionVersion(held, each.id)]),
  );
  const elsewhere = new Map(
    suggestions.map((each) => [
      each.id,
      suggestionParts(
        held.filter(([id]) => id !== tab),
        each.id,
      ).map((part) => ({
        ...part,
        title: tabs.find((meta) => meta.id === part.tab)?.title || "Untitled",
      })),
    ]),
  );
  const [cardsOpen, setCardsOpen] = useState(true);
  const showCards = !versionsOpen && (suggestions.length > 0 || mode === "suggest") && cardsOpen;
  const names = new Map(people.map((person) => [person.id, person.label]));

  async function decide(id: string, decision: Decision) {
    // The version of what the card showed when it was clicked, in every tab: words changed since
    // are refused rather than decided unseen.
    await server.decide(id, decision, shownVersions.get(id) ?? "");
    loadRecords();
    await sync.catchUp();
  }

  /** Selects a suggestion's first words, and scrolls to them. */
  function showSuggestion(each: Suggestion) {
    const shown = view.current;
    if (!shown) return;
    const { doc } = shown.state;
    let to = each.from;
    doc.nodesBetween(each.from, doc.content.size, (node, pos) => {
      if (to > each.from) return false;
      if (node.isInline && node.marks.some((mark) => mark.attrs["id"] === each.id))
        to = pos + node.nodeSize;
      return true;
    });
    const selection = TextSelection.between(doc.resolve(each.from), doc.resolve(to));
    shown.dispatch(shown.state.tr.setSelection(selection).scrollIntoView());
    shown.focus();
  }

  /**
   * Every tab as this page holds it, unsaved edits included, as one Markdown file. A download needs
   * no permission from the frame, which the clipboard would.
   */
  function downloadOut() {
    const text = [
      ...tabs.flatMap((meta) => {
        const state = sync.states.get(meta.id);
        return state ? [`# ${meta.title}\n\n${toMarkdown(state.doc)}`] : [];
      }),
      ...lost.map(lostMarkdown),
    ].join("\n");
    download(`${fileName(title)}.md`, "text/markdown", text);
  }

  function restoreLost(gone: LostTab) {
    const id = sync.restore(gone.id);
    if (id !== undefined) goTo(id);
  }

  return (
    <div
      className="app"
      data-wide={settings.wide}
      style={
        {
          "--text-font": fonts[settings.textFont],
          "--heading-font": fonts[settings.headingFont],
          ...(settings.headingFont === "funnel" && {
            "--title-font": '"Funnel Display", ' + fonts.funnel,
          }),
        } as React.CSSProperties
      }
    >
      <div className="bar" ref={toolbar}>
        <div className="bar-start">
          {isNarrow && (
            <button
              type="button"
              className="icon-button"
              aria-label="Tabs"
              aria-expanded={railOpen}
              aria-controls="tab-rail"
              onClick={() => setRailOpen((open) => !open)}
            >
              <PanelLeft size={16} aria-hidden="true" />
            </button>
          )}
          <DocMenu
            title={title}
            tabTitle={current?.title ?? ""}
            doc={openDoc && settled(openDoc)}
            settings={settings}
            versionsOpen={versionsOpen}
            onVersions={() => {
              leaveSource();
              setVersionsOpen(true);
            }}
            onExportRefused={setExportRefused}
          />
          {current && (tabs.length > 1 || isNarrow) && (
            <span className="bar-tab">{current.title || "Untitled"}</span>
          )}
          <SaveStatus
            status={source !== null && source !== sourceStart.current ? "unsaved" : status}
            canWrite={canWrite}
          />
        </div>
        {mode === "suggest" && (
          <p className="role-status">
            <PenLine size={14} aria-hidden="true" />
            <span>Suggesting</span>
            <span className="visually-hidden">
              : as a contributor, your edits arrive as suggestions for an editor to accept
            </span>
          </p>
        )}
        {!versionsOpen && (suggestions.length > 0 || mode === "suggest") && (
          <button
            type="button"
            className="bar-button"
            aria-pressed={cardsOpen}
            onClick={() => setCardsOpen((open) => !open)}
          >
            <ListChecks size={15} aria-hidden="true" />
            <span className="label">Suggestions</span>
            {suggestions.length > 0 && <span className="count">{suggestions.length}</span>}
          </button>
        )}
        {bricole.viewer.can("comments.write") && current && (
          <button
            type="button"
            className="icon-button"
            aria-label="Comment on this tab"
            title="Comment on this tab"
            onClick={() =>
              bricole.comments.propose({
                path: viewPath(),
                part: { element: `tab-${tab}` },
                label: current.title,
              })
            }
          >
            <MessageSquare size={16} aria-hidden="true" />
          </button>
        )}
        {writing && mode === "write" && (
          <PageMenu
            settings={settings}
            onChange={changeSettings}
            source={source !== null}
            sourceBlocked={
              suggestions.length > 0
                ? "Decide this tab’s suggestions before editing its Markdown"
                : ""
            }
            onSource={() => (source === null ? enterSource() : leaveSource())}
          />
        )}
      </div>

      {(refused || status === "offline") && (
        <div className="notice" role="status">
          {refused ? (
            <p>
              Your latest edits couldn&rsquo;t be saved: {refused} They&rsquo;re still on this page,
              but nothing more will save. Download the document before you leave.
            </p>
          ) : (
            <p>
              The document can&rsquo;t be reached. Your edits stay on this page and are saved when
              the connection is back.
            </p>
          )}
          {refused ? (
            <button type="button" className="action" onClick={downloadOut}>
              Download as Markdown
            </button>
          ) : (
            <button type="button" className="action" onClick={() => void sync.send()}>
              Try now
            </button>
          )}
        </div>
      )}

      {suggestHint && (
        <div className="notice" role="status">
          <p>{suggestHint}</p>
          <button type="button" className="bar-button" onClick={() => setSuggestHint("")}>
            Dismiss
          </button>
        </div>
      )}

      {exportRefused && (
        <div className="notice" role="status">
          <p>The Word export couldn&rsquo;t be made: {exportRefused}</p>
          <button type="button" className="bar-button" onClick={() => setExportRefused("")}>
            Dismiss
          </button>
        </div>
      )}

      {lost.map((each) => (
        <div className="notice" role="status" key={each.id}>
          <p>
            Your latest edits to &ldquo;{each.title}&rdquo; couldn&rsquo;t be saved: someone deleted
            that tab while you were writing. Restore it as a new tab to keep working, or download
            it.
          </p>
          <button type="button" className="bar-button" onClick={() => sync.drop(each.id)}>
            Discard
          </button>
          <button type="button" className="bar-button" onClick={() => downloadLost(each)}>
            Download
          </button>
          <button type="button" className="action" onClick={() => restoreLost(each)}>
            Restore as new tab
          </button>
        </div>
      ))}

      {conflicts && conflicts.tab === tab && !refused && (
        <div className="notice" role="status">
          <p>
            Someone else changed{" "}
            {conflicts.ids.length === 1 ? "a passage" : `${conflicts.ids.length} passages`} you were
            editing at the same time. Nothing was dropped: both versions stay, theirs first, and the
            passage is selected. Keep what you want and delete the rest.
          </p>
          {conflicts.ids.length > 1 && (
            <button type="button" className="bar-button" onClick={showNextConflict}>
              Show next
            </button>
          )}
          <button type="button" className="action" onClick={() => setConflicts(null)}>
            Done
          </button>
        </div>
      )}

      <div className="layout" data-versions={versionsOpen} data-suggestions={showCards}>
        <TabRail
          id="tab-rail"
          tabs={tabs}
          current={tab}
          canWrite={writing && mode === "write"}
          open={!isNarrow || railOpen}
          onOpen={goTo}
          onChange={changeTabs}
        />
        {versionsOpen ? (
          <VersionsPanel
            bricole={bricole}
            server={server}
            tab={tab}
            tabTitle={current?.title ?? ""}
            rev={sync.rev}
            lang={settings.lang}
            canWrite={decides}
            onClose={() => setVersionsOpen(false)}
            onRestored={() => {
              setVersionsOpen(false);
              void sync.catchUp();
            }}
          />
        ) : (
          <main className="page-scroll">
            <article
              className="page"
              data-bricole-anchor={`tab-${tab}`}
              data-bricole-label={current?.title || "This tab"}
            >
              {source !== null ? (
                <>
                  <div className="source-note">
                    <p id="source-note">Your changes to this Markdown save when you close it.</p>
                    <button type="button" className="bar-button" onClick={() => leaveSource()}>
                      Close Markdown
                    </button>
                  </div>
                  <textarea
                    className="source"
                    aria-label="Markdown source of this tab"
                    aria-describedby="source-note"
                    spellCheck={false}
                    value={source}
                    onChange={(event) => setSource(event.target.value)}
                  />
                </>
              ) : null}
              <div hidden={source !== null}>
                <Editor
                  tab={tab}
                  states={states}
                  editable={writing}
                  lang={settings.lang}
                  activeView={view}
                  onChange={onChange}
                  onSelection={() => {
                    setTick((n) => n + 1);
                    shareHere();
                  }}
                  decorate={(id, state) =>
                    cursorDecorations(id, state, peersNow.current, steps.current)
                  }
                />
              </div>
            </article>
          </main>
        )}
        {showCards && (
          <SuggestionsPanel
            suggestions={suggestions}
            elsewhere={elsewhere}
            onOpenTab={goTo}
            records={records}
            nameOf={(actor) => names.get(actor)}
            me={me}
            decides={decides}
            canComment={bricole.viewer.can("comments.write")}
            lang={settings.lang}
            onDecide={decide}
            onShow={showSuggestion}
            onComment={(each, label) =>
              bricole.comments.propose({
                path: viewPath(),
                part: { element: each.id },
                label,
              })
            }
          />
        )}
      </div>
      {writing && mode === "write" && source === null && view.current && (
        <SelectionBar view={view.current} {...(canAsk ? { onAsk: askAboutSelection } : {})} />
      )}
      <AgentAsks
        asks={asks}
        shown={askShown}
        error={askError}
        onDismiss={() => {
          setAskShown(null);
          setAskError("");
        }}
      />
      <BlockMenu menu={menu} />
    </div>
  );
}

/**
 * Whether this page's edits are saved. The revision stays out: the host bar's releases sit just
 * above, and Versions lists each write by its rev.
 */
function SaveStatus({
  status,
  canWrite,
}: {
  /** "unsaved": Markdown source edits, saved on leaving the source view. */
  status: SyncStatus | "unsaved";
  canWrite: boolean;
}) {
  const text = !canWrite
    ? "Read only"
    : status === "unsaved"
      ? "Saves when you close Markdown"
      : status === "saving"
        ? "Saving…"
        : status === "offline"
          ? "Offline"
          : status === "failed"
            ? "Not saved"
            : "Saved";
  return (
    <p className="save-status" role="status" data-status={status}>
      <span className="label">{text}</span>
    </p>
  );
}

/**
 * The person's latest request to their agent, until they dismiss it: waiting, then what the agent
 * did. Requests are answered by the agent the person connected, in its own time, never by the page.
 */
function AgentAsks({
  asks,
  shown,
  error,
  onDismiss,
}: {
  asks: readonly AgentRequest[];
  shown: string | null;
  error: string;
  onDismiss: () => void;
}) {
  const latest = asks.find((each) => each.id === shown);
  const waiting = asks.filter((each) => each.state === "open").length;
  if (!latest && !error) return null;
  const line = error
    ? `Your agent couldn’t be asked: ${error}`
    : latest?.state === "open"
      ? waiting > 1
        ? `Asked your agent. ${waiting} requests are waiting for it to check in.`
        : "Asked your agent. It answers here the next time it checks in."
      : latest?.state === "done"
        ? `Your agent answered${latest.note ? `: ${latest.note}` : "."}`
        : `Your agent declined${latest?.note ? `: ${latest.note}` : "."}`;
  return (
    <div className="agent-asks" role="status" data-state={error ? "error" : latest?.state}>
      <Sparkles size={15} aria-hidden="true" />
      <p>
        {line}
        {latest && !error && <q>{latest.text}</q>}
      </p>
      <button type="button" className="icon-button" aria-label="Dismiss" onClick={onDismiss}>
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  );
}
