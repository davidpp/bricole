import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const messages = {
  success: "You’re on the list. We’ll email you once, when hosted Bricole opens.",
  invalid: "Enter an email address, like you@company.com.",
  failed: "That didn’t go through. Try again in a minute.",
};

type Outcome = keyof typeof messages;

// waitlist.ts answers in its own words; the page says its own. It cannot tell a repeat signup
// from a new one (the insert ignores conflicts), so "already on the list" never shows.
function outcome(status: number): Outcome {
  if (status === 200) return "success";
  if (status === 422) return "invalid";
  return "failed";
}

export default function Waitlist() {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<Outcome>();
  const field = useRef<HTMLInputElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const email = field.current!;
    if (sending) return;
    if (!email.validity.valid) {
      setResult("invalid");
      email.focus();
      return;
    }
    setSending(true);
    setResult(undefined);
    try {
      const response = await fetch(form.action, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new URLSearchParams({ email: email.value }),
      });
      const next = outcome(response.status);
      setResult(next);
      if (next === "success") form.reset();
    } catch {
      setResult("failed");
    } finally {
      setSending(false);
    }
  }

  return (
    <form action="/waitlist" method="post" noValidate onSubmit={submit} className="w-full max-w-[30rem]">
      <div className="flex flex-col gap-2 sm:flex-row">
        <label htmlFor="waitlist-email" className="sr-only">
          Work email
        </label>
        <Input
          ref={field}
          id="waitlist-email"
          type="email"
          name="email"
          autoComplete="email"
          maxLength={254}
          enterKeyHint="send"
          spellCheck={false}
          placeholder="you@company.com"
          required
          aria-invalid={result === "invalid" || undefined}
          aria-describedby="waitlist-status"
        />
        <Button type="submit" variant="outline" className="shrink-0" disabled={sending}>
          {sending ? "Joining…" : "Join the waitlist"}
        </Button>
      </div>
      <p
        id="waitlist-status"
        role="status"
        className={`mt-2 min-h-6 text-sm ${result === "success" ? "text-bench" : "text-ink-2"}`}
      >
        {result ? messages[result] : ""}
      </p>
    </form>
  );
}
