import { input } from "./ui/field";

export const confirmationWord = "DELETE";

export function deleteConfirmationField(invalid = false): string {
  const feedback = invalid
    ? '<p id="confirmation-error" data-slot="field-error">The entry must match DELETE exactly.</p>'
    : "";
  return `<p><label for="confirmation">Type <strong>${confirmationWord}</strong> to confirm deletion.</label></p>
${input({ attrs: ` id="confirmation" name="confirmation" type="text" required pattern="${confirmationWord}" title="Enter DELETE in uppercase." autocomplete="off" autocapitalize="characters" spellcheck="false"${invalid ? ' aria-invalid="true" aria-describedby="confirmation-error"' : ""}` })}${feedback}`;
}
