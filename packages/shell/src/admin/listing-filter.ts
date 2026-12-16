import { createRootRoute, createRoute, createRouter } from "@tanstack/react-router";

/** The host pages whose listing the filter serves. */
export type ListingPath = "/" | "/connections" | "/people";

export function listingRouter(path: ListingPath) {
  const root = createRootRoute();
  const listing = createRoute({
    getParentRoute: () => root,
    path,
  });
  return createRouter({
    routeTree: root.addChildren([listing]),
    defaultHashScrollIntoView: false,
    // Cursors are opaque strings, including numbers and leading zeroes. The library repeats
    // `property` once per filter, so a repeated name keeps every value, in order.
    parseSearch: (raw) => {
      const search: Record<string, string | string[]> = {};
      for (const [name, value] of new URLSearchParams(raw)) {
        const held = search[name];
        search[name] =
          held === undefined ? value : [...(Array.isArray(held) ? held : [held]), value];
      }
      return search;
    },
    stringifySearch: (search) => {
      const params = new URLSearchParams();
      for (const [name, value] of Object.entries(search))
        for (const each of Array.isArray(value) ? value : [value])
          params.append(name, String(each));
      const value = params.toString();
      return value ? "?" + value : "";
    },
  });
}
