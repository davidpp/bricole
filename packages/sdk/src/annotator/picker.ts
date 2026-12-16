import { maxLabelChars } from "@bricole/protocol/constants";
import type { CommentTarget } from "../types";
import { currentPath, labelOf, partOf } from "./anchor";

type Mode = "off" | "ready" | "pick" | "locked";
type Point = { x: number; y: number };

const controls = "button, a[href], input, select, textarea, label, summary, [role=button]";
const editing = "input,textarea,select,[contenteditable]:not([contenteditable=false])";
const attribute = "data-bricole-picked";

function name(element: Element): string {
  return (element.getAttribute("aria-label")?.trim() || labelOf(element) || element.localName)
    .slice(0, maxLabelChars - 2)
    .toWellFormed();
}

function pickedLabel(element: Element): string {
  const section = element.closest("section,article,tr,fieldset");
  const context = section?.querySelector("h1,h2,h3,h4,th,legend")?.textContent?.trim();
  const label = name(element);
  return (context && context !== label ? context + " · " + label : label)
    .slice(0, maxLabelChars)
    .toWellFormed();
}

/** Positional references are valid only in the revision that produced them. DOM ids survive a publish. */
function keyOf(element: Element, revision: number): string | undefined {
  if (
    element.id &&
    !/\s|\p{Cc}/u.test(element.id) &&
    element.id.length <= 122 &&
    document.getElementById(element.id) === element
  )
    return "ui:id:" + element.id;
  const steps: number[] = [];
  let node = element;
  while (node !== document.body) {
    const parent = node.parentElement;
    if (!parent) return;
    steps.unshift(Array.prototype.indexOf.call(parent.children, node) as number);
    node = parent;
  }
  const key = `ui:r${revision}:${steps.join(".")}:${element.localName}`;
  return key.length <= 128 ? key : undefined;
}

const suppress = (event: Event) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

const candidate = (target: EventTarget | null) => {
  if (
    !(target instanceof Element) ||
    !document.body.contains(target) ||
    target === document.body ||
    target.closest("[data-bricole=comment-button]")
  )
    return;
  return target.closest(controls) ?? target;
};

function visible(element: Element | null | undefined): element is Element {
  if (!element || !element.isConnected || element.closest("[hidden],[inert]")) return false;
  const rect = element.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  );
}

function firstVisible(
  sibling: Element | null,
  direction: "nextElementSibling" | "previousElementSibling" = "nextElementSibling",
): Element | undefined {
  for (let node = sibling; node; node = node[direction]) {
    if (visible(node)) return candidate(node);
  }
  return undefined;
}

export function elementPicker(
  revision: number,
  propose: (target: CommentTarget, point: Point) => void,
  toggle: (enabled: boolean) => void,
) {
  let mode: Mode = "off";
  let marked: Element | undefined;
  const style = document.createElement("style");
  // The host's brand draws the edge, lifted in a dark page as the host lifts it, and its crayon
  // yellow tints the part (apps/host/src/edge/shell/ui/tokens.css), under the names an app may set.
  // Forced colours drop the tint and keep the edge.
  style.textContent = `[${attribute}] { outline: 3px solid var(--bricole-brand-ink, var(--bricole-brand, #17613f)) !important; outline-offset: -2px !important; box-shadow: inset 0 0 0 100vmax color-mix(in oklab, var(--bricole-brand-2, #f5bc0b) 22%, transparent) !important; cursor: crosshair !important; }
@supports (color: light-dark(red, red)) { [${attribute}] { outline-color: light-dark(var(--bricole-brand-ink, var(--bricole-brand, #17613f)), var(--bricole-brand-ink, #5bbf8c)) !important; } }
@media (forced-colors: active) { [${attribute}] { outline-color: Highlight !important; } }`;
  document.head.append(style);
  const mark = (element?: Element) => {
    if (marked === element) return;
    marked?.removeAttribute(attribute);
    marked = element;
    marked?.setAttribute(attribute, "");
  };
  const pick = (element: Element, point: Point) => {
    const key = keyOf(element, revision);
    const part = partOf(element) ?? (key ? { element: key } : undefined);
    if (!part) return;
    mark(element);
    mode = "locked";
    propose({ path: currentPath(), part, label: pickedLabel(element) }, point);
  };
  window.addEventListener(
    "pointermove",
    (event) => {
      if (mode === "pick" && event.pointerType !== "touch") mark(candidate(event.target));
    },
    true,
  );
  for (const type of [
    "pointerdown",
    "pointerup",
    "mousedown",
    "mouseup",
    "auxclick",
    "dblclick",
  ] as const)
    window.addEventListener(
      type,
      (event) => {
        if (mode === "pick" || mode === "locked") suppress(event);
      },
      true,
    );
  window.addEventListener(
    "click",
    (event) => {
      if (mode !== "pick" && mode !== "locked") return;
      suppress(event);
      const element = candidate(event.target);
      if (mode === "pick" && element) pick(element, { x: event.clientX, y: event.clientY });
    },
    true,
  );
  window.addEventListener(
    "focusin",
    (event) => {
      if (mode === "pick") mark(candidate(event.target));
    },
    true,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (
        mode === "off" ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.repeat
      )
        return;
      const shortcut = event.altKey && event.shiftKey && event.code === "KeyA";
      if (
        (shortcut && !(event.target instanceof Element && event.target.closest(editing))) ||
        (event.key === "Escape" && mode !== "ready")
      ) {
        suppress(event);
        return toggle(mode === "ready");
      }
      if (mode !== "pick" || event.altKey || event.shiftKey) return;
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", " "].includes(event.key))
        return;
      if (!visible(marked)) {
        suppress(event);
        const initial = [
          candidate(document.activeElement),
          document.querySelector("main"),
          firstVisible(document.body.firstElementChild),
        ].find(visible);
        if (initial) {
          mark(initial);
          initial.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        return;
      }
      const element = marked;
      const arrows: Record<string, Element | null | undefined> = {
        ArrowUp: element.parentElement,
        ArrowDown: firstVisible(element.firstElementChild),
        ArrowLeft: firstVisible(element.previousElementSibling, "previousElementSibling"),
        ArrowRight: firstVisible(element.nextElementSibling),
      };
      if (event.key in arrows) {
        suppress(event);
        const next = candidate(arrows[event.key] ?? null);
        if (visible(next)) {
          mark(next);
          next.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      } else if (event.key === "Enter" || event.key === " ") {
        suppress(event);
        const rect = element.getBoundingClientRect();
        pick(element, { x: rect.right, y: rect.bottom });
      }
    },
    true,
  );
  return {
    set(next: Mode) {
      mode = next;
      if (next !== "locked") mark();
    },
    resolve(key: string, label?: string): Element | undefined {
      if (key.startsWith("ui:id:")) return document.getElementById(key.slice(6)) ?? undefined;
      const prefix = `ui:r${revision}:`;
      if (!key.startsWith(prefix)) return;
      const [path, tag] = key.slice(prefix.length).split(":");
      if (!path || !/^\d+(\.\d+)*$/.test(path)) return;
      let node: Element | undefined = document.body;
      for (const step of path.split(".")) node = node?.children[Number(step)];
      return node && node.localName === tag && pickedLabel(node) === label ? node : undefined;
    },
  };
}
