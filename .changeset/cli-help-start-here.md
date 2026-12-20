---
"@bricole/cli": patch
---

The help shows where to start: `bricole --help` and `bricole call --help` end with calls to run first, such as `call list_artifacts --relation owned`, and each `bricole call <operation> --help` opens with an example that runs it with every argument it needs. A CLI installed with mise names itself `bricole` rather than `bunx bricole`, and `--input ~/file.json` reads from the home folder even when no shell expanded the `~`.
