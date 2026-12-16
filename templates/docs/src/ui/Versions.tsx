// Versions of the open tab: its writes, newest first, gathered into sessions (one person,
// no pause longer than ten minutes), beside the tab as it stood at the chosen session's end. Blocks
// that session added, changed or removed are marked against the version before it. Restore makes
// the tab hold that version again, as one more change everyone's page receives.
import type { BrowserBricole } from "@bricole/sdk/browser";
import { RotateCcw, X } from "lucide-react";
import { EditorState, Plugin } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { useEffect, useMemo, useRef, useState } from "react";
import { type BlockChange, diffBlocks } from "../doc/diff";
import type { NodeJson } from "../doc/document";
import { schema } from "../doc/schema";
import type { api as makeApi, History } from "./api";
import { nodeViews } from "./plugins";

type Api = ReturnType<typeof makeApi>;

/** A run of one person's writes with no gap over `pause`: shown as one version. */
type Session = { rev: number; from: number; at: string; author: string | null; steps: number };
const pause = 10 * 60 * 1000;

function sessions(entries: History["entries"]): Session[] {
  const out: Session[] = [];
  for (const entry of entries) {
    const last = out.at(-1);
    if (
      last !== undefined &&
      last.author === entry.author &&
      Date.parse(last.at) - Date.parse(entry.at) < pause
    ) {
      last.from = entry.rev;
      last.steps += entry.steps;
      continue;
    }
    out.push({
      rev: entry.rev,
      from: entry.rev,
      at: entry.at,
      author: entry.author,
      steps: entry.steps,
    });
  }
  return out;
}

