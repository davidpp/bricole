import { describe, expect, test } from "bun:test";
import type { Member, MemberViewer } from "@bricole/sdk/browser";
import { accessRows, signedInAs } from "./access";

// Fictional people only.
const member = (id: string, label: string, role: Member["role"], kind: Member["kind"] = "person") =>
  ({ id, label, role, kind }) as Member;

describe("accessRows", () => {
  test("owners first, then by role, then by name; the viewer is marked as you", () => {
    const rows = accessRows(
      [
        member("act_c", "Sam Rivera", "viewer"),
        member("act_b", "Léa Côté", "contributor"),
        member("act_a", "Robin Okafor", "owner"),
        member("act_e", "Family agent", "editor", "agent"),
        member("act_d", "Alex Martin", "owner"),
      ],
      "act_b",
    );
    expect(rows).toEqual([
      { id: "act_d", label: "Alex Martin", role: "Owner", agent: false, you: false },
      { id: "act_a", label: "Robin Okafor", role: "Owner", agent: false, you: false },
      { id: "act_e", label: "Family agent", role: "Editor", agent: true, you: false },
      { id: "act_b", label: "Léa Côté", role: "Contributor", agent: false, you: true },
      { id: "act_c", label: "Sam Rivera", role: "Viewer", agent: false, you: false },
    ]);
  });

  test("an empty list stays empty", () => {
    expect(accessRows([], "act_a")).toEqual([]);
  });
});

function viewer(fields: Partial<MemberViewer>): MemberViewer {
  return {
    id: "act_a",
    label: "Robin Okafor",
    kind: "person",
    role: "owner",
    ...fields,
  } as MemberViewer;
}

describe("signedInAs", () => {
  test("names the viewer, and the connected agent acting for them", () => {
    expect(signedInAs(viewer({}))).toBe("Robin Okafor");
    expect(
      signedInAs(
        viewer({ via: { id: "con_x", label: "Claude Code" } as NonNullable<MemberViewer["via"]> }),
      ),
    ).toBe("Robin Okafor via Claude Code");
  });
});
