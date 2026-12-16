// The toolbar over the selection while writing: comments, block kind, marks, link and alignment for
// selected text, and the tools of the block the caret is in (a table's rows, columns, cell colour,
// width and Copy as Markdown; a callout's tone; a code block's language). One tab stop, arrow keys
// between controls, and Alt+F10 from the text reaches it.
import type { CommentTarget } from "@bricole/sdk/browser";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  Code,
  Columns3,
  Copy,
  Crop as CropIcon,
  Highlighter,
  Italic,
  Link,
  MessageSquare,
  Rows3,
  Sparkles,
  Strikethrough,
  TableCellsMerge,
  TableCellsSplit,
  Trash2,
  Underline,
} from "lucide-react";
import type { MarkType, Node } from "prosemirror-model";
import { type Command, NodeSelection, type Selection } from "prosemirror-state";
import {
  addColumnAfter,
  addRowAfter,
  CellSelection,
  deleteColumn,
  deleteRow,
  mergeCells,
  setCellAttr,
  splitCell,
} from "prosemirror-tables";
import type { EditorView } from "prosemirror-view";
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { contents } from "../doc/export";
import { tableLines } from "../doc/markdown";
import {
  alignments,
  calloutTones,
  cellColors,
  figureAligns,
  highlightColors,
  maxAlt,
  maxCaption,
  safeHref,
  tableWidths,
  textColors,
} from "../doc/schema";
import { copyText, type CropSession, cropImage, selectedFigure } from "./blocks";
import { passageTarget } from "./comment";
import {
  type BlockKind,
  type Crop,
  kindOf,
  markActive,
  markAttr,
  marks,
  setAlign,
  setMark,
  toggle,
  turnInto,
} from "./commands";

const kinds: [string, string, BlockKind][] = [
  ["paragraph", "Text", { kind: "text", type: "paragraph" }],
  ["heading1", "Heading 1", { kind: "heading", level: 1 }],
  ["heading2", "Heading 2", { kind: "heading", level: 2 }],
  ["heading3", "Heading 3", { kind: "heading", level: 3 }],
  ["heading4", "Heading 4", { kind: "heading", level: 4 }],
  ["heading5", "Heading 5", { kind: "heading", level: 5 }],
  ["heading6", "Heading 6", { kind: "heading", level: 6 }],
  ["bullet_list", "Bullet list", { kind: "list", type: "bullet_list" }],
  ["ordered_list", "Numbered list", { kind: "list", type: "ordered_list" }],
  ["check_list", "Check list", { kind: "list", type: "check_list" }],
  ["blockquote", "Quote", { kind: "wrap", type: "blockquote" }],
  ["callout", "Callout", { kind: "wrap", type: "callout" }],
  ["toggle", "Toggle", { kind: "wrap", type: "toggle" }],
  ["code_block", "Code block", { kind: "code" }],
];

const toneNames: Record<string, string> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};
const widthNames: Record<string, string> = {
  normal: "Normal",
  flexible: "Flexible",
  full: "Full width",
};
const figureWidths: [string, string][] = [
  ["auto", "Natural size"],
  ["25", "25%"],
  ["50", "50%"],
  ["75", "75%"],
  ["100", "Full width"],
];
const figureNames: Record<string, string> = {
  image: "Picture",
  chart: "Chart",
  diagram: "Diagram",
};

const alignIcons = {
  left: AlignLeft,
  center: AlignCenter,
  right: AlignRight,
  justify: AlignJustify,
};

const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;
/** What a screen reader hears of a crop frame: how much of the picture it keeps, and where. */
const cropWords = (frame: Crop | null) =>
  frame === null || (frame.w > 0.999 && frame.h > 0.999)
    ? "Crop frame: the whole picture."
    : `Crop frame: ${percent(frame.w)} wide and ${percent(frame.h)} high, ${percent(frame.x)} from the left and ${percent(frame.y)} from the top.`;

