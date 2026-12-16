// The CSS gate for host pages and the shell (`bun run design:check`). Colours and lengths
// for spacing, radius and type come from the --bricole-* tokens; only ui/tokens.css holds raw ones.
// Today's exceptions are counted in config/css-allowlist.json, which may only shrink.
const rawColour = ["rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color"];

export default {
  plugins: ["./stylelint-bricole.mjs"],
  rules: {
    "bricole/known-token": true,
    "bricole/no-component-selector": true,
    "color-no-hex": true,
    "color-named": "never",
    "function-disallowed-list": rawColour,
    "bricole/raw-length": true,
  },
  overrides: [
    {
      files: ["../apps/host/src/edge/shell/ui/tokens.css"],
      rules: {
        "color-no-hex": null,
        "color-named": null,
        "function-disallowed-list": null,
        "bricole/raw-length": null,
      },
    },
  ],
};
