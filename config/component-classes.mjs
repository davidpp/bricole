// bricole/component-classes: only apps/host/src/edge/shell/ui/*.ts writes a component's class name.
// A host page calls ui/'s functions (button(), panel(), listRow() …) instead of spelling
// `class="secondary is-small"` itself, so a component's markup has one owner.
//
// The component classes are read from ui/*.css: every class a component sheet styles, less the
// ones base.css styles (.icon, .visually-hidden, .mono). The rule looks where a page names a class:
// the text of a class attribute (double-, single- or unquoted) in a string or template, any string inside a `${…}` that sits
// within that attribute, and the strings of a `class:` or `hook:` property. It cannot see a class name built from pieces
// elsewhere and passed in; review catches that.
import { readdirSync, readFileSync } from "node:fs";

const ui = new URL("../apps/host/src/edge/shell/ui/", import.meta.url);
const classesOf = (file) =>
  new Set(
    [...readFileSync(new URL(file, ui), "utf8").matchAll(/\.([a-z][a-z0-9-]*)/g)].map((m) => m[1]),
  );
const base = classesOf("base.css");
const components = new Set(
  readdirSync(ui)
    .filter((file) => file.endsWith(".css") && file !== "tokens.css" && file !== "base.css")
    .flatMap((file) => [...classesOf(file)])
    .filter((name) => !base.has(name)),
);

const message = (name) =>
  `"${name}" is a component class from apps/host/src/edge/shell/ui/. Call the component's function from ui/ instead of writing the class.`;

function create(context) {
  const file = context.filename ?? context.getFilename();
  if (
    !/apps\/host\/src\/edge\/shell\//.test(file) ||
    /\/ui\//.test(file) ||
    file.endsWith(".test.ts")
  )
    return {};

  function checkTokens(node, text) {
    for (const token of text.split(/\s+/))
      if (components.has(token)) context.report({ node, message: message(token) });
  }
  /**
   * The class values a run of literal text opens: class="…", class='…' or an unquoted class=….
   * Answers the closing delimiter still awaited when the text ends inside one, or false.
   */
  function scan(node, text, inside) {
    let rest = text;
    let awaiting = inside;
    for (;;) {
      if (awaiting) {
        const end = awaiting === " " ? rest.search(/[\s>]/) : rest.indexOf(awaiting);
        checkTokens(node, end === -1 ? rest : rest.slice(0, end));
        if (end === -1) return awaiting;
        rest = rest.slice(end + 1);
        awaiting = false;
      }
      const at = rest.search(/\bclass=/);
      if (at === -1) return false;
      rest = rest.slice(at + "class=".length);
      if (rest.startsWith('"') || rest.startsWith("'")) {
        awaiting = rest[0];
        rest = rest.slice(1);
      } else awaiting = " ";
    }
  }
  /** Every string in an expression that sits inside a class attribute. */
  function strings(node) {
    if (node === null || typeof node !== "object") return;
    if (node.type === "Literal" && typeof node.value === "string") checkTokens(node, node.value);
    else if (node.type === "TemplateLiteral")
      for (const quasi of node.quasis) checkTokens(quasi, quasi.value.cooked ?? "");
    else
      for (const [key, value] of Object.entries(node)) {
        if (key === "parent") continue;
        if (Array.isArray(value)) value.forEach(strings);
        else if (value && typeof value.type === "string") strings(value);
      }
  }

  return {
    Literal(node) {
      if (typeof node.value === "string") scan(node, node.value, false);
    },
    TemplateLiteral(node) {
      let inside = false;
      node.quasis.forEach((quasi, index) => {
        inside = scan(quasi, quasi.value.cooked ?? "", inside);
        const expression = node.expressions[index];
        if (inside && expression) strings(expression);
      });
    },
    Property(node) {
      const key = node.key?.name ?? node.key?.value;
      // `hook` is a ui/ function's slot for the page's own class, so it may not name a component's.
      if (key === "class" || key === "hook") strings(node.value);
    },
  };
}

export default {
  meta: { name: "bricole-ui" },
  rules: { "component-classes": { create } },
};
