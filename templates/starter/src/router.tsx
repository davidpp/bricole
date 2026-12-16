// The app's router: one route, "/", whose views are search parameters (search.ts). Add a view by
// widening parseSearch; add a screen as a component the route renders for that view.
import type { BrowserBricole } from "@bricole/sdk/browser";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
} from "@tanstack/react-router";
import { parseSearch } from "./search";
import { view } from "./todos-page.tsx";

// The one place the router names the view; main.tsx takes the view's channel and query from here.
export { view };

export type RouterContext = { bricole: BrowserBricole; queryClient: QueryClient };

const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Outlet });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: parseSearch,
  component: view.component,
});

export function makeRouter(context: RouterContext) {
  return createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    context,
    // The directory index.html was served from, so a link resolves under any prefix.
    basepath: new URL(".", location.href).pathname,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
