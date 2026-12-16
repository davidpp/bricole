import { expect, test } from "bun:test";
import type { Element, Nodes } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toString } from "hast-util-to-string";
import { label, render } from "./render";

// Parses the output as a browser would, so the checks see what a reader's DOM would hold.
function elements(html: string): Element[] {
  const found: Element[] = [];
  const walk = (node: Nodes) => {
    if (node.type === "element") found.push(node);
    if ("children" in node) node.children.forEach(walk);
  };
  walk(fromHtml(html, { fragment: true }));
  return found;
}

/** Each anchored element as the annotator sees it: its key, its label and its text. */
function anchors(html: string): { key: string; label: string; text: string }[] {
  return elements(html)
    .filter((el) => el.properties["dataBricoleAnchor"] !== undefined)
    .map((el) => ({
      key: String(el.properties["dataBricoleAnchor"]),
      label: String(el.properties["dataBricoleLabel"]),
      text: toString(el),
    }));
}

const schoolWeek = `# Week of November 23

Kept current by the family's agent.

## Tuesday

- Lunch ordered for Léa
- Gym clothes, **labelled**

## Friday

Lunch ordered: pizza day 🍕 at Mme Côté's class.

> Lunch ordered twice last time.
> Check with the office.
`;

test("a school week anchors each leaf block in document order, labelled by its heading", () => {
  const { html, title } = render(schoolWeek, "Brief");
  expect(title).toBe("Week of November 23");
  expect(anchors(html)).toEqual([
    { key: "b1", label: "Week of November 23", text: "Week of November 23" },
    { key: "b2", label: "Week of November 23", text: "Kept current by the family's agent." },
    { key: "b3", label: "Tuesday", text: "Tuesday" },
    { key: "b4", label: "Tuesday", text: "Lunch ordered for Léa" },
    { key: "b5", label: "Tuesday", text: "Gym clothes, labelled" },
    { key: "b6", label: "Friday", text: "Friday" },
    { key: "b7", label: "Friday", text: "Lunch ordered: pizza day 🍕 at Mme Côté's class." },
    { key: "b8", label: "Friday", text: "Lunch ordered twice last time.\nCheck with the office." },
  ]);
  expect(html).toContain(
    '<li><p data-bricole-anchor="b4" data-bricole-label="Tuesday">Lunch ordered for Léa</p></li>',
  );
});

test("blocks before any heading take the fallback label, and there is no title", () => {
  const { html, title } = render("Pickup at 3:15.\n\n## Friday\n\nField trip.", "Brief");
  expect(title).toBeUndefined();
  expect(anchors(html).map((a) => a.label)).toEqual(["Brief", "Friday", "Friday"]);
});

test("a title comes from the first top-level h1, not one inside a quote", () => {
  expect(render("> # Quoted\n\n## Two\n\n# Real title", "Brief").title).toBe("Real title");
});

test("labels are plain text: formatting dropped, whitespace collapsed", () => {
  const { html } = render("## Friday: *field* `trip`\n\nBus at 8:15.", "Brief");
  expect(anchors(html).map((a) => a.label)).toEqual(["Friday: field trip", "Friday: field trip"]);
});

test("a label stays within 200 UTF-16 units and never cuts a surrogate pair", () => {
  expect(label("a".repeat(200))).toBe("a".repeat(200));
  const long = label("a".repeat(198) + "🍕🍕");
  expect(long.length).toBeLessThanOrEqual(200);
  expect(long.isWellFormed()).toBe(true);
  expect(long.endsWith("…")).toBe(true);
  expect(label("  Field \n trip  ")).toBe("Field trip");
});

test("an empty heading keeps the label of the section before it", () => {
  const { html } = render("## Friday\n\n##\n\nBus at 8:15.", "Brief");
  expect(anchors(html).map((a) => a.label)).toEqual(["Friday", "Friday", "Friday"]);
});

test.each([
  ["a script block", "<script>alert('x')</script>\n\nLunch ordered"],
  ["an inline script", "Lunch <script>alert('x')</script> ordered"],
  ["an img with onerror", '<img src="x" onerror="alert(1)">\n\nLunch ordered'],
  ["an inline img with onerror", 'Lunch <img src=x onerror="alert(1)"> ordered'],
  ["a javascript: link", "[Lunch ordered](javascript:alert(1))"],
  ["a reference javascript: link", "[Lunch ordered][x]\n\n[x]: javascript:alert(1)"],
  ["a data: image", "![lunch](data:text/html;base64,PHNjcmlwdD4=) Lunch ordered"],
  ["an iframe", '<iframe src="https://example.com"></iframe>\n\nLunch ordered'],
  ["an encoded tag", "&lt;script&gt;alert(1)&lt;/script&gt; Lunch ordered"],
  ["a heading with an inline script", "# Lunch <script>x</script> ordered"],
])("raw HTML never renders: %s", (_, markdown) => {
  const { html } = render(markdown, "Brief");
  const tags = new Set(elements(html).map((el) => el.tagName));
  for (const tag of ["script", "iframe", "style"]) expect(tags.has(tag)).toBe(false);
  for (const el of elements(html)) {
    for (const [name, value] of Object.entries(el.properties)) {
      expect(name.startsWith("on")).toBe(false);
      expect(String(value)).not.toMatch(/^\s*(javascript|data):/i);
    }
  }
  expect(
    anchors(html)
      .map((a) => a.text)
      .join("\n"),
  ).toMatch(/Lunch.*ordered/);
});

