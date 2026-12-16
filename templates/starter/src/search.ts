// The views, as the search parameters of the one route. A view is `?show=open`, never a path: the
// host serves files by path, so every view must be the one index.html.

export type Show = "all" | "open" | "done";
const shows: readonly Show[] = ["all", "open", "done"];

/** The view a URL's search names; "all" is the default and stays out of the URL. */
export function parseSearch(search: Record<string, unknown>): { show?: Show } {
  const show = shows.find((value) => value === search["show"]);
  return show === undefined || show === "all" ? {} : { show };
}
