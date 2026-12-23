import { expect, test } from "bun:test";
import { renderWorkspacePicker } from "./workspaces";
import { renderSettingsPage } from "./settings";

test("workspace choices are ordinary links rendered with the account but without credentials", () => {
  const account = { subject: "user<&42", email: "alex&team@example.org", domain: "hosts.example" };
  const none = renderWorkspacePicker({ ...account, workspaces: [] });
  expect(none).toContain("No workspaces yet");
  expect(none).toContain("user&lt;&amp;42");
  expect(none).not.toContain("/auth/oidc");
  const html = renderWorkspacePicker({
    ...account,
    workspaces: ["brook", "birch"].map((slug) => ({
      slug,
      id: "internal-id",
      owner: false,
      creator: false,
    })),
  });
  expect(html).toContain("alex&amp;team@example.org");
  expect(html).toContain('href="https://brook.hosts.example/auth/oidc"');
  expect(html).toContain('href="https://birch.hosts.example/auth/oidc"');
  expect(html).toContain('action="/forget" method="post"');
  expect(html).not.toContain("internal-id");
  expect(html).not.toContain("<script");
});

test("only managed settings offer the explicit chooser", () => {
  const settings = {
    actor: { label: "Alex", hostRole: "member" },
    view: "cards" as const,
    csrf: "",
    saved: false,
    grants: [],
  };
  expect(renderSettingsPage(settings)).not.toContain("Switch workspace");
  expect(renderSettingsPage({ ...settings, switchHost: "auth.hosts.example" })).toContain(
    'href="https://auth.hosts.example/workspaces"',
  );
});
