# @bricole/identity

## 0.6.0

No changes in this release.

## 0.5.0

### Minor Changes

- 734b3af: Add shared Google sign-in for managed personal and company workspaces, with DNS ownership checks, Google Workspace membership and invitation policies. Limit new sign-ins by client and workspace, and refuse upgrades that could displace existing hosts. Registry and directory migrations set a rollback floor; managed Google sessions and agent credentials have absolute lifetimes.

## 0.4.1

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.0

### Minor Changes

- c5cc329: The host follows its installation's `retention`, `lifetimes` and `throttles` limits: log retention and message length, browser sessions, share-link visits, how far ahead a link may expire, the password throttle, live visits per link, invitations, OAuth access and refresh tokens, publish credentials and the tool probe. The identity Worker follows `throttles.code*` for emailed sign-in codes. Defaults are unchanged. A lowered lifetime applies to what starts afterwards: sessions, visits, invitations, credentials and OAuth grants keep the end they were given, and lowered log retention drops older entries at the next write. Descriptions that stated these numbers name the key, whose value `GET /api` answers under `limits`.

  `retention.orphanBlobSeconds` is no longer a limit: an upload no revision lists is kept a day, as before. OAuth lifetimes are at least 60 seconds, password waits at most an hour, `probeTools` at most 100, `logMessageBytes` at least 64, and `logEntries` with `logMessageBytes` must fit one RPC message.

## 0.1.0

- First release of the host, its identity Worker and the operator command that installs, checks and upgrades them on your Cloudflare account. This release is tagged `host-v` with the operator's version, and the operator refuses to deploy an older release over it.
