import { getCollection } from "astro:content";
import { llms, loader } from "fumadocs-core/source";
import { toFumadocsSource } from "@fumadocs/astro/source";
import { docsRoute } from "./shared";

export const source = loader({
  source: toFumadocsSource(await getCollection("docs"), await getCollection("meta")),
  baseUrl: docsRoute,
  // The website host serves directory indexes at trailing-slash URLs. Fumadocs
  // normalizes its top-level url option before applying loader plugins.
  plugins: [
    {
      name: "directory-index-urls",
      config: (config) => ({
        ...config,
        url: (slugs, locale) => `${config.url(slugs, locale)}/`,
      }),
    },
  ],
});

export const docsLlms = llms(source, {
  renderPage: async (page) => `# ${page.data.title} (${page.url})

${await page.data.getText("processed")}`,
});
