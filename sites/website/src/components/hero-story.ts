// The hero's story: Larkspur's onboarding plan in four steps. HeroStage.astro renders the
// settled frame from this, and src/scripts/hero.ts moves the same rows between groups as it plays.
export type Group = "progress" | "todo" | "done";
export type Person = "Sam" | "Jonas" | "Lena";

export interface Row {
  key: string;
  title: string;
  owner: Person;
  note?: string;
  /** Where the row sits before Jonas's agent updates the board (steps 1 and 2); absent rows don't exist yet. */
  before?: Group;
  /** Where it sits from step 3 on. */
  after: Group;
}

export const rows: Row[] = [
  { key: "sso", title: "Connect Larkspur’s Okta for single sign‑on", owner: "Jonas", note: "Tested with 20 Larkspur users.", before: "progress", after: "done" },
  { key: "import", title: "Import their 2,300 open tickets", owner: "Sam", before: "progress", after: "progress" },
  { key: "invite", title: "Invite all 400 Larkspur users on Monday", owner: "Jonas", after: "todo" },
  { key: "train", title: "Train Larkspur’s 12 admins", owner: "Sam", before: "todo", after: "todo" },
  { key: "kickoff", title: "Kickoff call with Larkspur IT", owner: "Sam", before: "done", after: "done" },
  { key: "order", title: "Sign the order form", owner: "Lena", before: "done", after: "done" },
];

/** The settled order inside each group, which the script also uses before the update. */
export const order: Record<Group, string[]> = {
  progress: ["sso", "import"],
  todo: ["invite", "train"],
  done: ["sso", "kickoff", "order"],
};

export const groups: { id: Group; label: string; status: string }[] = [
  { id: "progress", label: "In progress", status: "In progress" },
  { id: "todo", label: "To do", status: "To do" },
  { id: "done", label: "Done", status: "Done" },
];

export const steps = [
  { short: "Sam builds", label: "Sam builds it with Claude Code" },
  { short: "Lena asks", label: "Lena asks on a row" },
  { short: "Jonas’s agent updates", label: "Jonas’s Codex updates it over MCP" },
  { short: "Larkspur sees it", label: "Lena shares it with Larkspur behind a password" },
];

export const sam = {
  prompt: "Turn the Larkspur onboarding plan into a board the team can update. Share it with Jonas and Lena.",
  lines: ["Started from the board template", "Published · r1", "Shared with Jonas, Lena"],
};

export const lena = "Larkspur’s IT wants single sign-on before they invite everyone on Monday. Are we on track?";

export const jonas = {
  prompt: "Okta passed testing. Mark single sign-on done, add Monday’s invite for all 400 users, and tell Lena.",
  calls: ["larkspur-onboarding · read_items", "list_comments", "larkspur-onboarding · upsert_items · 2 items", "reply to Lena · resolve"],
  reply: "Done. Single sign-on is live, and Monday’s invite is on the board.",
};

export const summary =
  "Sam built Larkspur’s onboarding plan as a board with Claude Code and shared it with Jonas and Lena. Lena asked on the single sign-on row whether it would be ready before Monday’s invite. Jonas’s Codex marked single sign-on done, added Monday’s invite through the board’s MCP tools, and answered her. Lena then shared a password-protected, view-only copy with Larkspur’s IT team, who see the same plan, already up to date.";