const timeOf = (iso: string, lang: string) => {
  const date = new Date(iso);
  const today = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(lang, {
    ...(today ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
};

const kindLabel = { added: "Added", changed: "Changed", removed: "Removed" } as const;

export function VersionsPanel({
  bricole,
  server,
  tab,
  tabTitle,
  rev,
  lang,
  canWrite,
  onClose,
  onRestored,
}: {
  bricole: BrowserBricole;
  server: Api;
  tab: string;
  tabTitle: string;
  /** The document's rev as this page holds it; the list reads again when it moves. */
  rev: number;
  lang: string;
  canWrite: boolean;
  onClose: () => void;
  onRestored: () => void;
}) {
  const [history, setHistory] = useState<History | null>(null);
  const [failed, setFailed] = useState("");
  const [chosen, setChosen] = useState<number | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let live = true;
    bricole.people.list().then(
      (people) => live && setNames(new Map(people.map((person) => [person.id, person.label]))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bricole]);

  useEffect(() => {
    let live = true;
    server.history(tab).then(
      (read) => {
        if (!live) return;
        setHistory(read);
        setFailed("");
      },
      (error: unknown) =>
        live && setFailed(error instanceof Error ? error.message : "Versions could not be read."),
    );
    return () => {
      live = false;
    };
  }, [server, tab, rev]);

  useEffect(() => setChosen(null), [tab]);

  const list = useMemo(() => (history ? sessions(history.entries) : []), [history]);
  const index = chosen === null ? 0 : list.findIndex((session) => session.rev === chosen);
  const session = list[index];
  const start = history?.start ?? 0;
  // The version shown, and the one it is compared with: the session before, or where the tab's versions start.
  const shownRev = session?.rev ?? start;
  const baseRev = session === undefined ? undefined : (list[index + 1]?.rev ?? start);
  const atStart = session === undefined && history !== null;
  const latest = index === 0 && session !== undefined;

  const nameOf = (author: string | null) =>
    author === null ? null : (names.get(author) ?? "Someone with access");

  async function restore() {
    setRestoring(true);
    try {
      await server.restore(tab, shownRev);
      setChosen(null);
      onRestored();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : "The restore did not go through.");
    } finally {
      setRestoring(false);
    }
  }

  return (
    <>
      <section className="versions-view" aria-label={`${tabTitle} at r${shownRev}`}>
        <div className="versions-strip">
          <p>
            {latest ? (
              <>The current version</>
            ) : atStart ? (
              <>The tab&rsquo;s first version</>
            ) : (
              <>
                As it was after <span className="rev">r{shownRev}</span>
              </>
            )}
            {baseRev !== undefined && (
              <span className="versions-legend" aria-hidden="true">
                <span data-diff="added">Added</span>
                <span data-diff="changed">Changed</span>
                <span data-diff="removed">Removed</span>
              </span>
            )}
          </p>
          {canWrite && !latest && history !== null && (
            <button
              type="button"
              className="action"
              disabled={restoring}
              onClick={() => void restore()}
            >
              <RotateCcw size={15} aria-hidden="true" />
              {restoring ? "Restoring…" : "Restore this version"}
            </button>
          )}
        </div>
        <div className="page">
          <Version server={server} tab={tab} rev={shownRev} base={baseRev} lang={lang} />
        </div>
      </section>

      <aside className="versions" aria-label="Versions">
        <header className="versions-head">
          <h2>
            Versions <span className="tab-title">{tabTitle}</span>
          </h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close versions"
            onClick={onClose}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </header>
        {failed && (
          <p className="versions-note" role="alert">
            {failed}
          </p>
        )}
        {history === null && !failed ? (
          <p className="versions-note">Reading this tab&rsquo;s versions…</p>
        ) : (
          <ol className="versions-list">
            {list.map((each, at) => {
              const who = nameOf(each.author);
              return (
                <li key={each.rev}>
                  <button
                    type="button"
                    aria-current={at === index ? "true" : undefined}
                    onClick={() => setChosen(each.rev)}
                  >
                    <span className="versions-when">
                      {timeOf(each.at, lang)}
                      {at === 0 && <span className="versions-now">Current</span>}
                    </span>
                    {who !== null && <span className="versions-who">{who}</span>}
                    <span className="rev">
                      {each.from === each.rev ? `r${each.rev}` : `r${each.from}–r${each.rev}`}
                    </span>
                  </button>
                </li>
              );
            })}
            {history !== null && (
              <li>
                <button
                  type="button"
                  aria-current={atStart ? "true" : undefined}
                  onClick={() => setChosen(-1)}
                >
                  <span className="versions-when">First version</span>
                  <span className="versions-who">
                    {list.length === 0
                      ? "Nobody has edited this tab since its versions began."
                      : "Before the edits above"}
                  </span>
                  <span className="rev">r{start}</span>
                </button>
              </li>
            )}
          </ol>
        )}
        {history?.more && (
          <p className="versions-note">Older edits are kept; this list shows the latest 200.</p>
        )}
      </aside>
    </>
  );
}

/** The tab at `rev`, read only, its blocks marked against `base` when given. */
function Version({
  server,
  tab,
  rev,
  base,
  lang,
}: {
  server: Api;
  tab: string;
  rev: number;
  base: number | undefined;
  lang: string;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const [changes, setChanges] = useState<BlockChange[] | null>(null);
  const [failed, setFailed] = useState("");

  useEffect(() => {
    let live = true;
    setFailed("");
    const blocksAt = (at: number) =>
      server.at(at, tab).then((read) => read.tabs[0]?.blocks.map((block) => block.node) ?? []);
    Promise.all([blocksAt(rev), base === undefined ? undefined : blocksAt(base)]).then(
      ([after, before]) => {
        if (!live) return;
        setChanges(
          before === undefined
            ? after.map((node): BlockChange => ({ kind: "same", node }))
            : diffBlocks(before, after),
        );
      },
      (error: unknown) =>
        live &&
        setFailed(error instanceof Error ? error.message : "This version could not be read."),
    );
    return () => {
      live = false;
    };
  }, [server, tab, rev, base]);

  useEffect(() => {
    const element = mount.current;
    if (!element || changes === null || changes.length === 0) return;
    const doc = schema.nodeFromJSON({
      type: "doc",
      content: changes.map((change) => change.node as NodeJson),
    });
    const marks: Decoration[] = [];
    let pos = 0;
    changes.forEach((change, at) => {
      const node = doc.child(at);
      if (change.kind !== "same")
        marks.push(
          Decoration.node(pos, pos + node.nodeSize, {
            "data-diff": change.kind,
            "data-diff-label": kindLabel[change.kind],
          }),
        );
      pos += node.nodeSize;
    });
    const view = new EditorView(element, {
      state: EditorState.create({
        doc,
        plugins: [
          new Plugin({ props: { decorations: (state) => DecorationSet.create(state.doc, marks) } }),
        ],
      }),
      nodeViews,
      editable: () => false,
      attributes: { class: "prose", "aria-readonly": "true" },
    });
    return () => view.destroy();
  }, [changes]);

  if (failed) return <p className="versions-note">{failed}</p>;
  if (changes === null) return <p className="versions-note">Reading this version…</p>;
  return <div className="editor" lang={lang} ref={mount} />;
}
