// The open tab's suggestions as cards beside the page: who suggested what, in this tab and in every
// other tab the same suggestion changes, and, for an editor, Accept and Reject, which decide every
// tab at once; for its author, Withdraw. Talk on a suggestion is a platform comment anchored
// to its words. The cards read the tab's marks, so they follow every edit live; the server's record
// says who made each.
import { Check, MessageSquare, Undo2, X } from "lucide-react";
import { useState } from "react";
import type { Suggestion, SuggestionPart } from "../doc/suggest";
import type { Decision, SuggestionRecord } from "./api";

const shortAt = 140;
const isLong = ({ inserted, deleted }: Pick<Suggestion, "inserted" | "deleted">) =>
  inserted.length > shortAt || deleted.length > shortAt;

/** One change in words, clipped unless `whole`: a card with a clipped change offers "Show all". */
function Change({
  inserted,
  deleted,
  whole,
}: Pick<Suggestion, "inserted" | "deleted"> & { whole: boolean }) {
  const clip = (text: string) =>
    whole || text.length <= shortAt ? text : `${text.slice(0, shortAt)}…`;
  return (
    <span className="suggestion-what">
      {inserted && deleted ? (
        <>
          Replace <del>{clip(deleted)}</del> with <ins>{clip(inserted)}</ins>
        </>
      ) : inserted ? (
        <>
          Add <ins>{clip(inserted)}</ins>
        </>
      ) : (
        <>
          Delete <del>{clip(deleted)}</del>
        </>
      )}
    </span>
  );
}

export function SuggestionsPanel({
  suggestions,
  elsewhere,
  onOpenTab,
  records,
  nameOf,
  me,
  decides,
  canComment,
  lang,
  onDecide,
  onShow,
  onComment,
}: {
  suggestions: readonly Suggestion[];
  /** Each suggestion's words in the other tabs it changes, with their titles. */
  elsewhere: ReadonlyMap<string, readonly (SuggestionPart & { title: string })[]>;
  onOpenTab: (tab: string) => void;
  records: ReadonlyMap<string, SuggestionRecord>;
  nameOf: (actor: string) => string | undefined;
  me: string | undefined;
  decides: boolean;
  canComment: boolean;
  lang: string;
  onDecide: (id: string, decision: Decision) => Promise<void>;
  onShow: (suggestion: Suggestion) => void;
  onComment: (suggestion: Suggestion, label: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // The cards opened whole: accept covers every word, so every word is one click away.
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  // The words each card showed when last opened whole, kept after Show less: Accept on a clipped
  // card waits until its current words have been shown whole, since it decides every one of them.
  const [read, setRead] = useState<ReadonlyMap<string, string>>(new Map());
  const when = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });

  async function decide(id: string, decision: Decision) {
    setBusy(id);
    setErrors((before) => Object.fromEntries(Object.entries(before).filter(([key]) => key !== id)));
    try {
      await onDecide(id, decision);
    } catch (error) {
      const message = error instanceof Error ? error.message : "That didn’t go through. Try again.";
      setErrors((before) => ({ ...before, [id]: message }));
    } finally {
      setBusy(null);
    }
  }

  return (
    <aside className="suggestions" aria-label="Suggestions">
      <div className="suggestions-head">
        <h2>
          Suggestions <span className="suggestions-count">{suggestions.length}</span>
        </h2>
      </div>
      {suggestions.length === 0 ? (
        <p className="suggestions-note">
          {decides
            ? "Nothing suggested in this tab. What contributors type arrives here for you to accept or reject."
            : "Nothing suggested in this tab. As a contributor, what you type arrives here as a suggestion for an editor to accept."}
        </p>
      ) : (
        <ol className="suggestion-list">
          {suggestions.map((each) => {
            const record = records.get(each.id);
            const author = record?.author ?? null;
            const mine = author !== null && author === me;
            const who = mine ? "You" : author === null ? "Someone" : (nameOf(author) ?? "Someone");
            const label = `Suggestion by ${who === "You" ? (me && nameOf(me)) || "you" : who}`;
            const error = errors[each.id];
            const others = elsewhere.get(each.id) ?? [];
            const whole = opened.has(each.id);
            const clipped = isLong(each) || others.some(isLong);
            const words = JSON.stringify(
              [each, ...others].map((part) => [part.inserted, part.deleted]),
            );
            const unread = clipped && !whole && read.get(each.id) !== words;
            const hint = `suggestion-${each.id}-unread`;
            return (
              <li key={each.id} className="suggestion-card" data-busy={busy === each.id}>
                <button type="button" className="suggestion-show" onClick={() => onShow(each)}>
                  <span className="suggestion-who">
                    {who}
                    {record && <time dateTime={record.at}>{when.format(new Date(record.at))}</time>}
                  </span>
                  <Change inserted={each.inserted} deleted={each.deleted} whole={whole} />
                </button>
                {others.length > 0 && (
                  <div className="suggestion-elsewhere">
                    <p className="suggestion-elsewhere-head">This suggestion also changes</p>
                    <ul>
                      {others.map((part) => (
                        <li key={part.tab}>
                          <button
                            type="button"
                            className="suggestion-tab"
                            title={`Open ${part.title}`}
                            onClick={() => onOpenTab(part.tab)}
                          >
                            {part.title}
                          </button>
                          <Change inserted={part.inserted} deleted={part.deleted} whole={whole} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {clipped && (
                  <button
                    type="button"
                    className="suggestion-more"
                    aria-expanded={whole}
                    onClick={() => {
                      setOpened((before) => {
                        const after = new Set(before);
                        if (whole) after.delete(each.id);
                        else after.add(each.id);
                        return after;
                      });
                      setRead((before) => new Map(before).set(each.id, words));
                    }}
                  >
                    {whole ? "Show less" : "Show all"}
                  </button>
                )}
                {decides && unread && (
                  <p id={hint} className="suggestion-hint">
                    Show all to read every word before accepting.
                  </p>
                )}
                {error && (
                  <p className="suggestion-error" role="alert">
                    {error}
                  </p>
                )}
                <div className="suggestion-actions">
                  {decides && (
                    <>
                      <button
                        type="button"
                        className="action"
                        disabled={busy !== null}
                        // Focusable while unread, so its reason is announced with it.
                        aria-disabled={unread || undefined}
                        aria-describedby={unread ? hint : undefined}
                        onClick={() => {
                          if (!unread) void decide(each.id, "accept");
                        }}
                      >
                        <Check size={14} aria-hidden="true" /> Accept
                      </button>
                      <button
                        type="button"
                        className="bar-button"
                        disabled={busy !== null}
                        onClick={() => void decide(each.id, "reject")}
                      >
                        <X size={14} aria-hidden="true" /> Reject
                      </button>
                    </>
                  )}
                  {mine && !decides && (
                    <button
                      type="button"
                      className="bar-button"
                      disabled={busy !== null}
                      onClick={() => void decide(each.id, "withdraw")}
                    >
                      <Undo2 size={14} aria-hidden="true" /> Withdraw
                    </button>
                  )}
                  {canComment && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Comment on this suggestion"
                      title="Comment"
                      onClick={() => onComment(each, label)}
                    >
                      <MessageSquare size={15} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </aside>
  );
}
