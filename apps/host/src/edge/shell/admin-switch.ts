import { renderDocument, type DocumentParts } from "./layout";
import { sectionFrame, sectionFrameCss } from "./ui/section-frame";
import { segmented } from "./ui/segmented";

type AdminSection = "usage" | "people";

/**
 * The Admin section's switch, Usage | People. On the section's own page its link is
 * `aria-current="page"`; on a page inside it, such as one artifact's usage or one person, `"true"`,
 * since that page is in the section rather than it.
 */
function adminSwitch(current: AdminSection, inside: boolean): string {
  const mark = ` aria-current="${inside ? "true" : "page"}"`;
  return segmented(
    `<a href="/usage"${current === "usage" ? mark : ""}>Usage</a><a href="/people"${current === "people" ? mark : ""}>People</a>`,
    { attrs: ` aria-label="Admin"` },
  );
}

/**
 * Every Admin page, Usage and People and the pages inside them, confirmations included: one width
 * (the wide container, which the host bar aligns to) and one section frame, so
 * moving between the section's pages never moves its edges, its switch or its head. A page passes
 * its head and content; it never picks a layout or places the switch itself.
 */
export function adminDocument({
  section,
  inside = false,
  back,
  pageHead,
  narrow,
  body,
  components = [],
  ...document
}: Omit<DocumentParts, "layout" | "main"> & {
  readonly section: AdminSection;
  /** A page inside the section's page; implied by `back`. A confirmation sets it without one. */
  readonly inside?: boolean;
} & Omit<Parameters<typeof sectionFrame>[0], "nav">): string {
  return renderDocument({
    ...document,
    components: [sectionFrameCss, ...components],
    layout: "wide",
    main: sectionFrame({
      nav: adminSwitch(section, inside || back !== undefined),
      back,
      pageHead,
      narrow,
      body,
    }),
  });
}
