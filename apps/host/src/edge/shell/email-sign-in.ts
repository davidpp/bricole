import { maxEmailChars } from "@bricole/protocol/constants";
import css from "./email-sign-in.css" with { type: "text" };
import { input } from "./ui/field";
import { renderPageHead } from "./ui/page-head";
import { escapeHtml } from "./ui/html";
import { button } from "./ui/button";
import { renderDocument } from "./layout";

type EmailStep = {
  readonly step?: "address" | "code";
  readonly email?: string;
  readonly error?: string;
  readonly invalid?: boolean;
  readonly resent?: boolean;
  /** How long a code lasts, throttles.codeExpirySeconds, as the code step says it: "5 minutes". */
  readonly expiry?: string;
};

export function emailSignInPage(next: string, state: EmailStep = {}): string {
  const code = state.step === "code";
  const title = code ? "Check your email" : "Sign in to Bricole";
  const lede = code
    ? `We sent a six-digit code to ${state.email}.${state.expiry === undefined ? "" : ` It expires in ${state.expiry}.`}`
    : "Enter your email and we’ll send you a sign-in code.";
  const query = `?next=${encodeURIComponent(next)}`;
  const send = `/auth/email${query}`;
  const email = escapeHtml(state.email ?? "");
  const hiddenEmail = `<input name="email" type="hidden" value="${email}">`;
  const invalid = state.invalid ? ' aria-invalid="true" aria-describedby="sign-in-message"' : "";
  const field = code
    ? `${hiddenEmail}<label for="otp">Sign-in code</label>${input({ hook: "otp", attrs: ` id="otp" name="otp" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" enterkeyhint="done" required${invalid}` })}`
    : `<label for="email">Email address</label>${input({ attrs: ` id="email" name="email" type="email" value="${email}" autocomplete="username" spellcheck="false" maxlength="${maxEmailChars}" enterkeyhint="send" required${invalid}` })}`;
  const recovery = code
    ? `<div class="recovery"><form action="${send}" method="post">${hiddenEmail}<input type="hidden" name="resend" value="1">${button({ tone: "secondary", type: "submit", label: "Resend code" })}</form><a href="${send}">Use a different email</a></div>`
    : "";
  const message = state.error
    ? `<p id="sign-in-message" role="alert">${escapeHtml(state.error)}</p>`
    : state.resent
      ? '<p role="status">Code sent again.</p>'
      : "";
  // An alert or status present at load may go unread, so the title leads with it.
  const said = state.error ? state.error : state.resent ? "Code sent again." : undefined;
  return renderDocument({
    title: said === undefined ? title : `${said} ${title}`,
    css: [css],
    main: `<div class="sign-in">${renderPageHead({ title, lede })}<form class="sign-in-fields" action="${code ? `/auth/email/confirm${query}` : send}" method="post">${field}${message}${button({ type: "submit", label: code ? "Sign in" : "Send code" })}</form>${recovery}</div>`,
  });
}
