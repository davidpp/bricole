// The page's entry: connect to the host, read the document, and draw it. Uncaught errors, React's
// included, reach the artifact's log through the SDK, where read_logs shows them.
import { connect } from "@bricole/sdk/browser";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./ui/api";
import { App } from "./ui/App.tsx";
import { setArtifactLinks } from "./ui/blocks";

const container = document.getElementById("root");
if (container === null) throw new Error("index.html lacks #root");
const root = createRoot(container, {
  // React catches render errors itself; hand them to the window, where the SDK reports them.
  onUncaughtError: (error) => reportError(error),
});

function fail(text: string) {
  root.render(
    <p className="load-failed" role="alert">
      {text}
    </p>,
  );
}

connect().then(
  async (bricole) => {
    document.title = bricole.artifact.title;
    setArtifactLinks(bricole.linkTo);
    try {
      const initial = await api().transport.read();
      root.render(
        <StrictMode>
          <App bricole={bricole} initial={initial} />
        </StrictMode>,
      );
    } catch (error) {
      reportError(error);
      fail(
        `This document could not be read${error instanceof Error ? `: ${error.message}` : "."} Reload to try again.`,
      );
    }
  },
  (error: unknown) => {
    reportError(error);
    fail(
      `This document could not reach its host${error instanceof Error ? `: ${error.message}` : "."}`,
    );
  },
);
