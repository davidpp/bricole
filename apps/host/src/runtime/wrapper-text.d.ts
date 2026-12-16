// The facet wrapper, bundled to text by `build:wrapper` and imported as a Text module (wrangler.jsonc).
declare module "*/wrapper/wrapper.js" {
  const text: string;
  export default text;
}
