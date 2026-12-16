import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Keep assets relative when the host serves a pinned revision under its own path.
  base: "./",
  plugins: [react()],
});
