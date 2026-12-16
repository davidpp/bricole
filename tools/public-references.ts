// Scan tracked working-tree text so a local edit gets the same check as a committed one.
const exclusions = [":!**/LICENSE", ":!**/node_modules/**", ":!**/dist/**"];

// Personal names are checked in source, not in credits or licenses.
const source = [
  "--",
  ".github",
  "apps",
  "packages",
  "tools",
  "templates",
  "plugins",
  ":!apps/host/.impeccable",
  ...exclusions,
];

// Every tracked file that is not documentation: code states its own reasons and never cites prose.
const code = ["--", ".", ":!*.md", ":!*.mdx", ...exclusions];

// Documentation anywhere in the tree.
const documents = ["--", "*.md", "*.mdx", ...exclusions];

// This check and its test hold the patterns they look for.
const ownFiles = new Set(["tools/public-references.ts", "tools/public-references.test.ts"]);

// Files that read or write the wiki as data, so they name its paths.
const wikiData = new Set([
  ".gitleaksignore",
  ".oxfmtrc.json",
  ".oxlintrc.json",
  "tools/reference.ts",
]);

// Files that read or write a repository document as data, or a generated project's own.
const documentData = new Set([
  ".fallowrc.json",
  "packages/create/pack.ts",
  "packages/create/src/cli.ts",
  "packages/create/src/closing.test.ts",
  "packages/create/src/closing.ts",
  "packages/operator/package.json",
  "packages/operator/src/bundle.ts",
  "packages/operator/src/deploy/rollback.test.ts",
  "packages/publish/build.ts",
  "packages/sdk/build.ts",
  "tools/design-system.ts",
  "tools/principle.ts",
  "tools/release.ts",
]);

// The manual's evidence check and its record, which map pages to the code they describe: exactly
// sites/<site>/evidence-check.ts and sites/<site>/<site>-evidence.json. A pattern, because the
// principle check refuses a template's name, which the manual's directory shares, in tools/.
const evidence = /^sites\/([a-z]+)\/(evidence-check\.ts|\1-evidence\.json)$/;

// With -z each match is path NUL line NUL text LF.
function grep(pattern: string, scope: string[]): { file: string; line: string; text: string }[] {
  const result = Bun.spawnSync([
    "git",
    "grep",
    "--no-color",
    "-I",
    "-n",
    "-z",
    "-E",
    pattern,
    ...scope,
  ]);
  if (result.exitCode === 1) return [];
  if (result.exitCode !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.exitCode || 2);
  }
  return [...result.stdout.toString().matchAll(/([^\0]+)\0(\d+)\0([^\n]*)\n/g)].map(
    ([, file, line, text]) => ({ file: file!, line: line!, text: text! }),
  );
}

const errors = new Set<string>();

for (const { file, line } of grep("(^|[^[:alnum:]_])JPAT-[0-9]+", ["--", "."])) {
  errors.add(`${file}:${line} names a private tracker issue. Describe the behavior instead.`);
}

for (const { file, line } of grep("(^|[^[:alnum:]_])[D]avid($|[^[:alnum:]_])", source)) {
  errors.add(
    `${file}:${line} contains a private reference that needs a public citation or a description of the behavior.`,
  );
}

// The contributor wiki describes the current product under its current name.
for (const { file, line } of grep("(^|[^[:alnum:]_])[P]atente", ["--", "wiki", ...exclusions])) {
  errors.add(`${file}:${line} names the project's former name.`);
}

// A decision record cited by its four-digit number. The word alone at the end of a line is no
// citation.
const record = ["AD", "Rs?[ -]?[0-9]{4}"].join("");
for (const { file, line } of grep(`(^|[^[:alnum:]_])${record}`, code)) {
  errors.add(
    `${file}:${line} cites a decision record. State the reason in the comment, or enforce the rule with a test.`,
  );
}

// The wiki by relative or absolute path, or by a repository URL.
const wikiPath = [
  "(^|[^[:alnum:]_./-])(\\.\\.?/|/)*wiki/",
  "(github|githubusercontent)\\.com/[^[:space:]]*/wiki([^[:alnum:]_.-]|$)",
].join("|");
for (const { file, line } of grep(wikiPath, code)) {
  if (!ownFiles.has(file) && !wikiData.has(file) && !evidence.test(file))
    errors.add(
      `${file}:${line} points at the wiki. State the reason in the comment, or enforce the rule with a test.`,
    );
}

// The repository's own documents, which describe the code and go stale apart from it.
const repositoryDocument =
  "(^|[^[:alnum:]_.-])(DESIGN|AGENTS|CONTRIBUTING|PRODUCT|README)\\.md|\\.impeccable/";
for (const { file, line } of grep(repositoryDocument, code)) {
  if (!ownFiles.has(file) && !documentData.has(file) && !evidence.test(file))
    errors.add(
      `${file}:${line} cites a repository document. State the reason in the comment, or enforce the rule with a test.`,
    );
}

// Decision records live outside the repository, so no page may cite or link one.
for (const { file, line } of grep(`(^|[^[:alnum:]_])${record}|decisions/[0-9]{4}-`, documents)) {
  errors.add(`${file}:${line} cites a decision record, which lives outside the repository.`);
}

if (errors.size === 0) {
  console.log(
    "references:public: no tracker IDs in tracked text, no personal names in source, no former project name in the wiki, no code pointing at the wiki, a repository document or a decision record, and no page citing a decision record.",
  );
} else {
  for (const error of errors) console.error(error);
  process.exit(1);
}
