import { defineConfig } from "astro/config";
import base from "../astro.config.mjs";

export default defineConfig({
  ...base,
  outDir: "./release/dist",
});
