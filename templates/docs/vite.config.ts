import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Relative asset URLs: the page is served at the app's root and under a pinned revision's path.
  base: "./",
  plugins: [react()],
});
