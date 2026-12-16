// The page's one way to its own server. Paths are relative (`api/…`, never `/api/…`): the page is
// also served under a pinned revision's path, and on whichever origin the host gives it. A script
// (scripts/collab.ts) passes the artifact's own URL and the headers its session needs.
import type { DocumentAt, History } from "../history";
import type { CatchUp, Change, DocumentRead, Written } from "../store";
import type { Decision, SuggestionRecord } from "../suggestions";
import { type PostAnswer, Refused, type Transport } from "./collab";

export type { Change, Decision, DocumentAt, DocumentRead, History, SuggestionRecord };

/** What the person asked their agent from the page, as GET api/requests answers it. */
export type AgentRequest = {
  id: string;
  kind: "write" | "edit";
  text: string;
  preset?: string;
  tab: string;
  block: string;
  quote?: string;
  state: "open" | "done" | "declined";
  note?: string;
  at: string;
};
export type Ask = {
  kind: "write" | "edit";
  text: string;
  preset?: string;
  tab: string;
  block: string;
  quote?: string;
  start?: number;
  end?: number;
  context: Record<string, unknown>;
};

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function api(base = "", headers: Record<string, string> = {}) {
  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${base}api/${path}`, {
      ...init,
      cache: "no-store",
      headers: { accept: "application/json", "content-type": "application/json", ...headers },
    });
    const body: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const { message } = (body ?? {}) as { message?: unknown };
      const text =
        typeof message === "string"
          ? message
          : "The document did not answer. Try again in a moment.";
      // A refusal of what was sent is final; anything else may pass on a retry.
      if (response.status >= 400 && response.status < 500)
        throw new Refused(text, response.status, body);
      throw new ApiError(text, response.status);
    }
    return body as T;
  }

  const transport: Transport = {
    read: () => call<DocumentRead>("doc"),
    since: (rev) => call<CatchUp>(`steps?since=${rev}`),
    postChanges: (write) => call<Written>("doc", { method: "POST", body: JSON.stringify(write) }),
    async postSteps(body): Promise<PostAnswer> {
      try {
        const answer = await call<{ catchUp: CatchUp }>("steps", {
          method: "POST",
          body: JSON.stringify(body),
        });
        return { ok: true, catchUp: answer.catchUp };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        const catchUp = (error.body as { catchUp?: CatchUp } | undefined)?.catchUp;
        return {
          ok: false,
          status: error.status,
          message: error.message,
          ...(catchUp === undefined ? {} : { catchUp }),
        };
      }
    },
  };

  return {
    transport,
    history: (tab: string, before?: number) =>
      call<History>(
        `history?${new URLSearchParams({ tab, ...(before === undefined ? {} : { before: String(before) }) })}`,
      ),
    at: (rev: number, tab?: string) =>
      call<DocumentAt>(`doc?${new URLSearchParams({ at: String(rev), ...(tab ? { tab } : {}) })}`),
    requests: () => call<{ requests: AgentRequest[] }>("requests"),
    ask: (ask: Ask) =>
      call<AgentRequest>("requests", { method: "POST", body: JSON.stringify(ask) }),
    suggestions: () => call<{ suggestions: SuggestionRecord[] }>("suggestions"),
    decide: (id: string, decision: Decision, version: string) =>
      call<{ rev: number; tabs: string[] }>("suggestions", {
        method: "POST",
        body: JSON.stringify({ id, decision, version }),
      }),
    restore: (tab: string, rev: number) =>
      call<{ rev: number }>("restore", { method: "POST", body: JSON.stringify({ tab, rev }) }),
  };
}
