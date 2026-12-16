import { connect } from "@bricole/sdk/browser";

const bricole = await connect();
document.title = bricole.artifact.title;
bricole.comments.enableElementPicking();
bricole.comments.annotate();
