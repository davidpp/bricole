// Skeletons create_doc starts from when the agent sends no Markdown of its own: a title, a lead
// line, and a pending block per section with what will stand there. The agent then fills each.

export type Skeleton = {
  markdown: string;
  blocks: Record<string, { type: "pending"; intent: string }>;
};

const pending = (intent: string) => ({ type: "pending" as const, intent });

function skeleton(title: string, lead: string, sections: readonly string[]): Skeleton {
  const keys = sections.map((_, i) => `s${i + 1}`);
  return {
    markdown: [`# ${title}`, lead, ...keys.map((key) => `<?block ${key}?>`)].join("\n\n") + "\n",
    blocks: Object.fromEntries(keys.map((key, i) => [key, pending(sections[i] ?? "")])),
  };
}

export const templates = {
  blank: (title: string) => ({ markdown: `# ${title}\n`, blocks: {} }),
  plan: (title: string) =>
    skeleton(title, "What this plan commits to, and by when.", [
      "Goals: the outcomes this plan commits to, each with how we will know",
      "Scope: what is in, and what is left out on purpose",
      "Milestones: dated steps and who owns each",
      "Risks: what could slip, and the fallback",
      "Open questions: what is still to decide, and who decides",
    ]),
  "meeting-notes": (title: string) =>
    skeleton(title, "Who met, when, and why.", [
      "Agenda: the topics, in order",
      "Decisions: what was decided, and by whom",
      "Action items: a check list with an owner and a date each",
      "Notes: what was said that the decisions do not carry",
    ]),
  brief: (title: string) =>
    skeleton(title, "The answer in one sentence.", [
      "Context: what led here, in a few lines",
      "Findings: what we know, with sources",
      "Recommendation: what to do next, and why",
    ]),
  handbook: (title: string) =>
    skeleton(title, "Who this handbook is for, and how to use it.", [
      "Getting started: the first things a newcomer does",
      "How we work: the routines and where they happen",
      "Who to ask: people and what each knows",
      "Reference: links, tools and accounts",
    ]),
} as const;

export type TemplateName = keyof typeof templates;
export const templateNames = Object.keys(templates) as TemplateName[];
export const isTemplate = (value: unknown): value is TemplateName =>
  typeof value === "string" && Object.hasOwn(templates, value);
