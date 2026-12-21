# @bricole/cli

Publish a project to a [Bricole](https://bricole.app) host, roll back a revision or call a host operation. You need [Bun](https://bun.sh) 1.4.4 or later and creator access to publish a new artifact.

Run `bun create bricole@latest field-station`, choose a template, then `cd field-station`. Official templates include the CLI. In an existing project without it, run `bun add --dev @bricole/cli`.

From the project folder, replace the example host with yours and approve the sign-in in your browser.

```sh
bun install
bun run build
export BRICOLE_URL=https://bricole.example.com
bunx bricole login
bunx bricole publish --title "Field station"
```

Keep `.bricole/artifact.json` with your source. After editing, run `bun run build` and `bunx bricole publish` to update the same address. Run `bun update @bricole/cli` to update the CLI within the project's version range.

Run `bunx bricole call inspect_artifact` from the linked folder to see your role, the platform tools you can call under `operations`, and the artifact’s own tools and their inputs under `tools.list`, if it has any. Use `bunx bricole call <operation> --help` for arguments and an example. To run an artifact’s own tool, see `bunx bricole call call_artifact_tool --help`.

[Bricole manual](https://docs.bricole.app/docs/)
