# create-bricole

Start a [Bricole](https://bricole.app) project from a template with [Bun](https://bun.sh) 1.4.4 or later. Run `bun create bricole --list` to see the templates, or pick one interactively when you create a project.

```sh
bun create bricole field-station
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

For an existing project, keep your files and run `bun update @bricole/sdk bricole` in its folder. Rebuild and publish again to update the same artifact.

[Bricole manual](https://docs.bricole.app/docs/)
