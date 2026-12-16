import { bindListing } from "./listing";

// The library and Connected agents' entry: their listing filter. People has its own entry,
// admin/people.ts, so these pages never load UI SDK.

bindListing();

const dialog = document.querySelector<HTMLDialogElement>("#delete-dialog");
const form = dialog?.querySelector("form");
const title = dialog?.querySelector("#delete-title bdi");
const confirmation = form?.querySelector<HTMLInputElement>('input[name="confirmation"]');
const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
const cancel = form?.querySelector<HTMLButtonElement>("[data-cancel]");
if (
  dialog &&
  typeof dialog.showModal === "function" &&
  form &&
  title &&
  confirmation &&
  submit &&
  cancel
) {
  cancel.addEventListener("click", () => dialog.close());
  confirmation.addEventListener("input", () => {
    submit.disabled = !confirmation.validity.valid;
  });
  for (const link of document.querySelectorAll<HTMLAnchorElement>("a[data-delete-title]")) {
    link.setAttribute("aria-haspopup", "dialog");
    link.addEventListener("click", (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
        return;
      const menu = link.closest<HTMLElement>("[popover]");
      const trigger =
        menu &&
        document.querySelector<HTMLButtonElement>(`button[popovertarget="${CSS.escape(menu.id)}"]`);
      if (!trigger || !menu) return;
      form.reset();
      submit.disabled = true;
      form.action = link.href;
      title.textContent = link.dataset["deleteTitle"] ?? "";
      // Native dialog dismissal restores focus to the control that was focused on open.
      menu.hidePopover();
      trigger.focus({ preventScroll: true });
      dialog.showModal();
      event.preventDefault();
    });
  }
}