/** The nearest ancestor of the selection of one of `names`, with its position. */
function around(view: EditorView, names: readonly string[]): { node: Node; pos: number } | null {
  const { $from } = view.state.selection;
  for (let depth = $from.depth; depth > 0; depth--)
    if (names.includes($from.node(depth).type.name))
      return { node: $from.node(depth), pos: $from.before(depth) };
  return null;
}

/** Rewrites a person can ask of their agent in one click, with the words the request carries. */
const presets = [
  [
    "suggest",
    "Suggest edits",
    "Suggest edits to make this clearer, without changing what it says.",
  ],
  ["shorter", "Shorter", "Make this shorter. Keep every fact."],
  ["longer", "Longer", "Expand this with more detail, in the same voice."],
  ["simpler", "Simpler", "Rewrite this at a simpler reading level."],
  ["polish", "Polish", "Give this a final polish: grammar, flow and word choice."],
  ["emoji", "Add emoji", "Add a few fitting emoji, sparingly."],
] as const;

type OnComment = (target: CommentTarget) => void;

function isTextRange(selection: Selection): boolean {
  return (
    !selection.empty &&
    !(selection instanceof CellSelection) &&
    !(selection instanceof NodeSelection)
  );
}

function PassageActions({
  view,
  onComment,
  onAsk,
}: {
  view: EditorView;
  onComment: OnComment | undefined;
  onAsk: (() => void) | undefined;
}) {
  const comment = onComment && passageTarget(view);
  if (!comment && !onAsk) return null;
  return (
    <>
      <div role="group" aria-label="Selection">
        {comment === "too-long" ? (
          <span role="status">Select a shorter passage to comment.</span>
        ) : (
          comment && (
            <button
              type="button"
              data-item
              className="comment-button"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => onComment?.(comment)}
            >
              <MessageSquare size={15} aria-hidden="true" />
              <span>Comment</span>
            </button>
          )
        )}
        {onAsk && (
          <button
            type="button"
            data-item
            title="Ask your agent to change the selection"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onAsk}
          >
            <Sparkles size={15} aria-hidden="true" />
            <span>Ask agent</span>
          </button>
        )}
      </div>
      <Separator />
    </>
  );
}

