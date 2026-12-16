import { listingRouter, type ListingPath } from "./listing-filter";

// The listing pages' one filter: the library, Connected agents and People.

/** Each listing page's filterable rows and what one row is called. */
const listings: Record<ListingPath, { selector: string; one: string; many: string }> = {
  "/": { selector: ".listing .artifacts > li", one: "artifact", many: "artifacts" },
  "/connections": { selector: ".connections .agent", one: "agent", many: "agents" },
  "/people": { selector: ".people-items > li", one: "person", many: "people" },
};

/**
 * The library's sort and layout links, which carry the typed filter in their fragment so it survives
 * the switch. apps/host's home.test.ts reads this selector against the rendered page.
 */
const switches = ".view-switch a, .sort-switch a";

const isListing = (path: string): path is ListingPath => Object.hasOwn(listings, path);

/** Binds the page's filter field, when the page is a listing that has one. */
export function bindListing(): void {
  const field = document.querySelector<HTMLInputElement>("[data-host-filter] input");
  const status = document.querySelector<HTMLElement>('[data-host-filter] [role="status"]');
  const path = location.pathname;
  if (field && status && isListing(path)) {
    const listing = listings[path];
    const artifacts = path === "/";
    const router = listingRouter(path);
    const rows = Array.from(document.querySelectorAll<HTMLElement>(listing.selector), (row) => ({
      row,
      text: (row.textContent ?? "").normalize("NFC").toLocaleLowerCase(),
    }));
    const links = document.querySelectorAll<HTMLAnchorElement>(switches);
    const disconnectAll = document.querySelector<HTMLElement>(".connections-all");
    // A section whose rows all miss hides with them; with nothing left, the page says so.
    const sections = artifacts
      ? Array.from(document.querySelectorAll<HTMLElement>(".listing"))
      : [];
    const nothing = document.querySelector<HTMLElement>("[data-filter-empty]");
    const apply = () => {
      const value = new URLSearchParams(router.history.location.hash.slice(1)).get("filter") ?? "";
      for (const link of links) link.hash = router.history.location.hash;
      const term = value.trim().normalize("NFC").toLocaleLowerCase();
      if (field.value !== value) field.value = value;
      let count = 0;
      for (const { row, text } of rows) {
        row.hidden = !text.includes(term);
        if (!row.hidden) count++;
      }
      if (disconnectAll) disconnectAll.hidden = term !== "";
      for (const section of sections)
        section.hidden = term !== "" && !section.querySelector(".artifacts > li:not([hidden])");
      if (nothing) nothing.hidden = term === "" || count > 0;
      status.textContent = term
        ? `${count} matching ${count === 1 ? listing.one : listing.many}`
        : "";
    };
    router.history.subscribe((event) => {
      void router.load(event);
      apply();
    });
    void router.load();
    apply();
    field.addEventListener("input", () => {
      void router.navigate({
        search: true,
        hash: field.value ? new URLSearchParams({ filter: field.value }).toString() : "",
        replace: true,
        resetScroll: false,
      });
    });
    field.disabled = false;
  }
}
