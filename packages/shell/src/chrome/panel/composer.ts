import type { Comment, CommentRequest, CommentTarget } from "@bricole/protocol";
import type { Api, Failure } from "../api";
import { canonical, el } from "../../common/dom";
import { buttonClass, inputClass } from "./look";
import { closing, failureMessage, uncertain } from "./messages";

// The one comment form on the page. It opens on a target the app proposed, on a choice from the
// panel's "Comment on…" list, or under a thread as a reply. What is sent stays on screen until the
// host answers, and a retry of the same draft reuses its request key, so it is never stored twice.

export type Subject =
  | { readonly kind: "target"; readonly target: CommentTarget; readonly revision?: number }
  | { readonly kind: "reply"; readonly thread: Comment };

export type Choice = { readonly label: string; readonly target: CommentTarget };

export type ComposerOptions = {
  readonly api: Api;
  /** The revision the reader is looking at: comments point at what they saw. */
  readonly revision: () => number;
  /** One line saying what the comment is about. */
  readonly describe: (subject: Subject) => (string | Node)[];
  // `maybePosted`, here and below, says an earlier send from this form got no answer or a server
  // error and no later success settled it, so the host may hold a comment the page has not shown.
  readonly onPosted: (comment: Comment, maybePosted: boolean) => void;
  /** A send got no answer or a server error: until it is settled the page cannot know its total. */
  readonly onUnsure: () => void;
  readonly onClosedForGood: (code: string, maybePosted: boolean) => void;
  readonly onCancel: (subject: Subject | undefined, maybePosted: boolean) => void;
};

export type Composer = ReturnType<typeof composerForm>;

