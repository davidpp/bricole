---
"@bricole/host": minor
---

List every managed workspace with `GET /operator/hosts` and review recent control changes with `GET /operator/audit` on the control origin. Both are paginated and need the operator token. The audit trail keeps the newest 10,000 entries without names, addresses or request details. The host registry migration sets a rollback floor.