export function SelectionBar({
  view,
  onComment,
  onAsk,
}: {
  view: EditorView;
  onComment: OnComment | undefined;
  /** Asks the person's own agent to change the selected words; absent where nobody may ask. */
  onAsk?: (text: string, preset?: string) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [linking, setLinking] = useState(false);
  const [asking, setAsking] = useState(false);
  // The figure field being written: its alt text or its caption.
  const [describing, setDescribing] = useState<"alt" | "caption" | null>(null);
  // The crop being drawn over the selected picture, and that picture's id: others' edits above it
  // move its position, not its id.
  const [cropping, setCropping] = useState<{ session: CropSession; id: string } | null>(null);
  const [said, setSaid] = useState("");
  // A frame being dragged or nudged is said once it rests, not at every step of the way.
  const sayLater = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(sayLater.current), []);
  const sayFrame = (frame: Crop) => {
    clearTimeout(sayLater.current);
    sayLater.current = setTimeout(() => setSaid(cropWords(frame)), 300);
  };
  const [, rerender] = useState(0);
  const headingList = useId();
  const state = view.state;
  const { from, to } = state.selection;
  const inTable = around(view, ["table"]);
  const inCallout = around(view, ["callout"]);
  const inCode = around(view, ["code_block"]);
  const figure = selectedFigure(view);
  const passage = !figure && isTextRange(state.selection);
  const textSelected = passage && !inCode;
  const show =
    view.editable &&
    (view.hasFocus() || focused) &&
    (textSelected || inTable || inCallout || inCode || figure !== null);

  const run = (command: Command) => {
    command(view.state, view.dispatch, view);
    view.focus();
    rerender((n) => n + 1);
  };

  // Place it above the selection, or below when there is no room above.
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element || !show) return;
    const start = view.coordsAtPos(from);
    const end = view.coordsAtPos(to);
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const center = (start.left + end.right) / 2;
    const left = Math.max(8, Math.min(center - width / 2, innerWidth - width - 8));
    const below = Math.max(8, Math.min(end.bottom + 10, innerHeight - height - 8));
    const top = start.top - height - 10 >= 8 ? start.top - height - 10 : below;
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
  });

  // Alt+F10 moves from the text into the toolbar.
  useEffect(() => {
    const reach = (event: KeyboardEvent) => {
      if (event.altKey && event.key === "F10" && bar.current) {
        event.preventDefault();
        bar.current.querySelector<HTMLElement>("[data-item]")?.focus();
      }
    };
    addEventListener("keydown", reach);
    return () => removeEventListener("keydown", reach);
  }, []);

  // A closed bar forgets a half-made request, a half-written figure field and a crop not applied.
  useEffect(() => {
    if (!show && asking) setAsking(false);
    if (describing !== null && (!show || figure === null)) setDescribing(null);
    if (cropping !== null && (!show || figure?.node.attrs["id"] !== cropping.id)) {
      cropping.session.cancel();
      clearTimeout(sayLater.current);
      setCropping(null);
    }
  });

  const finishCrop = (keep: boolean) => {
    if (cropping === null) return;
    const { session } = cropping;
    const pos = figure?.pos;
    clearTimeout(sayLater.current);
    setCropping(null);
    if (!keep) {
      session.cancel();
      view.focus();
      return;
    }
    const crop = session.finish();
    if (pos === undefined) return;
    run((s, dispatch) => {
      if (JSON.stringify(s.doc.nodeAt(pos)?.attrs["crop"] ?? null) !== JSON.stringify(crop))
        dispatch?.(s.tr.setNodeAttribute(pos, "crop", crop));
      return true;
    });
  };
  const finishNow = useRef(finishCrop);
  finishNow.current = finishCrop;

  // While a crop is drawn the text keeps focus: arrow keys move the frame, Shift with them resizes
  // it, Enter applies and Escape cancels.
  useEffect(() => {
    if (cropping === null) return;
    const keys = (event: KeyboardEvent) => {
      const step = event.altKey ? 0.002 : 0.02;
      const moves: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const move = moves[event.key];
      if (move) cropping.session.nudge(move[0], move[1], event.shiftKey);
      else if (event.key === "Enter") finishNow.current(true);
      else if (event.key === "Escape") finishNow.current(false);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    view.dom.addEventListener("keydown", keys, true);
    // Focus stays in the text, so the text is what names the keys.
    view.dom.setAttribute("aria-describedby", "crop-hint");
    return () => {
      view.dom.removeEventListener("keydown", keys, true);
      view.dom.removeAttribute("aria-describedby");
    };
  }, [cropping, view]);

  // One tab stop: the control last focused; arrow keys move between them.
  useEffect(() => {
    const items = [...(bar.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])];
    const active = items.find((item) => item === document.activeElement) ?? items[0];
    for (const item of items) item.tabIndex = item === active ? 0 : -1;
  });

  if (!show)
    return (
      <p className="visually-hidden" role="status">
        {said}
      </p>
    );

  const kind = kindOf(state);
  const mark = (label: string, type: MarkType, Icon: typeof Bold) => (
    <button
      type="button"
      data-item
      aria-label={label}
      title={label}
      aria-pressed={markActive(state, type)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => run(toggle(type))}
    >
      <Icon size={16} aria-hidden="true" />
    </button>
  );
  const href = markAttr(state, marks.link, "href");
  const showTools = !linking && !asking;
  const startAsk = textSelected && onAsk ? () => setAsking(true) : undefined;

  return (
    <>
      <div
        ref={bar}
        className="selection-bar"
        role="toolbar"
        aria-label="Selection actions and formatting"
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            view.focus();
            return;
          }
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          if (event.target instanceof HTMLInputElement) return;
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-item]")];
          const at = items.indexOf(event.target as HTMLElement);
          const next =
            items[(at + (event.key === "ArrowRight" ? 1 : -1) + items.length) % items.length];
          event.preventDefault();
          next?.focus();
        }}
      >
        {textSelected && asking && onAsk && (
          <form
            className="ask-card"
            aria-label="Ask your agent"
            onSubmit={(event) => {
              event.preventDefault();
              const value = String(new FormData(event.currentTarget).get("ask") ?? "").trim();
              if (value === "") return;
              onAsk(value);
              setAsking(false);
              view.focus();
            }}
          >
            <div className="ask-field">
              <Sparkles size={15} aria-hidden="true" />
              <input
                name="ask"
                data-item
                aria-label="What should your agent do with the selection?"
                placeholder="Ask your agent to change this…"
                autoFocus
                maxLength={2000}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setAsking(false);
                    view.focus();
                  }
                }}
              />
              <button type="submit" data-item className="text-button">
                Ask
              </button>
            </div>
            <div className="ask-presets" role="group" aria-label="Quick rewrites">
              {presets.map(([name, label, words]) => (
                <button
                  key={name}
                  type="button"
                  data-item
                  className="chip"
                  onClick={() => {
                    onAsk(words, name);
                    setAsking(false);
                    view.focus();
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </form>
        )}
        {showTools && passage && (
          <PassageActions view={view} onComment={onComment} onAsk={startAsk} />
        )}
        {showTools && textSelected && (
          <>
            <div role="group" aria-label="Block">
              <select
                data-item
                aria-label="Block kind"
                value={kinds.some(([value]) => value === kind) ? kind : "paragraph"}
                onChange={(event) => {
                  const chosen = kinds.find(([value]) => value === event.target.value);
                  if (chosen) run(turnInto(chosen[2]));
                }}
              >
                {kinds.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <Separator />
            <div role="group" aria-label="Style">
              {mark("Bold", marks.strong, Bold)}
              {mark("Italic", marks.em, Italic)}
              {mark("Underline", marks.underline, Underline)}
              {mark("Strikethrough", marks.strike, Strikethrough)}
              {mark("Code", marks.code, Code)}
              <button
                type="button"
                data-item
                aria-label="Link"
                title="Link"
                aria-pressed={typeof href === "string"}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setLinking(true)}
              >
                <Link size={16} aria-hidden="true" />
              </button>
            </div>
            <Separator />
            <div role="group" aria-label="Colour and alignment">
              <Swatches
                label="Highlight"
                icon={<Highlighter size={16} aria-hidden="true" />}
                colors={highlightColors}
                kind="highlight"
                current={markAttr(state, marks.highlight, "color")}
                onPick={(color) => run(setMark(marks.highlight, color ? { color } : null))}
              />
              <Swatches
                label="Text colour"
                icon={<Baseline size={16} aria-hidden="true" />}
                colors={textColors}
                kind="ink"
                current={markAttr(state, marks.color, "color")}
                onPick={(color) => run(setMark(marks.color, color ? { color } : null))}
              />
              <Choices
                label="Alignment"
                icon={(() => {
                  const align = around(view, ["paragraph", "heading"])?.node.attrs["align"] as
                    | keyof typeof alignIcons
                    | null;
                  const Icon = alignIcons[align ?? "left"];
                  return <Icon size={16} aria-hidden="true" />;
                })()}
                options={alignments.map((align) => {
                  const Icon = alignIcons[align];
                  return {
                    value: align,
                    label: align[0]?.toUpperCase() + align.slice(1),
                    icon: <Icon size={15} aria-hidden="true" />,
                  };
                })}
                current={
                  (around(view, ["paragraph", "heading"])?.node.attrs["align"] as string | null) ??
                  "left"
                }
                onPick={(align) => run(setAlign(align === "left" ? null : align))}
              />
            </div>
          </>
        )}
        {textSelected && linking && (
          <form
            className="link-field"
            onSubmit={(event) => {
              event.preventDefault();
              const value = String(new FormData(event.currentTarget).get("href") ?? "").trim();
              if (value === "") run(setMark(marks.link, null));
              else if (safeHref(value)) run(setMark(marks.link, { href: value }));
              else if (/^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(value))
                run(setMark(marks.link, { href: `https://${value}` }));
              else {
                setSaid(
                  "A link starts with https://, mailto: or # for a heading in this document.",
                );
                return;
              }
              setLinking(false);
            }}
          >
            <input
              name="href"
              data-item
              aria-label="Link address"
              placeholder="https://… or # for a heading"
              defaultValue={typeof href === "string" ? href : ""}
              list={headingList}
              autoFocus
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setLinking(false);
                  view.focus();
                }
              }}
            />
            <datalist id={headingList}>
              {contents(state.doc).map((heading) => (
                <option key={String(heading.attrs["id"])} value={`#${String(heading.attrs["id"])}`}>
                  {heading.textContent}
                </option>
              ))}
            </datalist>
            <button type="submit" data-item className="text-button">
              Apply
            </button>
            {typeof href === "string" && (
              <button
                type="button"
                data-item
                className="text-button"
                onClick={() => {
                  run(setMark(marks.link, null));
                  setLinking(false);
                }}
              >
                Remove
              </button>
            )}
          </form>
        )}
        {showTools && inTable && (
          <>
            {textSelected && <Separator />}
            <div role="group" aria-label="Table">
              <ToolButton label="Add a row below" onClick={() => run(addRowAfter)}>
                <Rows3 size={16} aria-hidden="true" />
              </ToolButton>
              <ToolButton label="Add a column to the right" onClick={() => run(addColumnAfter)}>
                <Columns3 size={16} aria-hidden="true" />
              </ToolButton>
              <ToolButton
                label="Merge cells"
                onClick={() => run(mergeCells)}
                disabled={!mergeCells(state)}
              >
                <TableCellsMerge size={16} aria-hidden="true" />
              </ToolButton>
              <ToolButton
                label="Split cell"
                onClick={() => run(splitCell)}
                disabled={!splitCell(state)}
              >
                <TableCellsSplit size={16} aria-hidden="true" />
              </ToolButton>
              <Swatches
                label="Cell colour"
                icon={<span className="cell-icon" aria-hidden="true" />}
                colors={cellColors}
                kind="cell"
                current={null}
                onPick={(color) => run(setCellAttr("background", color))}
              />
              <Choices
                label="Table width"
                icon={
                  <span className="width-label">
                    {widthNames[String(inTable.node.attrs["width"])]}
                  </span>
                }
                options={tableWidths.map((width) => ({
                  value: width,
                  label: widthNames[width] ?? width,
                }))}
                current={String(inTable.node.attrs["width"])}
                onPick={(width) =>
                  run((s, dispatch) => {
                    dispatch?.(s.tr.setNodeAttribute(inTable.pos, "width", width));
                    return true;
                  })
                }
              />
              <ToolButton
                label="Copy as Markdown"
                onClick={async () => {
                  const done = await copyText(tableLines(inTable.node).join("\n"));
                  setSaid(
                    done
                      ? "Table copied as Markdown."
                      : "Copying failed; select the table and copy it instead.",
                  );
                }}
              >
                <Copy size={16} aria-hidden="true" />
              </ToolButton>
              <ToolButton label="Delete row" onClick={() => run(deleteRow)}>
                <Trash2 size={16} aria-hidden="true" />
                <span className="tool-word">Row</span>
              </ToolButton>
              <ToolButton label="Delete column" onClick={() => run(deleteColumn)}>
                <Trash2 size={16} aria-hidden="true" />
                <span className="tool-word">Column</span>
              </ToolButton>
            </div>
          </>
        )}
        {inCallout && !inTable && !textSelected && (
          <div role="group" aria-label="Callout">
            <select
              data-item
              aria-label="Callout kind"
              value={String(inCallout.node.attrs["tone"])}
              onChange={(event) => {
                const tone = event.target.value;
                run((s, dispatch) => {
                  dispatch?.(s.tr.setNodeAttribute(inCallout.pos, "tone", tone));
                  return true;
                });
              }}
            >
              {calloutTones.map((tone) => (
                <option key={tone} value={tone}>
                  {toneNames[tone]}
                </option>
              ))}
            </select>
          </div>
        )}
        {figure && describing !== null && (
          <form
            className="link-field"
            key={`${figure.pos}-${describing}`}
            onSubmit={(event) => {
              event.preventDefault();
              const value = String(new FormData(event.currentTarget).get("text") ?? "").trim();
              const pos = figure.pos;
              run((s, dispatch) => {
                dispatch?.(s.tr.setNodeAttribute(pos, describing, value));
                return true;
              });
              setDescribing(null);
            }}
          >
            <input
              name="text"
              data-item
              aria-label={describing === "alt" ? "Alt text" : "Caption"}
              placeholder={
                describing === "alt"
                  ? "What the picture shows, for people who can’t see it"
                  : "A caption under the figure"
              }
              defaultValue={String(figure.node.attrs[describing] ?? "")}
              maxLength={describing === "alt" ? maxAlt : maxCaption}
              autoFocus
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setDescribing(null);
                  view.focus();
                }
              }}
            />
            <button type="submit" data-item className="text-button">
              Apply
            </button>
          </form>
        )}
        {figure && cropping !== null && (
          <div role="group" aria-label="Crop the picture">
            <span className="tool-hint" id="crop-hint">
              Drag the frame or its edges, or use arrow keys: Shift resizes
              <span className="visually-hidden">
                , Alt moves in fine steps, Enter applies and Escape cancels.
              </span>
            </span>
            <ToolButton label="Whole picture" onClick={() => cropping.session.reset()}>
              <span className="tool-word">Reset</span>
            </ToolButton>
            <ToolButton label="Cancel crop" onClick={() => finishCrop(false)}>
              <span className="tool-word">Cancel</span>
            </ToolButton>
            <button
              type="button"
              data-item
              className="text-button"
              aria-describedby="crop-hint"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => finishCrop(true)}
            >
              Apply
            </button>
          </div>
        )}
        {figure && describing === null && cropping === null && (
          <div role="group" aria-label={figureNames[figure.node.type.name] ?? "Figure"}>
            <Choices
              label="Width"
              icon={
                <span className="width-label">
                  {figure.node.attrs["width"] === null
                    ? figure.node.type.name === "image"
                      ? "Natural size"
                      : "Page width"
                    : `${String(figure.node.attrs["width"])}%`}
                </span>
              }
              options={figureWidths.map(([value, label]) => ({
                value,
                // Without a width a picture keeps its own size; a chart or diagram fills the page.
                label: value === "auto" && figure.node.type.name !== "image" ? "Page width" : label,
              }))}
              current={
                figure.node.attrs["width"] === null ? "auto" : String(figure.node.attrs["width"])
              }
              onPick={(value) => {
                const pos = figure.pos;
                run((s, dispatch) => {
                  dispatch?.(
                    s.tr.setNodeAttribute(pos, "width", value === "auto" ? null : Number(value)),
                  );
                  return true;
                });
              }}
            />
            <Choices
              label="Alignment"
              icon={(() => {
                const Icon =
                  alignIcons[
                    (figure.node.attrs["align"] as "left" | "center" | "right" | null) ?? "left"
                  ];
                return <Icon size={16} aria-hidden="true" />;
              })()}
              options={figureAligns.map((align) => {
                const Icon = alignIcons[align];
                return {
                  value: align,
                  label: align[0]?.toUpperCase() + align.slice(1),
                  icon: <Icon size={15} aria-hidden="true" />,
                };
              })}
              current={String(figure.node.attrs["align"] ?? "left")}
              onPick={(align) => {
                const pos = figure.pos;
                run((s, dispatch) => {
                  dispatch?.(s.tr.setNodeAttribute(pos, "align", align === "left" ? null : align));
                  return true;
                });
              }}
            />
            {figure.node.type.name === "image" && (
              <ToolButton
                label={figure.node.attrs["crop"] ? "Change the crop" : "Crop"}
                onClick={() => {
                  const session = cropImage(view, figure.pos, sayFrame);
                  if (session === null) return;
                  setCropping({ session, id: String(figure.node.attrs["id"]) });
                  setSaid(cropWords(figure.node.attrs["crop"] as Crop | null));
                  // Arrow keys move the frame from the text, wherever the Crop button was pressed.
                  view.focus();
                }}
              >
                <CropIcon size={16} aria-hidden="true" />
              </ToolButton>
            )}
            {figure.node.type.name === "image" && (
              <ToolButton label="Alt text" onClick={() => setDescribing("alt")}>
                <span className="tool-word">
                  {figure.node.attrs["alt"] ? "Alt text" : "Add alt text"}
                </span>
              </ToolButton>
            )}
            <ToolButton label="Caption" onClick={() => setDescribing("caption")}>
              <span className="tool-word">
                {figure.node.attrs["caption"] ? "Caption" : "Add caption"}
              </span>
            </ToolButton>
          </div>
        )}
        {inCode && (
          <div role="group" aria-label="Code block">
            <input
              data-item
              className="language-field"
              aria-label="Code language"
              placeholder="Language"
              defaultValue={String(inCode.node.attrs["language"] ?? "")}
              key={inCode.pos}
              spellCheck={false}
              maxLength={32}
              onChange={(event) => {
                const value = event.target.value.trim();
                if (value !== "" && !/^[\w#+.-]{1,32}$/.test(value)) return;
                if (inCode)
                  view.dispatch(
                    view.state.tr.setNodeAttribute(inCode.pos, "language", value || null),
                  );
              }}
            />
          </div>
        )}
      </div>
      <p className="visually-hidden" role="status">
        {said}
      </p>
    </>
  );
}

