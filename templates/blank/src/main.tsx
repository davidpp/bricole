import { connect } from "@bricole/sdk/browser";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";

const container = document.getElementById("root");
if (!container) throw new Error("index.html lacks #root");
createRoot(container).render(<App />);

// Vite serves the view locally. Only the published app has a Bricole host.
if (import.meta.env.PROD) {
  const bricole = await connect();
  document.title = bricole.artifact.title;
  bricole.comments.annotate();
}
