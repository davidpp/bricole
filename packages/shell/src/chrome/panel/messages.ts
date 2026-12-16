import type { Failure } from "../api";

// What the panel says when a call fails: what happened and what the reader can do now. The words
// name the artifact, never a kind of app, since the panel sits around every one.

/** Refusals after which commenting stays closed on this page until it is reloaded. */
export const closing: ReadonlySet<string> = new Set([
  "forbidden",
  "not-found",
  "unauthenticated",
  "csrf",
  // The host answered success in a shape the page cannot read, so the comment is likely stored and
  // sending it again would get the same unreadable answer. A post that got no answer, or a server
  // error, is safe to send again: the retry carries the same request key, which the host answers
  // with the comment it already stored rather than a second one.
  "malformed",
]);

/** Whether the host may have stored the comment although the page got no success from it. */
export const uncertain = (failure: Failure) => failure.code === "network" || failure.status >= 500;

/**
 * What a failed post tells the reader. `earlier` says an earlier send from this form may already
 * have stored the comment, so a refusal of this one does not mean the comment is not there.
 */
export function failureMessage(failure: Failure, earlier = false): string {
  const message = refusal(failure, earlier ? "This try wasn’t posted:" : undefined);
  return earlier && !uncertain(failure) && failure.code !== "malformed"
    ? `${message} An earlier try may already have posted it, so check the comments before posting it again.`
    : message;
}

function refusal(failure: Failure, lead = "Your comment wasn’t posted:"): string {
  switch (failure.code) {
    case "network":
      return "No answer came back from the server, so your comment may not have been posted. Post it again once you’re connected. If it did go through, it won’t appear twice.";
    case "forbidden":
      return `${lead} your access to this artifact no longer includes commenting. Copy your text if you want to keep it.`;
    case "not-found":
      return `${lead} this artifact is no longer shared with you. Copy your text if you want to keep it.`;
    case "unauthenticated":
      return `${lead} you’ve been signed out. Copy your text, then reload the page to sign in again.`;
    case "csrf":
      return `${lead} your sign-in changed since this page loaded. Copy your text, then reload the page and post it again.`;
    case "malformed":
      return "Your comment may have been posted, but the server’s answer couldn’t be read. Copy your text, then reload the page to check before posting it again.";
    case "invalid-request":
      return failure.message === ""
        ? `${lead} the server refused it as invalid.`
        : `${lead} ${failure.message}`;
    default:
      return "The server ran into a problem, so your comment may not have been posted. Post it again in a moment. If it did go through, it won’t appear twice.";
  }
}

/** What a failed resolve or reopen tells the reader; a stale one is answered by the caller. */
export function resolveFailure(failure: Failure, resolving: boolean): string {
  const lead = resolving ? "This thread wasn’t resolved:" : "This thread wasn’t reopened:";
  switch (failure.code) {
    case "network":
      return `${lead} no answer came back from the server. Try again once you’re connected.`;
    case "forbidden":
      return `${lead} your access no longer includes resolving threads.`;
    case "not-found":
      return `${lead} this artifact is no longer shared with you.`;
    case "unauthenticated":
      return `${lead} you’ve been signed out. Reload the page to sign in again.`;
    case "csrf":
      return `${lead} your sign-in changed since this page loaded. Reload the page and try again.`;
    default:
      return `${lead} the server ran into a problem. Try again in a moment.`;
  }
}

/**
 * After the lead "Your comment may have been posted.", why the outcome is unknown and how to check;
 * undefined when it is known. Only an unreadable success leaves it unknown: a post that got no
 * answer can be sent again from the form, under the same request key.
 */
export function uncertainNote(code: string): string | undefined {
  if (code !== "malformed") return undefined;
  return " The server’s answer couldn’t be read. Reload the page, then check the comments here before posting it again.";
}

/** What the panel says once the host has refused this page's comments for good. */
export function closedNote(code: string): string {
  switch (code) {
    case "forbidden":
      return "Your access to this artifact no longer includes commenting.";
    case "not-found":
      return "This artifact is no longer shared with you.";
    case "unauthenticated":
      return "You’ve been signed out. Reload the page to sign in and comment again.";
    default:
      return "Reload the page to comment again.";
  }
}

/** Why comments could not be shown, with what the reader can do about it. */
export function unavailable(failure: Failure): string {
  switch (failure.code) {
    case "network":
      return "Comments couldn’t be loaded: the server didn’t respond. Reload the page to try again.";
    case "unauthenticated":
      return "Comments couldn’t be loaded because you’ve been signed out. Reload the page to sign in again.";
    case "not-found":
      return "Comments couldn’t be loaded: this artifact is no longer shared with you.";
    case "forbidden":
      return "Your access to this artifact doesn’t include reading its comments.";
    default:
      return "Comments couldn’t be loaded: the server ran into a problem. Reload the page to try again.";
  }
}
