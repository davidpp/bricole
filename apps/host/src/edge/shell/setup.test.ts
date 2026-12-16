import { expect, test } from "bun:test";
import { renderSetupPage } from "./setup";

// The first-admin form, rendered with fictional data in both its states.

const form = renderSetupPage({ actorLabel: "Avery <Fictional>", csrf: "token" });
const retry = renderSetupPage({ actorLabel: "Avery Fictional", csrf: "token", wrongCode: true });

test("the form posts the code and the session's csrf field to /setup, and names who claims", () => {
  expect(form).toContain('<form class="panel" method="post" action="/setup">');
  expect(form).toContain('<input type="hidden" name="csrf" value="token">');
  expect(form).toContain('<label for="setup-code">Setup code</label>');
  expect(form).toContain('id="setup-code" name="code" type="text" autocomplete="one-time-code"');
  expect(form).toContain("You’ll be admin as Avery &lt;Fictional&gt;.");
  expect(form).not.toContain('role="alert"');
  expect(form).toMatch(/id="setup-code"[^>]* required>/);
});

test("a wrong code is announced, tied to the field and led by the title", () => {
  expect(retry).toContain('id="setup-error" role="alert"');
  expect(retry).toContain('aria-invalid="true" aria-describedby="setup-error"');
  expect(retry).toMatch(/<title>That code doesn’t match\./);
});

// unstyled.test.ts keeps its own list of pages; until it lists this one, the same check runs here:
// every class the page writes has a rule in the CSS it carries.
test("every class the page writes is styled", () => {
  for (const html of [form, retry]) {
    const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join("\n");
    const styled = new Set(
      [...css.replace(/url\([^)]*\)|"[^"]*"/g, "").matchAll(/\.([a-zA-Z][\w-]*)/g)].map(
        (m) => m[1],
      ),
    );
    const markup = html.replace(/<(style|script)[\s\S]*?<\/\1>/g, "");
    const used = [...markup.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) =>
      (m[1] ?? "").split(/\s+/).filter(Boolean),
    );
    expect(used.filter((name) => !styled.has(name))).toEqual([]);
  }
});
