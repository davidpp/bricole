// The page's entry: follow the system's light or dark, connect to the host, then render the router
// with the connection and the query cache in its context.
import { connect } from "@bricole/sdk/browser";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { makeRouter, view } from "./router.tsx";
import { parseSearch } from "./search";

// shadcn's dark tokens apply under .dark; follow the system setting, live.
const dark = matchMedia("(prefers-color-scheme: dark)");
const followTheme = () => document.documentElement.classList.toggle("dark", dark.matches);
followTheme();
dark.addEventListener("change", followTheme);

const container = document.getElementById("root");
if (container === null) throw new Error("index.html lacks #root");
const root = createRoot(container);

connect().then(
  (bricole) => {
    document.title = bricole.artifact.title;
    // Selection-to-comment on any text of the page, once for the page's life.
    bricole.comments.annotate();
    const queryClient = new QueryClient();
    // Live notices are wake-ups, not data: refetch through the app's own route. Subscribed before
    // the first render, so the stream starts opening before the view's first read.
    const refetch = () => void queryClient.invalidateQueries({ queryKey: view.query.queryKey });
    bricole.live?.subscribe(view.channel, refetch);
    // After a dropped stream comes back, notices may have been missed.
    bricole.live?.onReconnect(refetch);
    const router = makeRouter({ bricole, queryClient });
    // Before the shell reveals a comment, open the view it was made on and wait for its rows, so
    // the shell finds the row its data-bricole-entity names.
    bricole.comments.onReveal(async (target) => {
      const asked = new URL(target.path ?? "/", location.origin).searchParams;
      const search = parseSearch(Object.fromEntries(asked));
      await router.navigate({ to: "/", search });
      await queryClient.ensureQueryData(view.query);
      await new Promise(requestAnimationFrame);
    });
    root.render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </StrictMode>,
    );
  },
  (error: unknown) => {
    root.render(
      <p className="p-6 text-sm text-destructive" role="alert">
        This app could not reach its host
        {error instanceof Error ? `: ${error.message}` : "."}
      </p>,
    );
  },
);
