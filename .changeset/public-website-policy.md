---
"@bricole/host": minor
"@bricole/operator": minor
---

Turn off public websites across a managed installation with `tenancy.publicWebsites: false`. Released websites, their aliases and public POST paths stop answering and new releases are refused, while private artifacts keep working. Set it to `true` to serve the released revisions again. Older host releases ignore the setting, so it is a rollback floor.
