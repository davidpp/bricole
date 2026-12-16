// The copy buttons on the host's cards. The page renders them hidden, since each command or URL is
// already selectable in one click; they appear only once the clipboard can serve them.

/**
 * The newest copy started on each card. Clipboard writes can settle out of order, so only that one
 * may select text or speak through the card's status, and only its timer may clear it.
 */
const latest = new WeakMap<Element, object>();

/** Shows each `button[data-copy]` and copies the text of the element its value names. */
export function bindCopyButtons(): void {
  if (navigator.clipboard === undefined) return;
  for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-copy]")) {
    const source = document.getElementById(button.dataset["copy"] ?? "");
    const label = button.querySelector(".copy-label");
    if (source === null || label === null) continue;
    const card = button.closest(".card") ?? document.body;
    const status = card.querySelector('[role="status"]');
    // The newest click on this button; an older one that settles later changes nothing.
    let newest: object | undefined;
    let reset: ReturnType<typeof setTimeout> | undefined;
    const rest = () => {
      label.textContent = "Copy";
      delete button.dataset["state"];
    };
    button.hidden = false;
    button.addEventListener("click", async () => {
      const click = {};
      newest = click;
      latest.set(card, click);
      let copied: boolean;
      try {
        await navigator.clipboard.writeText(source.textContent ?? "");
        copied = true;
      } catch {
        copied = false;
      }
      if (newest !== click) return;
      const current = latest.get(card) === click;
      if (copied) {
        label.textContent = "Copied";
        button.dataset["state"] = "done";
      } else {
        // A refused clipboard still leaves the text one keystroke away. An earlier success no
        // longer holds, so the button reads Copy again.
        rest();
        if (current) getSelection()?.selectAllChildren(source);
      }
      if (status && current)
        status.textContent = copied
          ? (button.dataset["copied"] ?? "Copied")
          : "Copying was blocked. The text is selected; copy it with your keyboard.";
      clearTimeout(reset);
      reset = setTimeout(() => {
        rest();
        if (status && latest.get(card) === click) status.textContent = "";
      }, 2000);
    });
  }
}
