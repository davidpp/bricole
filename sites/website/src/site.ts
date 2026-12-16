import reviewHandoff from "../review/public/setup.md?raw";

export const repo = "https://github.com/davidpp/bricole";

export const links = {
  docs: "https://docs.bricole.app/docs/",
  templates: "#templates",
  changelog: `${repo}#changelog`,
  github: repo,
  license: `${repo}/blob/main/LICENSE`,
  contact: `${repo}/issues`,
};

// The review artifact hands its readers the private checkout prompt; every other build ships the public one.
export const setupPrompt =
  import.meta.env.MODE === "review"
    ? reviewHandoff.trim()
    : "Follow https://bricole.app/setup.md. Use my Bricole host if I have one. Otherwise, show me the proposed Cloudflare changes before deploying. Publish my first artifact and send me its link.";
