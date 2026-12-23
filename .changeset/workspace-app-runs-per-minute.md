---
"@bricole/host": minor
"@bricole/operator": minor
---

Limit how many app runs each managed workspace starts per UTC minute with the optional `tenancy.appRunsPerMinute`. Omit it for unlimited; zero stops app runs. A refused run spends neither the minute nor the monthly allowance. Existing files and single-host installations are unchanged.
