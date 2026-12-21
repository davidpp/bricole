---
"@bricole/host": minor
"@bricole/operator": minor
---

Cap how often app server code runs per managed workspace each month. Add the optional `appRuns` allowance to `tenancy.monthlyQuota` or a workspace override; the quota response now reports `appRuns` usage. Existing files, overrides and single-host installations are unchanged and uncapped.

The new quota ledger and override fields are a rollback floor. A PUT without `appRuns` keeps the current effective run limit.
