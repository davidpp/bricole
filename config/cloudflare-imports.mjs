const message =
  "Cloudflare runtime imports belong in the host adapters that .oxlintrc.json lists, so the rest of the code can run on another runtime.";

function create(context) {
  function check(source) {
    const name =
      source?.type === "TemplateLiteral" && source.expressions.length === 0
        ? source.quasis[0].value.cooked
        : source?.value;
    if (typeof name === "string" && /^(cloudflare:|@cloudflare\/)/.test(name))
      context.report({ node: source, message });
  }

  function declaration(node) {
    if (node.importKind === "type" || node.exportKind === "type") return;
    const parts = node.specifiers;
    if (
      parts?.length &&
      parts.every((part) => part.importKind === "type" || part.exportKind === "type")
    )
      return;
    check(node.source);
  }

  return {
    ImportDeclaration: declaration,
    ExportNamedDeclaration: declaration,
    ExportAllDeclaration: declaration,
    ImportExpression(node) {
      check(node.source);
    },
    TSExternalModuleReference(node) {
      if (node.parent.importKind !== "type") check(node.expression);
    },
    CallExpression(node) {
      if (node.callee.type === "Identifier" && node.callee.name === "require")
        check(node.arguments[0]);
    },
  };
}

export default {
  meta: { name: "portability" },
  rules: { "cloudflare-imports": { create } },
};
