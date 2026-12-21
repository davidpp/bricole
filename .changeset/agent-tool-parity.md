---
"@bricole/host": minor
"@bricole/operator": minor
"@bricole/cli": minor
"create-bricole": patch
---

MCP and `bricole call` now share explicit tool names, argument guidance and compact artifact inspection. Previous tool names still work, but inspection returns callable names instead of HTTP operation details. Unknown top-level arguments are rejected before a change can take effect.
