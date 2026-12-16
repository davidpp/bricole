// The slash menu as drawn: the plugin (blockMenuState.ts) decides when it is open, what matches and which
// entry is selected; this draws the list at the caret. Focus stays in the text, which points at the
// selected option with aria-activedescendant.
import {
  Bot,
  Calendar,
  ChartColumnBig,
  ChevronRight,
  Code2,
  FileCode,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Image,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  type LucideIcon,
  Megaphone,
  MessageSquareQuote,
  Minus,
  Paperclip,
  Pilcrow,
  Quote,
  Sheet,
  Sigma,
  SquareChevronDown,
  Table,
  User,
  Workflow,
} from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { type MenuState, menuId } from "./menu";

const icons: Record<string, LucideIcon> = {
  text: Pilcrow,
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  bullets: List,
  numbers: ListOrdered,
  checks: ListChecks,
  table: Table,
  callout: Megaphone,
  toggle: ChevronRight,
  quote: Quote,
  code: Code2,
  divider: Minus,
  toc: ListTree,
  instructions: Bot,
  image: Image,
  file: Paperclip,
  chart: ChartColumnBig,
  diagram: Workflow,
  formula: Sigma,
  csv: Sheet,
  markdown: FileCode,
  prompt: MessageSquareQuote,
  date: Calendar,
  dropdown: SquareChevronDown,
  person: User,
  tab: FileText,
  artifact: Link2,
};

export function BlockMenu({ menu }: { menu: MenuState | null }) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = list.current;
    if (!element || !menu) return;
    const height = element.offsetHeight;
    const width = element.offsetWidth;
    element.style.left = `${Math.max(8, Math.min(menu.left, innerWidth - width - 8))}px`;
    element.style.top = `${menu.bottom + height + 8 <= innerHeight ? menu.bottom + 6 : Math.max(4, menu.top - height - 6)}px`;
    element.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  });
  if (!menu) return null;
  return (
    <div
      ref={list}
      id={menuId}
      className="block-menu"
      role="listbox"
      aria-label={menu.label ?? "Insert a block"}
    >
      {menu.entries.map((entry, index) => {
        const Icon = icons[entry.icon] ?? Pilcrow;
        return (
          <div
            key={`${entry.icon}-${index}`}
            id={`${menuId}-${index}`}
            role="option"
            aria-selected={index === menu.selected}
            className="block-option"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => menu.choose(index)}
          >
            <Icon size={16} aria-hidden="true" />
            <span className="block-label">{entry.label}</span>
            {entry.detail && <span className="block-detail">{entry.detail}</span>}
          </div>
        );
      })}
      {menu.note && (
        <p className="block-note" role="option" aria-disabled="true" aria-selected="false">
          {menu.note}
        </p>
      )}
    </div>
  );
}
