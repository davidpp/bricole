// Stylelint rules for the host's design system (apps/host/src/edge/shell/ui/).
//
// bricole/known-token: every --bricole-* a sheet reads or sets is one ui/tokens.css declares, so a
// typo or a retired name fails instead of falling back silently.
// bricole/raw-length: spacing, radius and font-size take tokens, not lengths or percentages in any
// unit (zero aside). Two exceptions are part of the system: a 50% radius draws a circle, and an em font size
// scales inline code or an icon with the text around it.
// bricole/no-component-selector: a page's sheet does not select a component's classes; a variant the
// page needs belongs to the component in ui/, so the component keeps one owner.
import { readdirSync, readFileSync } from "node:fs";
import stylelint from "stylelint";

const ui = new URL("../apps/host/src/edge/shell/ui/", import.meta.url);
const read = (file) => readFileSync(new URL(file, ui), "utf8");
// A custom property name runs to the first character that cannot be in an identifier, so
// --bricole-space-2x is its own (unknown) name, not --bricole-space-2 followed by text.
const tokenName = /--bricole-[\w\u0080-\uffff\\-]*/g;
const tokens = new Set(
  [...read("tokens.css").matchAll(/(--bricole-[\w\u0080-\uffff\\-]*)\s*:/g)].map((m) => m[1]),
);
const classesOf = (css) => new Set([...css.matchAll(/\.([a-z][a-z0-9-]*)/g)].map((m) => m[1]));
const base = classesOf(read("base.css"));
const components = new Set(
  readdirSync(ui)
    .filter((file) => file.endsWith(".css") && file !== "tokens.css" && file !== "base.css")
    .flatMap((file) => [...classesOf(read(file))])
    .filter((name) => !base.has(name)),
);
const inUi = (file) => /apps\/host\/src\/edge\/shell\/ui\//.test(file ?? "");

const knownToken = stylelint.createPlugin("bricole/known-token", () => (root, result) => {
  root.walkDecls((decl) => {
    const names = [...decl.value.matchAll(tokenName)].map((m) => m[0]);
    if (decl.prop.startsWith("--bricole-")) names.push(decl.prop);
    for (const name of names)
      if (!tokens.has(name))
        stylelint.utils.report({
          ruleName: "bricole/known-token",
          result,
          node: decl,
          message: `${name} is not a token in apps/host/src/edge/shell/ui/tokens.css (bricole/known-token)`,
        });
  });
});

const noComponentSelector = stylelint.createPlugin(
  "bricole/no-component-selector",
  () => (root, result) => {
    if (inUi(root.source?.input.file)) return;
    root.walkRules((rule) => {
      if (rule.parent?.type === "atrule" && rule.parent.name === "keyframes") return;
      for (const name of classesOf(rule.selector))
        if (components.has(name))
          stylelint.utils.report({
            ruleName: "bricole/no-component-selector",
            result,
            node: rule,
            message: `.${name} belongs to a component in apps/host/src/edge/shell/ui/; give the component the variant instead (bricole/no-component-selector)`,
          });
    });
  },
);

const lengthProperty = /^(margin|padding|gap|row-gap|column-gap|inset)(-|$)|radius$|^font-size$/;
const dimension = /(?<![\w-])-?(?:\d+\.?\d*|\.\d+)(%|[a-z]+)\b/gi;
const allowed = (prop, number, unit) =>
  Number.parseFloat(number) === 0 ||
  (prop.endsWith("radius") && unit === "%" && number === "50%") ||
  (prop === "font-size" && unit === "em");

const rawLength = stylelint.createPlugin("bricole/raw-length", () => (root, result) => {
  root.walkDecls((decl) => {
    const prop = decl.prop.toLowerCase();
    if (!lengthProperty.test(prop)) return;
    // A token's own fallback, var(--bricole-x, 1rem), is part of the token's use.
    const value = decl.value.replace(/var\([^()]*(?:\([^()]*\))*[^()]*\)/g, "");
    for (const [number, unit] of value.matchAll(dimension))
      if (!allowed(prop, number, unit.toLowerCase()))
        stylelint.utils.report({
          ruleName: "bricole/raw-length",
          result,
          node: decl,
          message: `${prop}: ${number} is a raw length; use a --bricole-* token (bricole/raw-length)`,
        });
  });
});

export default [knownToken, noComponentSelector, rawLength];