export function composerForm(options: ComposerOptions) {
  const { api } = options;
  let subject: Subject | undefined;
  let choices: readonly Choice[] = [];
  let busy = false;
  // Open from open() until close(), whatever the panel does to the DOM around the form meanwhile:
  // a redraw detaches it, and moveTo() puts it back with its text and keys.
  let opened = false;
  // Set by a refusal the reader cannot fix from this page. It outlives the form: nothing posts again.
  let closed = false;
  // Each draft sent from this form, by its content, with its request key.
  const keys = new Map<string, string>();
  // Drafts sent that got no answer or a server error: the host may hold them.
  const unsettled = new Set<string>();

  const about = el("p", { class: "composer-about", id: "composer-about" });
  const select = el("select", { id: "composer-choice", class: inputClass });
  const picker = el(
    "div",
    { class: "composer-picker" },
    el("label", { for: "composer-choice" }, "Comment on"),
    select,
  );
  const body = el("textarea", {
    id: "composer-body",
    class: inputClass,
    name: "body",
    rows: "4",
    maxlength: "10000",
    required: true,
    "aria-describedby": "composer-about composer-error composer-fresh",
  });
  const error = el("p", {
    class: "composer-error",
    id: "composer-error",
    role: "alert",
    hidden: true,
    tabindex: "-1",
  });
  // Says, while it is true, that Post would add a second comment beside one that may be stored.
  const fresh = el("p", {
    class: "composer-hint",
    id: "composer-fresh",
    role: "status",
    hidden: true,
  });
  const submit = el("button", { type: "submit", class: buttonClass("primary") }, "Post comment");
  const cancel = el("button", { type: "button", class: buttonClass("secondary") }, "Cancel");
  const bodyLabel = el("label", { for: "composer-body" }, "Comment");
  const form = el(
    "form",
    { class: "composer", "aria-label": "Write a comment", novalidate: true },
    picker,
    about,
    bodyLabel,
    body,
    error,
    fresh,
    el("div", { class: "composer-actions" }, submit, cancel),
  );

  function show(next: Subject): void {
    subject = next;
    about.replaceChildren(...options.describe(next));
    bodyLabel.textContent = next.kind === "reply" ? "Reply" : "Comment";
    submit.textContent = next.kind === "reply" ? "Post reply" : "Post comment";
    updateFresh();
  }

  function request(): Omit<CommentRequest, "requestKey"> | undefined {
    if (subject === undefined) return undefined;
    const revision = ((subject.kind === "target" && subject.revision) ||
      options.revision()) as CommentRequest["revision"];
    return subject.kind === "reply"
      ? { revision, inReplyTo: subject.thread.id, body: body.value }
      : { revision, target: subject.target, body: body.value };
  }

  function updateFresh(): void {
    const now = request();
    const adds =
      unsettled.size > 0 &&
      now !== undefined &&
      !unsettled.has(canonical(now)) &&
      /\S/.test(body.value);
    fresh.hidden = !adds;
    fresh.textContent = adds
      ? "Your earlier version may already be posted. Posting this changed version adds it as a separate comment."
      : "";
  }

  function setBusy(next: boolean): void {
    busy = next;
    if (next) form.setAttribute("aria-busy", "true");
    else form.removeAttribute("aria-busy");
    body.readOnly = next;
    select.disabled = next;
    cancel.disabled = next;
    submit.disabled = next;
    submit.textContent = next
      ? "Posting…"
      : subject?.kind === "reply"
        ? "Post reply"
        : "Post comment";
  }

  function setError(message: string | undefined): void {
    error.hidden = message === undefined;
    error.textContent = message ?? "";
    if (message === undefined) body.removeAttribute("aria-invalid");
  }

  select.addEventListener("change", () => {
    const choice = choices[Number(select.value)];
    if (choice !== undefined && !busy) show({ kind: "target", target: choice.target });
  });
  // Chrome submits the form on Enter in a select; here Enter only confirms the choice.
  select.addEventListener("keydown", (event) => {
    if (event.key === "Enter") event.preventDefault();
  });
  body.addEventListener("input", () => {
    if (!error.hidden && !busy && !closed) setError(undefined);
    updateFresh();
  });
  body.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  cancel.addEventListener("click", () => {
    const was = subject;
    const unsure = unsettled.size > 0;
    body.value = "";
    close();
    options.onCancel(was, unsure);
  });
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !busy) {
      event.preventDefault();
      cancel.click();
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || closed) return;
    const draft = request();
    if (draft === undefined) return setError("Choose what your comment is about first.");
    if (!/\S/.test(body.value)) {
      setError(subject?.kind === "reply" ? "Write your reply first." : "Write your comment first.");
      body.setAttribute("aria-invalid", "true");
      body.focus();
      return;
    }
    const hadFocus = form.contains(document.activeElement);
    setBusy(true);
    setError(undefined);
    const sent = canonical(draft);
    const requestKey = keys.get(sent) ?? crypto.randomUUID();
    keys.set(sent, requestKey);
    const answer = await api.comment({ ...draft, requestKey } as CommentRequest);
    setBusy(false);
    if (answer.ok) {
      unsettled.delete(sent);
      const maybePosted = unsettled.size > 0;
      body.value = "";
      close();
      options.onPosted(answer.value, maybePosted);
      return;
    }
    failed(answer.error, sent, hadFocus);
  });

  function failed(failure: Failure, sent: string, hadFocus: boolean): void {
    if (uncertain(failure)) {
      unsettled.add(sent);
      options.onUnsure();
    }
    setError(failureMessage(failure, unsettled.size > 0));
    updateFresh();
    if (closing.has(failure.code)) {
      // Posting again from here would fail again or might post it twice; keep the text for copying.
      closed = true;
      submit.disabled = true;
      cancel.textContent = "Close";
      fresh.hidden = true;
      options.onClosedForGood(failure.code, unsettled.size > 0);
    }
    // Disabling Post for the request drops a reader who pressed it to <body>. Bring them back,
    // unless they moved elsewhere meanwhile; once closed for good, the message takes focus, because
    // Enter on Close would discard the text the message says to copy.
    if (hadFocus && document.activeElement === document.body) (closed ? error : submit).focus();
  }

  function close(): void {
    opened = false;
    form.remove();
    subject = undefined;
    keys.clear();
    unsettled.clear();
    updateFresh();
    submit.disabled = closed;
    cancel.textContent = "Cancel";
    setError(undefined);
  }

  /** Whether the open form holds words or a post in flight, which must stay on their subject. */
  const holdsDraft = () => opened && (busy || /\S/.test(body.value));

  return {
    get isOpen() {
      return opened;
    },
    get holdsDraft() {
      return holdsDraft();
    },
    get closedForGood() {
      return closed;
    },
    get subject() {
      return subject;
    },
    element: form,
    /** Brings the reader back to the open draft. */
    focus(): void {
      body.focus();
    },
    /**
     * Opens in `slot` on a subject, with a "Comment on" list when `offered` has choices. Never
     * replaces a draft the reader is writing.
     */
    open(slot: Element, next: Subject, offered: readonly Choice[] = [], selected = 0): boolean {
      if (closed || holdsDraft()) return false;
      choices = offered;
      picker.hidden = offered.length === 0;
      select.replaceChildren(
        ...offered.map((choice, index) => el("option", { value: String(index) }, choice.label)),
      );
      if (offered.length > 0) select.value = String(selected);
      slot.append(form);
      opened = true;
      show(next);
      (offered.length > 0 ? select : body).focus();
      return true;
    },
    /** Keeps the form where it is, in a new slot after the panel redraws around it. */
    moveTo(slot: Element): void {
      if (opened && form.parentElement !== slot) slot.append(form);
    },
    close,
  };
}