test("escaped HTML in the source is shown as text, never parsed", () => {
  const { html } = render("Bring &lt;b&gt;boots&lt;/b&gt;", "Brief");
  expect(anchors(html)[0]?.text).toBe("Bring <b>boots</b>");
  expect(html).toBe(
    '<p data-bricole-anchor="b1" data-bricole-label="Brief">Bring &#x3C;b>boots&#x3C;/b></p>',
  );
});

test("a label is escaped as an attribute value", () => {
  const { html } = render('## Say "hi" & <wave>\n', "Brief");
  expect(anchors(html)[0]?.label).toBe('Say "hi" &');
  expect(html).toContain('data-bricole-label="Say &#x22;hi&#x22; &#x26;"');
});

test("inline formatting, links and code stay inside one block's text", () => {
  const { html } = render(
    'Pack *rain boots* and `snack-box` — see [the menu](https://school.example/menu "Menu").',
    "Brief",
  );
  expect(anchors(html).map((a) => a.text)).toEqual([
    "Pack rain boots and snack-box — see the menu.",
  ]);
  expect(html).toContain(
    "Pack <em>rain boots</em> and <code>snack-box</code> — see " +
      '<a href="https://school.example/menu" title="Menu">the menu</a>.</p>',
  );
});

test("relative links and fragment links are kept", () => {
  const { html } = render("[Friday](#friday) and [menu](menu.html)", "Brief");
  expect(html).toContain('<a href="#friday">Friday</a>');
  expect(html).toContain('<a href="menu.html">menu</a>');
});

test("hard breaks keep a newline in the text; images contribute no text", () => {
  const { html } = render(
    "Pickup at 3:15  \nBus 12 ![map](https://school.example/map.png) runs late",
    "Brief",
  );
  expect(anchors(html)[0]?.text).toBe("Pickup at 3:15\nBus 12  runs late");
  expect(html).toContain('<img src="https://school.example/map.png" alt="map">');
});

test("a code block is one anchored block whose text is its content", () => {
  const { html } = render("```sh\nbring --boots\n<script>x</script>\n```\n\n    indented", "Brief");
  expect(anchors(html).map((a) => a.text)).toEqual([
    "bring --boots\n<script>x</script>",
    "indented",
  ]);
  expect(html).toContain(
    '<pre data-bricole-anchor="b1" data-bricole-label="Brief"><code class="language-sh">',
  );
});

test("nested containers: only leaves are anchored, so no anchor holds another's text", () => {
  const { html } = render(
    [
      "> Monday",
      ">",
      "> - Library books due",
      ">   > Quoted in a list in a quote",
      "",
      "1. Permission slip",
      "",
      "   Second paragraph of item one",
      "   - Nested item",
      "",
      "   ```",
      "   code in a list",
      "   ```",
      "2. Field trip",
    ].join("\n"),
    "Brief",
  );
  expect(anchors(html).map((a) => a.text)).toEqual([
    "Monday",
    "Library books due",
    "Quoted in a list in a quote",
    "Permission slip",
    "Second paragraph of item one",
    "Nested item",
    "code in a list",
    "Field trip",
  ]);
  for (const el of elements(html).filter((e) => e.properties["dataBricoleAnchor"] !== undefined))
    expect(elements(toString(el)).length).toBe(0);
  expect(html).not.toMatch(/<(li|ul|ol|blockquote) data-bricole/);
});

test("ordered lists keep their start number; breaks and empty input anchor nothing", () => {
  expect(render("3. Third\n4. Fourth", "Brief").html).toStartWith('<ol start="3">');
  expect(anchors(render("Before\n\n---\n\nAfter", "Brief").html).map((a) => a.text)).toEqual([
    "Before",
    "After",
  ]);
  expect(render("", "Brief")).toEqual({ html: "", title: undefined });
});

test("CRLF line endings give the same text a browser's DOM holds", () => {
  const { html } = render("Lunch\r\nordered\r\n\r\n```\r\nmenu\r\nsnack\r\n```", "Brief");
  expect(anchors(html).map((a) => a.text)).toEqual(["Lunch\nordered", "menu\nsnack"]);
});

test("link definitions resolve from inside containers, first definition winning", () => {
  const { html } = render(
    "> [menu]: https://school.example/menu\n\n[Lunch menu][menu]\n\n[menu]: https://other.example",
    "Brief",
  );
  expect(html).toContain('<a href="https://school.example/menu">Lunch menu</a>');
});