function Separator() {
  return <span className="separator" role="separator" aria-orientation="vertical" />;
}

function ToolButton({
  label,
  onClick,
  disabled = false,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-item
      aria-label={label}
      title={label}
      aria-disabled={disabled || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => !disabled && onClick()}
    >
      {children}
    </button>
  );
}

/** A colour button with its panel of swatches and a "None" that clears it. */
function Swatches({
  label,
  icon,
  colors,
  kind,
  current,
  onPick,
}: {
  label: string;
  icon: ReactNode;
  colors: readonly string[];
  kind: "highlight" | "ink" | "cell";
  current: unknown;
  onPick: (color: string | null) => void;
}) {
  const panel = useId();
  const ref = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        type="button"
        data-item
        aria-label={label}
        title={label}
        popoverTarget={panel}
        onMouseDown={(event) => event.preventDefault()}
      >
        {icon}
      </button>
      <div
        id={panel}
        ref={ref}
        popover="auto"
        className="panel swatch-panel"
        aria-label={label}
        role="group"
      >
        <button
          type="button"
          className="swatch none"
          aria-label="None"
          title="None"
          aria-pressed={current === null}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            ref.current?.hidePopover();
            onPick(null);
          }}
        />
        {colors.map((color) => (
          <button
            key={color}
            type="button"
            className={`swatch ${kind}`}
            data-color={color}
            aria-label={color[0]?.toUpperCase() + color.slice(1)}
            title={color[0]?.toUpperCase() + color.slice(1)}
            aria-pressed={current === color}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              ref.current?.hidePopover();
              onPick(color);
            }}
          />
        ))}
      </div>
    </>
  );
}

/** A button with a small panel of exclusive choices. */
function Choices({
  label,
  icon,
  options,
  current,
  onPick,
}: {
  label: string;
  icon: ReactNode;
  options: { value: string; label: string; icon?: ReactNode }[];
  current: string;
  onPick: (value: string) => void;
}) {
  const panel = useId();
  const ref = useRef<HTMLDivElement>(null);
  return (
    <>
      <button
        type="button"
        data-item
        aria-label={label}
        title={label}
        popoverTarget={panel}
        onMouseDown={(event) => event.preventDefault()}
      >
        {icon}
      </button>
      <div
        id={panel}
        ref={ref}
        popover="auto"
        className="panel choice-panel"
        role="group"
        aria-label={label}
      >
        <div className="panel-items">
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={current === option.value}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                ref.current?.hidePopover();
                onPick(option.value);
              }}
            >
              {option.icon}
              {option.label}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
