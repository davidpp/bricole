---
name: docs-maintenance
description: Update Bricole’s Fumadocs manual when operator or template-author workflows change, add a guide, or resolve a stale guide reported by the evidence gate.
---

# Maintain the Bricole manual

Read the affected pages in `sites/docs/content/docs/` alongside their entries in `sites/docs/docs-evidence.json`. The [wiki maintenance rules](../../../wiki/maintenance.md) cover the contributor pages in `wiki/`. The manual covers what an operator or author can do with a checkout or host today.

Choose the page by the reader’s task. A first-artifact tutorial should get a new author to one observable result. A how-to starts with the access and tools a reader already needs. Use reference for exact commands, flags or files, and explanation for reasons behind a choice. Cross-link to an existing page when it already answers the question.

## Review changed evidence

1. From the repository root, run `bun sites/docs/evidence-check.ts`. For each reported guide, inspect the diff or history of the named sources. Check neighbouring commands, examples and links that rely on the same behaviour. A matching hash only establishes that the listed files are unchanged.
2. Run the affected procedure from the directory and with the role named on the page. Use the real CLI or host with fictional data. Record the result and any steps that still require a person in the issue handoff. For public examples, use example domains and placeholder IDs, and keep credentials out of page text, command output and links.
3. Correct the guide where needed. When the source change leaves the guide accurate, record why in the commit or handoff. Run `bun sites/docs/evidence-check.ts --review <guide-slug>` for the guide you reviewed. Inspect the evidence diff and commit it with the change. The normal gate checks the recorded evidence without modifying it.

When a configuration surface changes, start with the [manual coverage inventory](../../../sites/docs/COVERAGE.md). Check newly accepted values, defaults, cross-field restrictions, refusals and rollout consequences in the implementation. Run the affected real command with fictional values. The gate compares the operator table to the versioned schema and checks named protocol keys and local Worker variables. A documented name alone does not establish that its explanation is still correct.

For a new guide, add a Markdown or MDX page and link it from the manual navigation. Add its slug to `sites/docs/docs-evidence.json`, with an object mapping the repository paths behind its claims to empty strings. Run the single-guide review command after verifying those claims. Update the paths when an implementation moves or a new command becomes part of the guide. The root index is the navigation entry and has no evidence record.

Run `bun run docs:build` to compile the manual. Run `bun run docs:dev` and request the changed `/docs/` route and linked pages from its printed local address. Check that the response contains the expected heading and example. Record browser-only checks, such as activating a search result by keyboard, for a person. Finish with the [repository gate](../../../wiki/engineering.md#gate).
