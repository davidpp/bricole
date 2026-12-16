import { repo } from "../site";

// The prompt names the public guide; a local or review build points at its own copy.
const prompt = document.getElementById("setup-prompt");
if (prompt && location.origin !== "https://bricole.app") {
  prompt.textContent = prompt.textContent!.replace("https://bricole.app/setup.md", new URL("setup.md", document.baseURI).href);
}

// The host stamps the revision it served as a Server-Timing metric (packages/sdk/src/loaded.ts).
const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
const stamps = navigation?.serverTiming?.filter((entry) => entry.name === "bricole-revision") ?? [];
const revision = stamps.length === 1 && /^[1-9]\d*$/.test(stamps[0]!.description) ? stamps[0]!.description : undefined;
if (revision) {
  for (const value of document.querySelectorAll("[data-revision-value]")) value.textContent = revision;
  for (const clause of document.querySelectorAll<HTMLElement>("[data-revision]")) clause.hidden = false;
}

// The star count is live or absent, never a number written into the page.
const api = repo.replace("https://github.com/", "https://api.github.com/repos/");
fetch(api, { headers: { Accept: "application/vnd.github+json" } })
  .then((response) => (response.ok ? response.json() : undefined))
  .then((body: { stargazers_count?: number } | undefined) => {
    if (typeof body?.stargazers_count !== "number") return;
    const count = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })
      .format(body.stargazers_count)
      .toLowerCase();
    for (const value of document.querySelectorAll("[data-star-value]")) value.textContent = count;
    for (const badge of document.querySelectorAll("[data-star-count]")) badge.setAttribute("data-ready", "");
  })
  .catch(() => {});
