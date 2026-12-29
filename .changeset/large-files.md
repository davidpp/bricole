---
"@bricole/host": minor
"@bricole/operator": minor
"@bricole/cli": minor
---

Upload files larger than one request in parts. An operator sets `limits.publish.largeFileBytes` to allow them; the default, 0, keeps today's limit. `bricole publish` sends such files in parts and continues from what the host already holds. Stored files answer byte ranges, and large ones are streamed.
