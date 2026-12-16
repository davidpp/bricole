// The tabs down the side: top-level tabs and their sub-tabs, in sort order. A writer adds, renames,
// moves, nests and deletes them from each tab's own menu. Order is a sort key between neighbours, so
// a move changes one tab only. A document keeps at least one tab.
import {
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  CornerUpLeft,
  Ellipsis,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { maxTitle, placeAt, sortKeyBetween, type TabMeta } from "../doc/document";

const newTabId = () => `t${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

export function TabRail({
  id,
  tabs,
  current,
  canWrite,
  open,
  onOpen,
  onChange,
}: {
  id: string;
  tabs: TabMeta[];
  current: string;
  canWrite: boolean;
  open: boolean;
  onOpen: (id: string) => void;
  onChange: (next: TabMeta[], touched: TabMeta[], deleted?: string[], created?: string[]) => void;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);

  const siblings = (parent: string | null) => tabs.filter((tab) => tab.parent === parent);
  const lastKey = (parent: string | null) => siblings(parent).at(-1)?.sort ?? null;

  function add(parent: string | null) {
    const tab: TabMeta = {
      id: newTabId(),
      title: "Untitled",
      sort: sortKeyBetween(lastKey(parent), null),
      parent,
    };
    onChange([...tabs, tab], [tab], [], [tab.id]);
    onOpen(tab.id);
    setRenaming(tab.id);
  }
  function update(tab: TabMeta, next: Partial<TabMeta>) {
    commit([{ ...tab, ...next }]);
  }
  function commit(changed: TabMeta[]) {
    const byId = new Map(changed.map((item) => [item.id, item]));
    onChange(
      tabs.map((item) => byId.get(item.id) ?? item),
      changed,
    );
  }
  function move(tab: TabMeta, by: -1 | 1) {
    const list = siblings(tab.parent);
    const target = list.findIndex((item) => item.id === tab.id) + by;
    if (target < 0 || target >= list.length) return;
    commit(placeAt(list, tab, target));
  }
  function nest(tab: TabMeta) {
    // Under the top-level tab just above it, last among that tab's sub-tabs.
    const top = siblings(null);
    const above = top[top.findIndex((item) => item.id === tab.id) - 1];
    if (!above || siblings(tab.id).length) return;
    update(tab, { parent: above.id, sort: sortKeyBetween(lastKey(above.id), null) });
  }
  function unnest(tab: TabMeta) {
    const parent = tabs.find((item) => item.id === tab.parent);
    if (!parent) return;
    const top = siblings(null);
    const at = top.findIndex((item) => item.id === parent.id) + 1;
    commit(placeAt(top, { ...tab, parent: null }, at));
  }
  function remove(tab: TabMeta) {
    const rest = tabs
      .filter((item) => item.id !== tab.id)
      .map((item) => (item.parent === tab.id ? { ...item, parent: null } : item));
    if (current === tab.id) onOpen(rest[0]?.id ?? "");
    onChange(rest, [], [tab.id]);
  }

  return (
    <nav id={id} className="rail" aria-label="Tabs" hidden={!open}>
      <ul className="tab-list">
        {tabs.map((tab) => {
          const top = siblings(null);
          const index = siblings(tab.parent).findIndex((item) => item.id === tab.id);
          const count = siblings(tab.parent).length;
          return (
            <li key={tab.id} data-sub={tab.parent !== null}>
              {renaming === tab.id ? (
                <RenameField
                  title={tab.title}
                  onDone={(title) => {
                    setRenaming(null);
                    if (title && title !== tab.title) update(tab, { title });
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="tab"
                  aria-current={tab.id === current ? "page" : undefined}
                  onClick={() => onOpen(tab.id)}
                  onDoubleClick={() => canWrite && setRenaming(tab.id)}
                >
                  {tab.title}
                </button>
              )}
              {canWrite && renaming !== tab.id && (
                <TabMenu
                  tab={tab}
                  canDelete={tabs.length > 1}
                  canUp={index > 0}
                  canDown={index < count - 1}
                  canNest={
                    tab.parent === null && top.indexOf(tab) > 0 && siblings(tab.id).length === 0
                  }
                  onRename={() => setRenaming(tab.id)}
                  onAddSub={tab.parent === null ? () => add(tab.id) : null}
                  onMove={(by) => move(tab, by)}
                  onNest={() => nest(tab)}
                  onUnnest={() => unnest(tab)}
                  onDelete={() => remove(tab)}
                />
              )}
            </li>
          );
        })}
      </ul>
      {canWrite && (
        <button type="button" className="add-tab" onClick={() => add(null)}>
          <Plus size={15} aria-hidden="true" /> Add tab
        </button>
      )}
    </nav>
  );
}

function RenameField({ title, onDone }: { title: string; onDone: (title: string) => void }) {
  const done = useRef(false);
  const finish = (value: string) => {
    if (done.current) return;
    done.current = true;
    onDone(value.trim());
  };
  return (
    <input
      className="tab-rename"
      aria-label="Tab name"
      defaultValue={title}
      maxLength={maxTitle}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish(title);
      }}
    />
  );
}

function TabMenu(props: {
  tab: TabMeta;
  canDelete: boolean;
  canUp: boolean;
  canDown: boolean;
  canNest: boolean;
  onRename: () => void;
  onAddSub: (() => void) | null;
  onMove: (by: -1 | 1) => void;
  onNest: () => void;
  onUnnest: () => void;
  onDelete: () => void;
}) {
  const panel = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const run = (action: () => void) => () => {
    ref.current?.hidePopover();
    action();
  };
  return (
    <>
      <button
        type="button"
        className="tab-more"
        aria-label={`More for ${props.tab.title}`}
        popoverTarget={panel}
      >
        <Ellipsis size={16} aria-hidden="true" />
      </button>
      <div
        id={panel}
        ref={ref}
        popover="auto"
        className="panel tab-panel"
        onToggle={(event) => {
          if (event.newState === "closed") setConfirming(false);
        }}
      >
        {confirming ? (
          <div className="confirm">
            <p>
              Delete “{props.tab.title}” and its text?
              {props.tab.parent === null ? " Its sub-tabs move to the top level." : ""}
            </p>
            <div className="confirm-actions">
              <button type="button" className="danger" onClick={run(props.onDelete)}>
                Delete tab
              </button>
              <button type="button" onClick={() => setConfirming(false)}>
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <div className="panel-items">
            <button type="button" onClick={run(props.onRename)}>
              <Pencil size={15} aria-hidden="true" /> Rename
            </button>
            {props.onAddSub && (
              <button type="button" onClick={run(props.onAddSub)}>
                <Plus size={15} aria-hidden="true" /> Add sub-tab
              </button>
            )}
            <button type="button" disabled={!props.canUp} onClick={run(() => props.onMove(-1))}>
              <ChevronUp size={15} aria-hidden="true" /> Move up
            </button>
            <button type="button" disabled={!props.canDown} onClick={run(() => props.onMove(1))}>
              <ChevronDown size={15} aria-hidden="true" /> Move down
            </button>
            {props.tab.parent === null ? (
              <button type="button" disabled={!props.canNest} onClick={run(props.onNest)}>
                <CornerDownRight size={15} aria-hidden="true" /> Make a sub-tab
              </button>
            ) : (
              <button type="button" onClick={run(props.onUnnest)}>
                <CornerUpLeft size={15} aria-hidden="true" /> Move to top level
              </button>
            )}
            <hr />
            <button
              type="button"
              className="danger"
              disabled={!props.canDelete}
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={15} aria-hidden="true" /> Delete
            </button>
          </div>
        )}
      </div>
    </>
  );
}
