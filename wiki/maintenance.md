# Maintaining the wiki

The wiki describes current behaviour only. A stale page is worse than none.

- **Change the page in the same commit as the behaviour.** When a change makes a sentence here untrue, fix or delete the sentence in that commit.
- **Each page declares the code it describes.** `bun sites/docs/evidence-check.ts` fails when one of those files changes. Read the diff against the page, correct the page, then run `bun sites/docs/evidence-check.ts --review wiki/<page>.md`. When a page starts describing another file, add it to the page's entry in `sites/docs/docs-evidence.json`.
- **Name the test that holds a rule.** An invariant on the architecture page names its test, or says none holds it. Code never points back at these pages: a comment states its own reason.
- **Decisions and research live outside the repository.** Proposals, decision records, spikes and trial logs are kept by the maintainers elsewhere; when one lands, its rules are written here and in the code.
- **The manual is for authors and operators.** A change to what they can do follows the [manual maintenance skill](../.agents/skills/docs-maintenance/SKILL.md).

[HTTP operations](http-operations.md) is generated: change the operation definitions and run `bun run reference`.
