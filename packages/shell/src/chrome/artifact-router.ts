import {
  createRootRoute,
  createRoute,
  createRouter,
  type RouterHistory,
} from "@tanstack/react-router";
import { shareablePath, withViewPath } from "@bricole/protocol/routes";

// Each artifact opens as a fresh, authorized Worker document. Within that document the router
// updates the app view and card independently, leaving the frame and any pending draft mounted.
export function artifactRouter(history?: RouterHistory) {
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: "/a/$artifact",
    validateSearch: (search: Record<string, unknown>) => {
      const path = search["path"];
      return { path: typeof path === "string" && shareablePath(path) ? path : "/" };
    },
  });
  return createRouter({
    ...(history && { history }),
    routeTree: root.addChildren([route]),
    parseSearch: (raw) => Object.fromEntries(new URLSearchParams(raw)),
    stringifySearch: ({ path }) => (typeof path === "string" ? withViewPath("", path) : ""),
    defaultHashScrollIntoView: false,
  });
}

export function artifactNavigation(artifact: string, restoreView: (path: string) => void) {
  const router = artifactRouter();
  const cards =
    "showPopover" in HTMLElement.prototype
      ? [...document.querySelectorAll<HTMLElement>(".card[popover]")]
      : [];
  const currentCard = () => router.history.location.hash.slice(1);
  function closeOthers(wanted: HTMLElement | undefined) {
    for (const card of cards) {
      if (card !== wanted && card.matches(":popover-open")) card.hidePopover();
    }
  }
  function restore() {
    const wanted = cards.find((card) => card.id === currentCard());
    closeOthers(wanted);
    if (wanted && !wanted.matches(":popover-open")) wanted.showPopover();
  }
  // Each card puts focus on its first control as it opens (its `autofocus`, in the popover focusing
  // steps). The browser hands focus back on close only to an element still there to take it, and
  // not from the manual comments card, so a card that closes with focus inside it, or with focus
  // lost to the page, gives it to the bar control it opened from: its own button, or More.
  const openers = new Map<HTMLElement, HTMLElement>();
  function handBack(card: HTMLElement) {
    const opener = openers.get(card) ?? openerOf(card);
    openers.delete(card);
    const active = document.activeElement;
    if (active !== null && active !== document.body && !card.contains(active)) return;
    opener?.focus({ preventScroll: true });
  }
  router.history.subscribe((event) => {
    void router.load(event);
    if (
      event.action.type === "BACK" ||
      event.action.type === "FORWARD" ||
      event.action.type === "GO"
    ) {
      const path = new URLSearchParams(event.location.search).get("path") ?? "/";
      if (shareablePath(path)) restoreView(path);
    }
    restore();
  });
  void router.load();
  restore();
  // A card opened from a bar menu would nest in the menu's popover stack and bring the menu back
  // when it closes. The menu closes first instead, and the card opens as if from the menu's own
  // button, so closing it hands focus back to that button.
  for (const item of document.querySelectorAll<HTMLButtonElement>(
    ".bar-menu button[popovertarget]",
  )) {
    const menu = item.closest<HTMLElement>(".bar-menu");
    const card = cards.find((each) => each.id === item.getAttribute("popovertarget"));
    if (!menu || !card) continue;
    item.addEventListener("click", (event) => {
      event.preventDefault();
      const trigger = document.querySelector<HTMLElement>(`[popovertarget="${menu.id}"]`);
      if (menu.matches(":popover-open")) menu.hidePopover();
      if (card.matches(":popover-open")) return;
      if (trigger) openers.set(card, trigger);
      card.showPopover(trigger ? { source: trigger } : undefined);
    });
  }
  for (const card of cards) {
    card.addEventListener("beforetoggle", (event) => {
      if ((event as ToggleEvent).newState !== "open") return;
      closeOthers(card);
    });
    card.addEventListener("toggle", () => {
      if (!card.matches(":popover-open")) handBack(card);
      const hash = cards.find((item) => item.matches(":popover-open"))?.id ?? "";
      if (hash !== currentCard()) {
        void router.navigate({
          to: "/a/$artifact",
          params: { artifact },
          search: true,
          hash,
          resetScroll: false,
        });
      }
    });
  }

  return (path: string) => {
    const current = new URLSearchParams(router.history.location.search).get("path") ?? "/";
    if (current !== path) {
      void router.navigate({
        to: "/a/$artifact",
        params: { artifact },
        search: { path },
        hash: currentCard(),
        replace: true,
        resetScroll: false,
      });
    }
  };
}

/** The bar control a card opens from: its own button, or the menu's button for a card in a menu. */
function openerOf(card: HTMLElement): HTMLElement | null {
  const menu = document
    .querySelector(`.bar-menu [popovertarget="${card.id}"]`)
    ?.closest(".bar-menu");
  return outside(card.id) ?? (menu ? outside(menu.id) : null);
}

function outside(id: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[popovertarget="${id}"]:not(.card *, .bar-menu *)`);
}

/**
 * Where a share-link visitor's shell mirrors the app's view: its own address with
 * `?path=`, the link's fragment kept after it, since the fragment is the link itself.
 */
export function visitAddress(base: string, path: string, hash: string): string {
  return withViewPath(base, path) + hash;
}

/** Mirrors the view into a visitor's address by replacing the entry, never adding one. */
export function visitNavigation(base: string): (path: string) => void {
  return (path) => {
    const next = visitAddress(base, path, location.hash);
    if (next !== location.pathname + location.search + location.hash)
      history.replaceState(history.state, "", next);
  };
}
