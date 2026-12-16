// What a new project is told: the closing lines on stdout, and the AGENTS.md written into it.
// The next commands are the exact ones to type, never an absolute path.
import { posix } from "node:path";
import { shellQuote } from "./typed.generated";
import { firstSentence, type Entry } from "./catalog";

/** The public manual, linked from every new project. Its root opens the first page. */
export const manual = "https://docs.bricole.app/docs/";

/** A first title from the folder's name: `field-station` reads as "Field station". */
export function titleFrom(folder: string): string {
  const words = folder
    .replace(/["$`\\]/g, "")
    .split(/[-_.\s]+/)
    .filter((word) => word !== "")
    .join(" ");
  return words === "" ? "My app" : `${words[0]!.toUpperCase()}${words.slice(1)}`;
}

/**
 * The lines printed once the copy is made. `dir` is the folder as the reader typed it; `here` says
 * it is the current folder, so there is nothing to `cd` into.
 */
export function closing(
  entry: Entry,
  dir: string,
  here: boolean,
  title: string,
  skill: string,
): string {
  const shown = here ? "the current folder" : shellQuote(dir);
  return [
    `Created ${shown} from the ${entry.name} template.`,
    "",
    "Next:",
    ...(here ? [] : [`  cd ${shellQuote(dir)}`]),
    "  bun install",
    "  bun run build",
    "",
    "Set BRICOLE_URL to your host’s HTTPS address, then sign in once.",
    "Skip login if already signed in or if CI supplies an agent token through BRICOLE_TOKEN.",
    "  bunx bricole login",
    `  bunx bricole publish --title "${title}"`,
    "",
    `Agents: read ${shellQuote(here ? skill : posix.join(dir, skill))} first.`,
  ].join("\n");
}

/** A short AGENTS.md for the new project, read by agents before anything else. */
export function agentsFile(entry: Entry, name: string, title: string, skill: string): string {
  return [
    `# ${name}`,
    "",
    `A Bricole project made from the ${entry.title} template (\`${entry.name}\`). ${firstSentence(entry.description)}`,
    "",
    `- Read \`${skill}\` before changing anything: it says how this project works and what to edit.`,
    "- Build with `bun install`, then `bun run build`.",
    `- Publish with \`bunx bricole publish --title "${title}"\` the first time and \`bunx bricole publish\` after that. It reads the host's address from \`BRICOLE_URL\`. A person signs in once with \`bunx bricole login\`, which keeps running until they allow it in a browser, so start it in the background and pass its address on. A run with no person to sign in, such as CI, uses an agent token from \`BRICOLE_TOKEN\` instead; never write the token into a file, a URL or a log.`,
    "- The first publish links this folder to its artifact in `.bricole/artifact.json`. Commit that file; it holds no secret.",
    `- The manual: ${manual}`,
    "",
  ].join("\n");
}
