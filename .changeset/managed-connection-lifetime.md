---
"@bricole/host": patch
---

Keep agents connected to a managed Google workspace for 30 days after their person last signed in, instead of ending every connection 24 hours after approval. Signing in again extends connections that still work. Service tokens still last 24 hours. Disable people in People when they leave, since Google does not report a suspended account.
