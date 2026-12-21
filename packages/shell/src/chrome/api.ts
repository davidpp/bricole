import type {
  ArtifactId,
  Relation,
  CommentId,
  CommentRequest,
  PropertyChange,
  ResolutionRequest,
} from "@bricole/protocol";
import { ArtifactRevision, BaseState } from "@bricole/protocol/artifact";
import { Comment, CommentList } from "@bricole/protocol/comment";
import { fromArtifactHeader } from "@bricole/protocol/constants";
import { PresentList } from "@bricole/protocol/events";
import { ArtifactList } from "@bricole/protocol/listing";
import { ArtifactProperties } from "@bricole/protocol/properties";
import { ToolCalled } from "@bricole/protocol/tools";
import { QueryClient, QueryObserver } from "@tanstack/query-core";

// The panel calls the same public operations an agent discovers, with this
// browser's session. Mutations add the page's CSRF token; the browser sends Origin itself.

/**
 * Why a call did not succeed: the host's error code, `network` when no answer came back, or
 * `malformed` when a success could not be read as the operation's answer. `body` is the refusal
 * as sent, for codes that carry recovery fields.
 */
export class Failure extends Error {
  readonly code: string;
  readonly status: number;
  readonly body?: unknown;

  constructor(code: string, status: number, message = "", body?: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.body = body;
  }
}

export type Answer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: Failure };

type Schema<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

async function call<T>(path: string, schema: Schema<T>, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { Accept: "application/json", ...init.headers },
      credentials: "same-origin",
    });
  } catch {
    throw new Failure("network", 0);
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new Failure("malformed", response.status);
    return parsed.data;
  }
  const record = typeof body === "object" && body !== null ? body : {};
  const error = "error" in record ? record.error : undefined;
  const message = "message" in record ? record.message : undefined;
  throw new Failure(
    typeof error === "string" ? error : "unknown",
    response.status,
    typeof message === "string" ? message : "",
    body,
  );
}

async function answer<T>(operation: Promise<T>): Promise<Answer<T>> {
  try {
    return { ok: true, value: await operation };
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return { ok: false, error };
  }
}

/**
 * What the panel reads of the head: its revision, and for an instance the base revision it serves,
 * which moves while the instance's own revision stays put.
 */
const Head = ArtifactRevision.pick({ revision: true }).extend({
  baseState: BaseState.pick({ serving: true }).optional(),
});
export type Head = { readonly revision: number; readonly serving?: number };

const unread: Schema<unknown> = { safeParse: (data) => ({ success: true, data }) };

export function api(artifact: string, csrfToken: string | undefined) {
  const base = `/api/artifacts/${encodeURIComponent(artifact)}`;
  // Scope private results to this artifact document. Concurrent requests for the same page
  // share a read; even the same cursor must hit the host again once that read has settled.
  // An offline write must fail back to the draft, never queue itself for an unattended retry.
  const client = new QueryClient({
    defaultOptions: {
      queries: { staleTime: 0, gcTime: 0, retry: false, networkMode: "always" },
      mutations: { gcTime: 0, retry: false, networkMode: "always" },
    },
  });
  const feedKey = [base, "comments"] as const;
  const operationsPath = `${base}/operations`;

  // The host navigates out of an artifact by replacing the entire document. Both the
  // observer and its focus/reconnect subscription have that document's lifetime.
  function watchComments(cursor: () => number, receive: (result: Answer<CommentList>) => void) {
    const changes = new QueryObserver<CommentList, Failure>(client, {
      queryKey: feedKey,
      refetchOnReconnect: true,
      queryFn: async ({ signal }) => {
        let after = cursor();
        const comments: Comment[] = [];
        for (;;) {
          const page = await call(`${base}/comments?after=${after}&limit=100`, CommentList, {
            signal,
          });
          comments.push(...page.comments);
          after = page.next;
          if (page.comments.length < 100) return { comments, next: after };
        }
      },
    });
    client.mount();
    changes.subscribe((result) => {
      if (result.fetchStatus !== "idle") return;
      if (result.isSuccess) receive({ ok: true, value: result.data });
      else if (result.isError) receive({ ok: false, error: result.error });
    });
  }

  const send = (method: "POST" | "PUT", body: unknown): RequestInit => ({
    method,
    headers: {
      "Content-Type": "application/json",
      ...(csrfToken === undefined ? {} : { "X-Bricole-CSRF": csrfToken }),
    },
    body: JSON.stringify(body),
  });
  const write = (
    path: string,
    method: "POST" | "PUT",
    request: CommentRequest | ResolutionRequest,
  ) =>
    answer(
      client
        .getMutationCache()
        .build(client, {
          mutationKey: [method, path],
          mutationFn: (body: typeof request) => call(path, Comment, send(method, body)),
          onSuccess: () => {
            // A write receipt cannot advance the change cursor past someone else's comment.
            void client.invalidateQueries({ queryKey: feedKey });
          },
        })
        .execute(request),
    );
  return {
    // Called for what discovery does first: it moves an instance to the base revision it should
    // serve. The answer is not read, so it is not checked.
    discover: () =>
      answer(
        client.fetchQuery({
          queryKey: [operationsPath],
          queryFn: () => call(operationsPath, unread),
        }),
      ),
    head: (): Promise<Answer<Head>> =>
      answer(
        client.fetchQuery({
          queryKey: [base],
          queryFn: async () => {
            const { revision, baseState } = await call(base, Head);
            return baseState?.serving === undefined
              ? { revision }
              : { revision, serving: baseState.serving };
          },
        }),
      ),
    watchComments,
    /** Who has the artifact open now; never cached, since the next read is the point. */
    presence: () => answer(call(`${base}/presence`, PresentList)),
    comment: (request: CommentRequest) => write(`${base}/comments`, "POST", request),
    resolve: (id: CommentId, request: ResolutionRequest) =>
      write(`${base}/comments/${encodeURIComponent(id)}/resolution`, "PUT", request),
    // Never retried or queued: a refused or lost write goes back to the card, which keeps the text.
    setProperty: (key: string, change: PropertyChange) => {
      const { path, init } = propertyRequest(artifact, key, change, csrfToken);
      return answer(call(path, propertiesAnswer, init));
    },
  };
}

