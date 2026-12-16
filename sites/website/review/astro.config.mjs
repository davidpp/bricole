import { defineConfig } from "astro/config";
import base from "../astro.config.mjs";

export default defineConfig({
  ...base,
  site: undefined,
  publicDir: "./review/public",
  outDir: "./review/dist",
  integrations: [
    ...base.integrations,
    {
      name: "bricole-review-comments",
      hooks: {
        "astro:config:setup": ({ injectScript }) => {
          injectScript("page", 'import { connect } from "@bricole/sdk/browser"; connect().then(({ comments }) => comments.annotate());');
        },
      },
    },
  ],
});
