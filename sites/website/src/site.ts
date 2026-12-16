import reviewHandoff from "../review/public/setup.md?raw";

export const repo = "https://github.com/davidpp/bricole";

export const links = {
  docs: "https://docs.bricole.app/docs/",
  templates: "#templates",
  catalog: `${repo}/tree/main/templates`,
  changelog: `${repo}#changelog`,
  github: repo,
  license: `${repo}/blob/main/LICENSE`,
  contact: `${repo}/issues`,
};

// The review artifact hands its readers the private checkout prompt; every other build ships the public one.
export const setupPrompt =
  import.meta.env.MODE === "review"
    ? reviewHandoff.trim()
    : "Set up Bricole with me using https://bricole.app/setup.md. Ask before deploying, then send me the private quickstart link.";
