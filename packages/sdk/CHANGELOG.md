# @bricole/sdk

## 0.1.2

### Patch Changes

- 015b9f2: Each author package now includes a README with setup instructions and guidance for updating an existing project.

## 0.1.1

### Patch Changes

- 9ed1c49: The SDK, shell and host now read the same bounds for presence timing, event payloads, labels and comment selections. Their wire formats, sizes and lifetimes stay the same.

## 0.1.0

- First public release. An app's browser code calls `connect()` from `@bricole/sdk/browser`, and its server code calls `bricole(request, env)` from `@bricole/sdk/server`.
