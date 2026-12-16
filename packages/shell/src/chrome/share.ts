import { day as dayMs } from "@bricole/protocol/constants";

// The Share card's General access form. The page works without this: the CSS shows
// the password and the expiry only for the choices that use them, and the host checks what is
// posted. This adds what only a script can: Generate, the expiry as a day where the owner is, and
// fields that a hidden part of the form leaves out of the browser's own checks.

/** No 0, o, 1 or l, so a password read aloud or copied by hand survives. 32 letters: 5 bits each. */
const alphabet = "abcdefghijkmnpqrstuvwxyz23456789";

/** 16 random characters in four groups, 80 bits, from the browser's cryptographic source. */
export function generatedPassword(
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (bytes) => crypto.getRandomValues(bytes),
): string {
  const bytes = random(new Uint8Array(16));
  const letters = [...bytes].map((byte) => alphabet[byte & 31]);
  return [0, 4, 8, 12].map((at) => letters.slice(at, at + 4).join("")).join("-");
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A day as `<input type="date">` takes it, where the browser is. */
export function localDay(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/**
 * Minutes behind UTC at the end of `date` (YYYY-MM-DD) where the browser is: the offset that day
 * has, which a change of daylight saving between today and then makes different from today's.
 */
export function zoneAt(date: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return undefined;
  const [, year, month, day] = match.map(Number) as [number, number, number, number];
  const end = new Date(year, month - 1, day, 23, 59, 59, 999);
  return Number.isNaN(end.getTime()) ? undefined : end.getTimezoneOffset();
}

export function bindShareForm(): void {
  const form = document.querySelector<HTMLFormElement>("form[data-share-form]");
  if (form === null) return;
  const zone = form.querySelector<HTMLInputElement>("input[data-zone]");
  const date = form.querySelector<HTMLInputElement>('input[name="date"]');
  const expires = form.querySelector<HTMLInputElement>('input[name="expires"]');
  // The host wrote the expiry's day in UTC; the owner chose it, and reads it, where they are. The
  // day shown is also the one that tells the host the date was left alone, keeping its instant.
  const stored = date?.dataset["expires"];
  if (date && stored !== undefined) {
    date.value = localDay(new Date(stored));
    const keptDay = form.querySelector<HTMLInputElement>("input[data-kept-day]");
    if (keptDay !== null) keptDay.value = date.value;
  }
  // The chosen day ends at that day's own offset, sent as the form leaves.
  form.addEventListener("submit", () => {
    const at = date === null ? undefined : zoneAt(date.value);
    if (zone !== null) zone.value = String(at ?? new Date().getTimezoneOffset());
  });
  // The host offers the range in UTC days, up to its ceiling less a day; the same range in the
  // owner's own days is what it accepts once the expiry ends where they are.
  const ahead = Number(date?.dataset["maxAhead"]);
  if (date && Number.isFinite(ahead)) {
    const now = Date.now();
    date.min = localDay(new Date(now));
    date.max = localDay(new Date(now + ahead - dayMs));
  }
  const password = form.querySelector<HTMLInputElement>('input[name="password"]');
  const hasPassword = form.hasAttribute("data-has-password");
  const sync = () => {
    const access = form.querySelector<HTMLInputElement>('input[name="access"]:checked')?.value;
    if (password) {
      password.disabled = access !== "password";
      password.required = access === "password" && !hasPassword;
    }
    if (date && expires) {
      date.disabled = access === "private" || !expires.checked;
      date.required = !date.disabled;
    }
  };
  form.addEventListener("change", sync);
  sync();

  const generate = form.querySelector<HTMLButtonElement>("button[data-generate]");
  if (generate && password) {
    const status = form.querySelector("[data-share-status]");
    generate.hidden = false;
    generate.addEventListener("click", () => {
      password.type = "text";
      password.value = generatedPassword();
      password.focus();
      password.select();
      if (status)
        status.textContent =
          "Password generated. Copy it now: it won’t be shown again after you save.";
    });
  }
}
