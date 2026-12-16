// How a host page's CSS reaches its one inline <style>: each sheet in a cascade layer, the order
// declared first. A later layer wins over an earlier one whatever the selectors' specificity, so a
// page rule beats a component rule, and a component beats the base. `ui-sdk` sits under `base` for
// UI SDK's own element styles, which every host rule may then restyle.
//
// Unlayered rules would beat every layer, so nothing here or in the shell's stylesheets is left
// unlayered: an owner's stylesheet, which is unlayered, still wins over all of it.

/** The layers, lowest first. */
export const layers = ["tokens", "ui-sdk", "base", "components", "pages"] as const;
export type Layer = (typeof layers)[number];

const compacted = new Map<string, string>();

/**
 * A sheet without its comments and with each run of whitespace as one space. The sheets are module
 * constants, so each is compacted once.
 */
function compact(css: string): string {
  let done = compacted.get(css);
  if (done === undefined) {
    done = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\s+/g, " ")
      .trim();
    compacted.set(css, done);
  }
  return done;
}

/** The contents of a page's <style>: the layer order, then each layer that has a sheet, in order. */
export function styleSheet(sheets: Partial<Record<Layer, readonly string[]>>): string {
  const layered = layers.flatMap((layer) => {
    const css = (sheets[layer] ?? []).map(compact).join("");
    return css === "" ? [] : [`@layer ${layer}{${css}}`];
  });
  return [`@layer ${layers.join(", ")};`, ...layered].join("\n");
}
