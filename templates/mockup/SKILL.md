---
name: bricole-mockup
description: Build and publish an editable HTML mockup with element comments.
---

# Interactive mockup

Edit `index.html` to replace the sample rollout checks with the desired interface. Keep the page entry in `src/main.ts`. Give controls and sections stable HTML ids when threads should follow them through a new release. Run `bun run build` here, then set `BRICOLE_URL` to the host’s HTTPS address and sign in with `bunx bricole login` (or use `BRICOLE_TOKEN` for an unattended run). Publish with `bunx bricole publish --title "Interactive mockup"` the first time and `bunx bricole publish` afterward.

A desktop reviewer with permission to comment opens Comments and chooses Annotate, or presses Alt+Shift+A outside a text field. Point to a control or its surrounding section, or use the arrow keys to highlight a visible element and Enter to select it. Post the comment in the shell, then choose another element or press Done. Passage comments are available on touch.

Someone who opened the mockup from a share link sees the same page, read only and anonymous: there is no Comments panel for them, so no element or passage comments.

`public/preview.png` is the cover: the picture people see for this mockup on their grid of artifacts. `bricole.json` names it as `"preview"`, and Vite copies `public/` into `dist/`. The one here is the sample page, rendered by `bun run cover` with a Chrome on this machine (set `CHROME` to its binary if it is elsewhere). Once you have replaced the sample, run `bun run cover` again or save a screenshot of the published mockup, with fictional data or the user's own, never private data from anywhere else. Keep it 16:10 (the default is 1200×750), PNG, JPEG or WebP, and under 1 MiB, then build and publish again. A JPEG or WebP keeps its own extension: change the `"preview"` key to match.
