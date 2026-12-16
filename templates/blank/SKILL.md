---
name: bricole-blank
description: Build a new React app with TypeScript, Vite and Bricole passage comments.
license: MIT
---

# Blank app

Replace the hint in `src/App.tsx` with your view. Run `bun install` and `bun run dev` in this folder to see edits locally. The Vite preview runs without a host. Keep `src/main.tsx` for the published page’s SDK connection, title and passage comments. Bricole supplies the header, sharing controls and comments panel.

For a working example with a server, database, live updates and MCP tools, start a separate project with `--template starter`.

## Publish and update

Run `bun run typecheck` and `bun run build`. Set `BRICOLE_URL` to your host’s HTTPS address and sign in with `bunx bricole login`. For an unattended publish, supply `BRICOLE_TOKEN` from a secret manager. Keep secrets out of the app, commands, chat and logs.

Run `bunx bricole publish --title "My app"` once. Keep `.bricole/artifact.json` with your source. After an edit, rebuild and run `bunx bricole publish` to update the same address. To check comments, open the published app with permission to comment and select some text. Share-link visitors can only read.

Replace `public/preview.png` with a 16:10 screenshot of your page using fictional data, under 1 MiB. Rebuild and publish to update the library cover.
