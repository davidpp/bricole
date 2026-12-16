# create-bricole

Start a [Bricole](https://bricole.app) project from a template with [Bun](https://bun.sh) 1.4.4 or later. Run `bun create bricole@latest --list` to see the templates, or pick one interactively when you create a project.

```sh
bun create bricole@latest field-station
cd field-station
bun install
bun run build
```

Read the project's `SKILL.md` for editing and build instructions. To publish, replace the example address with a Bricole host where you have creator access and approve the sign-in in your browser.

```sh
export BRICOLE_URL=https://bricole.example.com
bunx bricole login
bunx bricole publish --title "Field station"
```

If you created the project with `create-bricole@0.1.3`, rename the `bricole` key under `devDependencies` in `package.json` to `@bricole/cli`. Keep its version range. Set `$schema` in `bricole.json` to `./node_modules/@bricole/cli/schema/bricole-1.json` and run `bun install`. Keep your files and `.bricole/artifact.json`.

For later updates, run `bun update @bricole/sdk @bricole/cli` in its folder. Rebuild and publish again to update the same artifact.

[Bricole manual](https://docs.bricole.app/docs/)
