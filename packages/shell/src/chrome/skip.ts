// The skip link on a page whose address fragment is its own, such as a share link's visitor
// shell, where the fragment is the link's secret: following `#main-content` would replace it in
// the address bar, so the link moves focus to the page's main region instead.

type Root = Pick<Document, "querySelectorAll" | "getElementById">;

export function bindSkipFocus(root: Root = document): void {
  for (const link of root.querySelectorAll<HTMLAnchorElement>("a[data-skip-focus]"))
    link.addEventListener("click", (event) => {
      event.preventDefault();
      root.getElementById("main-content")?.focus();
    });
}
