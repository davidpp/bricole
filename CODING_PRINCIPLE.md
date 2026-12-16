# Coding principles

The rules Bricole's code holds itself to. [How we build Bricole](wiki/engineering.md) records the stack, the rules that protect saved work and the gate; this page says what they mean when you write code. Each rule says whether `bun run check` enforces it or review holds it. A change that breaks a rule fixes the code or changes this page in the same commit.

## Types and validation

- **Strict TypeScript.** `tsconfig.base.json` turns on `strict`, `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. No `as any` or `@ts-ignore`, and no `@ts-expect-error` without a reason after it (Oxlint, enforced). Outside type tests, a described `@ts-expect-error` is still a bypass: narrow with a check instead (review). Other casts are allowed only where a validator brands what it has just checked, as `parseArtifactId` does (review).
- **Input is `unknown` until a schema accepts it.** Request bodies, headers, stored rows read back and identity claims are parsed at the edge or storage boundary into protocol types. The validator is also the type and, later, the published JSON Schema, so they cannot drift. Protocol schemas are Zod (review).
- **`Result` for expected failures.** A malformed ID, a missing grant or a stale write is a value: return `Result<T, E>` from `@bricole/protocol` with a named error, and let the edge map it to HTTP. Throw only for bugs and for rolling back a transaction (review).

## Shape

- **Functional core, imperative shell.** Parsing, rendering and authorization decisions are pure functions over plain data. Durable Object storage, `fetch`, clocks and random IDs stay in the operation that calls them, so the core is testable without Workers (review).
- **Locality.** Keep a behavior's code in one module that reads top to bottom. Add a shared helper or abstraction when a second real caller needs it, not before. `bun run deps` enforces [the import rules](.fallowrc.json) through Fallow and Oxlint, between workspaces and between the host's modules: `domain/` is pure, `object/` and `runtime/` never import `edge/`, the edge reaches stored rows and the runtime only through the object, the facet wrapper stands alone, and an object operation imports no other operation, only the shared `stored` readers. A boundary that rule set does not name is held by review.
- **Co-located tests.** A test sits beside its code as `*.test.ts` and exercises business logic directly. The integration evidence is the real Worker, browser and agent client, not a fake host (review).
- **Comments explain why.** Names and types carry intent. Comment a contract, a persisted-data rule or a non-obvious reason (review).

## Saved data

The [rules that protect saved work](wiki/engineering.md#rules-that-protect-saved-work) apply to every change. In code they mean:

- **Stable IDs.** Artifact, actor and revision IDs are Bricole's and get branded, validated types in `@bricole/protocol`, as `ArtifactId` has. Cloudflare object IDs and driver types never cross the edge (review).
- **Preserve Durable Object storage.** Declare the host's SQLite Durable Object classes under `exports` in `apps/host/wrangler.jsonc`. The operator refuses class deletions and changes to a deployed host's class set. For SQLite schema changes, append a migration in `apps/host/src/object/storage/migrations/` (artifact) or `apps/host/src/object/directory/migrations/` (directory) and list it last in the corresponding `migrate.ts`. Each object applies its migrations when it starts. Keep applied entries in their original order and leave them intact.
- **Persisted formats change forward.** Add a field and read both shapes before retiring the old one (review).

## Done means the real path works

`bun run check`, `bun run test` and `bun run build` pass, and so does `bun run proof --complete`, which publishes every template through the public path to a local Worker. Lefthook runs `check` and `test` on each commit, and CI runs all four. `check` includes `deps`, `principle` and `reference:check`, so a change to an operation definition regenerates [the HTTP reference](wiki/http-operations.md) with `bun run reference` in the same commit. Then exercise the behavior through its real entry point: the local Worker over HTTPS for an operation, a browser at desktop and phone width for the shell and a template's page, and a real agent client for the HTTP and MCP contracts. Agents put browser checks on the manual list. Say what remains unverified.

A clean checkout must reach that state with only the commands in [CONTRIBUTING.md](CONTRIBUTING.md) and [Develop Bricole from a checkout](wiki/development.md#set-up-and-run-the-gate). A setup step that is not written there is a bug. Release an installation with `bun run operator deploy --config <file>`. Use `bun run build` for the release build and local Wrangler dry run.
