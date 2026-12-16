// The brief's footer: the revision, who is signed in and who has access, from the SDK's viewer,
// artifact and people.list(). The page is complete without it; the script draws it,
// so pinned history, where no script runs, shows the page alone.
import type { ArtifactInfo, Member, MemberViewer, Viewer } from "@bricole/sdk/browser";

const roleNames = {
  owner: "Owner",
  editor: "Editor",
  contributor: "Contributor",
  viewer: "Viewer",
};
const roleOrder = ["owner", "editor", "contributor", "viewer"];

/** One line of Who has access. */
export type AccessRow = {
  readonly id: string;
  readonly label: string;
  readonly role: string;
  readonly agent: boolean;
  readonly you: boolean;
};

/** Members as Who has access lists them: owners first, then by role, then by name. */
export function accessRows(members: readonly Member[], viewer: string): AccessRow[] {
  return members
    .toSorted(
      (a, b) =>
        roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role) || a.label.localeCompare(b.label),
    )
    .map((member) => ({
      id: member.id,
      label: member.label,
      role: roleNames[member.role],
      agent: member.kind === "agent",
      you: member.id === viewer,
    }));
}

/** Who the page is open as: "Robin Okafor", or "Robin Okafor via Claude Code" for a connection. */
export function signedInAs(viewer: MemberViewer): string {
  return viewer.via === undefined ? viewer.label : `${viewer.label} via ${viewer.via.label}`;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string | undefined,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  node.append(...children);
  return node;
}

/** The footer after the brief, empty until `connected` or `unavailable` fills it. */
export function footer(): HTMLElement {
  const node = element("footer", "brief-meta");
  node.setAttribute("aria-label", "About this page");
  document.body.append(node);
  return node;
}

/** The revision and the viewer, then Who has access once people have loaded. */
export async function connected(
  node: HTMLElement,
  viewer: Viewer,
  artifact: ArtifactInfo,
  people: () => Promise<Member[]>,
): Promise<void> {
  const status = element(
    "p",
    "brief-status",
    element("span", undefined, `Revision ${artifact.revision}`),
  );
  node.append(status);
  // Someone who opened a share link is anonymous here, and sees nobody's name.
  if (viewer.kind === "anonymous") {
    status.append(element("span", undefined, "Opened from a shared link"));
    return;
  }
  status.append(
    element("span", undefined, "Signed in as ", element("strong", undefined, signedInAs(viewer))),
  );
  const heading = element("h2", undefined, "Who has access");
  heading.id = "brief-access";
  const section = element("section", "brief-access", heading);
  section.setAttribute("aria-labelledby", heading.id);
  node.append(section);
  try {
    const list = element("ul", "brief-people");
    for (const row of accessRows(await people(), viewer.id)) {
      const who = element("span", "person", element("span", "person-name", row.label));
      if (row.you) who.append(" ", element("span", "person-you", "(you)"));
      if (row.agent) who.append(" ", element("span", "actor-kind", "agent"));
      list.append(element("li", undefined, who, element("span", "person-role", row.role)));
    }
    section.append(list);
  } catch (error) {
    section.append(notice(error));
  }
}

/** Why the page could not connect, said once below the brief, which stays readable. */
export function unavailable(node: HTMLElement, error: unknown): void {
  node.append(notice(error));
}

function notice(error: unknown): HTMLElement {
  const text =
    error instanceof Error && error.message !== "" ? error.message : "Something went wrong.";
  const paragraph = element("p", "brief-notice", text);
  paragraph.setAttribute("role", "status");
  return paragraph;
}
