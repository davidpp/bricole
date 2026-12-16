// Fallow owns zone-to-zone edges. These rules also need the package manifest,
// the precise target file within a zone, or imports that resolve to no local file.
import { existsSync, readFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import ts from "typescript";
import { renderer } from "../tools/principle.ts";

const manifests = new Map();
function manifest(directory) {
  if (directory === dirname(directory)) throw new Error("Missing package.json for import policy.");
  if (manifests.has(directory)) return manifests.get(directory);
  const file = join(directory, "package.json");
  const value = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : manifest(dirname(directory));
  manifests.set(directory, value);
  return value;
}

const operations = "apps/host/src/object/operations/";
const testFile = /\.(?:spec|test)\.[cm]?[jt]sx?$/;
const options = { moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true };
const runtimeModules = new Set([
  "bun",
  "bun:ffi",
  "bun:jsc",
  "bun:sqlite",
  "bun:test",
  "bun:wrap",
  "cloudflare:workers",
  "detect-libc",
  "undici",
  "ws",
]);

function create(context) {
  const source = relative(context.cwd, context.filename).split(sep).join("/");
  if (!/^(apps|packages|templates|tools)\//.test(source)) return {};
  function check(node, typeOnly = false) {
    const report = (message) => context.report({ node, message });
    // Any import at all, a computed one included, before the specifier is read.
    if (
      node &&
      (source === "packages/protocol/src/constants.ts" ||
        source === "packages/protocol/src/limits.ts")
    )
      return report("Protocol constants and limits must not import any module.");
    const specifier = node?.value;
    if (typeof specifier !== "string") return;
    if (source.startsWith("apps/host/src/domain/") && specifier.startsWith("cloudflare:"))
      return report("Domain code must not import the Workers runtime.");
    if (isBuiltin(specifier) || runtimeModules.has(specifier)) return;

    const result = ts.resolveModuleName(
      specifier,
      context.filename,
      options,
      ts.sys,
    ).resolvedModule;
    const target = result && relative(context.cwd, result.resolvedFileName).split(sep).join("/");
    if (target && testFile.test(target))
      return report("Import the implementation, not a test module.");
    if (
      dirname(source) + "/" === operations &&
      target?.startsWith(operations) &&
      target !== source &&
      !/^stored(?:-[a-z]+)?\.ts$/.test(target.slice(operations.length))
    )
      return report(
        "An object operation may import only the shared stored readers from another operation file.",
      );
    if (target && !target.split("/").includes("node_modules")) return;
    if (!result && /^(\.|\/|#|@\/)/.test(specifier)) return;
    const declared = specifier
      .split("/")
      .slice(0, specifier.startsWith("@") ? 2 : 1)
      .join("/");
    const name = result?.packageId?.name ?? declared;
    if (!source.startsWith("templates/") && renderer.test(name))
      return report("Document renderers belong in templates.");
    if (source.startsWith("packages/protocol/") && name !== "zod")
      return report("Zod is the only external package allowed in protocol.");
    if (source.startsWith("apps/host/src/runtime/wrapper/"))
      return report("The isolated facet wrapper must not import npm packages.");
    if (!typeOnly && source.startsWith("packages/sdk/"))
      return report("The SDK must not load npm packages at runtime.");
    // Fallow checks package declarations. Also resolve the exact subpath: a
    // declared package can still point at a missing file or an unexported entry.
    if (!result) {
      try {
        createRequire(context.filename).resolve(specifier);
      } catch {
        return report("This package import cannot be resolved.");
      }
    }
    const owner = manifest(dirname(context.filename));
    if (
      !typeOnly &&
      owner.devDependencies?.[declared] &&
      !owner.dependencies?.[declared] &&
      !testFile.test(source) &&
      !source.endsWith("/vite.config.ts") &&
      !declared.startsWith("@types/")
    )
      report("Declare runtime imports in dependencies.");
  }
  function declaration(node) {
    const typeOnly =
      node.importKind === "type" ||
      node.exportKind === "type" ||
      (node.specifiers?.length > 0 &&
        node.specifiers.every((part) => part.importKind === "type" || part.exportKind === "type"));
    check(node.source, typeOnly);
  }
  return {
    ImportDeclaration: declaration,
    ExportNamedDeclaration: declaration,
    ExportAllDeclaration: declaration,
    ImportExpression(node) {
      check(node.source);
    },
    TSExternalModuleReference(node) {
      check(node.expression, node.parent?.importKind === "type");
    },
    TSImportType(node) {
      check(node.source, true);
    },
    CallExpression(node) {
      const callee = node.callee;
      if (callee.type === "Identifier" && callee.name === "require") check(node.arguments[0]);
      if (callee.type !== "MemberExpression" || callee.property.name !== "getBuiltinModule") return;
      const receiver = callee.object;
      if (
        (receiver.type === "Identifier" && receiver.name === "process") ||
        (receiver.type === "MemberExpression" &&
          receiver.object.name === "globalThis" &&
          receiver.property.name === "process")
      )
        check(node.arguments[0]);
    },
  };
}

export default { meta: { name: "bricole" }, rules: { "import-policy": { create } } };
