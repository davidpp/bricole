---
"@bricole/host": minor
---

Let a backend reserve and look up organization workspaces without the operator token. Set the optional `PROVISIONING_TOKEN` secret on the host Worker. It grants no other operator route, and the host turns off its operator routes if both tokens have the same value.
