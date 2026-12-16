# @bricole/sdk

Connect an app to its [Bricole](https://bricole.app) host. Official templates already include the SDK. To add it to an existing project, run `bun add @bricole/sdk`.

Inside a hosted artifact page, read the current viewer and artifact from the browser entry point.

```ts
import { connect } from "@bricole/sdk/browser";

const { viewer, artifact } = await connect();
```

For server code, import `bricole` from `@bricole/sdk/server` and call `bricole(request, env)` inside each request handler. Check permissions on the server before writing data.

Run `bun update @bricole/sdk` in the project, then rebuild and publish to use the updated SDK.

[Bricole manual](https://docs.bricole.app/docs/)