export type Api = ReturnType<typeof api>;

/**
 * `set_artifact_property` as the card sends it: a PATCH of the values to add and remove on one key, with
 * the page's CSRF token, since the session's cookie alone may not change anything.
 */
export function propertyRequest(
  artifact: string,
  key: string,
  change: PropertyChange,
  csrfToken: string | undefined,
): { readonly path: string; readonly init: RequestInit } {
  return {
    path: `/api/artifacts/${encodeURIComponent(artifact)}/properties/${encodeURIComponent(key)}`,
    init: {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(csrfToken === undefined ? {} : { "X-Bricole-CSRF": csrfToken }),
      },
      body: JSON.stringify(change),
    },
  };
}

/** The artifact's values per key after a write. */
export type PropertyValues = ArtifactProperties;

// set_artifact_property answers `{ properties }`, the artifact's values for every key.
const propertiesAnswer: Schema<{ properties: ArtifactProperties }> = {
  safeParse(value) {
    const held = typeof value === "object" && value !== null && "properties" in value;
    const parsed = ArtifactProperties.safeParse(held ? value.properties : undefined);
    return parsed.success
      ? { success: true, data: { properties: parsed.data } }
      : { success: false };
  },
};
/** One artifact a page may name in a relayed call, as artifacts.result carries it. */
export type RelayedArtifact = {
  readonly id: ArtifactId;
  readonly title: string;
  readonly preview?: string;
};

/** One page of a relation's listing, narrowed by the page's filters, each its own `property=`. */
export function listingPath(
  relation: Relation,
  property: readonly string[],
  cursor: string | null,
): string {
  const query = new URLSearchParams({ relation, limit: "100" });
  for (const filter of property) query.append("property", filter);
  if (cursor !== null) query.set("cursor", cursor);
  return `/api/artifacts?${query}`;
}

/** The most pages of each relation's listing the relay reads for one artifacts.list. */
const listingPages = 10;

/**
 * The calls the shell relays for the page of `artifact`, with this browser's session:
 * another artifact's tool, named as relayed from this one, and the viewer's listing.
 */
export function relayApi(artifact: string, csrfToken: string | undefined) {
  const relayed = {
    [fromArtifactHeader]: artifact,
    ...(csrfToken === undefined ? {} : { "X-Bricole-CSRF": csrfToken }),
  };
  const relation = async (
    name: Relation,
    property: readonly string[],
  ): Promise<RelayedArtifact[]> => {
    const found: RelayedArtifact[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < listingPages; page++) {
      // The page's token binds the read to the session that opened this page.
      const listed: ArtifactList = await call(listingPath(name, property, cursor), ArtifactList, {
        headers: relayed,
      });
      // The host leaves this artifact out and keeps to what the viewer allowed.
      for (const { id, title, preview } of listed.artifacts)
        found.push({
          id,
          title,
          // Absolute, since the page that asked is on the artifact's own origin.
          ...(preview === undefined ? {} : { preview: new URL(preview, location.origin).href }),
        });
      cursor = listed.nextCursor;
      if (cursor === null) break;
    }
    return found;
  };
  return {
    callTool: (target: string, name: string, args: Readonly<Record<string, unknown>>) =>
      answer(
        call(
          `/api/artifacts/${encodeURIComponent(target)}/tools/${encodeURIComponent(name)}`,
          ToolCalled,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", ...relayed },
            body: JSON.stringify(args),
          },
        ),
      ),
    /** The viewer's listing as the host lets this page see it, narrowed by `property`. */
    listArtifacts: (property: readonly string[] = []) =>
      answer(
        Promise.all([relation("owned", property), relation("shared", property)]).then(
          ([owned, shared]) => [...owned, ...shared],
        ),
      ),
  };
}

export type RelayApi = ReturnType<typeof relayApi>;
