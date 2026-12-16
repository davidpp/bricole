import { element, type Placement } from "./html";
import css from "./segmented.css" with { type: "text" };

export { css as segmentedCss };

/**
 * A segmented control: links or buttons, already escaped, on a wash track. The current one carries
 * `aria-current` or `aria-pressed="true"`. A `<nav>` unless placed otherwise.
 */
export function segmented(items: string, placement?: Placement): string {
  return element("nav", ["segmented"], items, placement);
}
