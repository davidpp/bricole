// The example view: a list the viewer can add to and tick, live across tabs, with a comment button
// on each row. It shows each platform primitive once; SKILL.md, "Replace the example", says what to
// delete to start from a blank page.
import type { BrowserBricole, Member } from "@bricole/sdk/browser";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import { MessageSquareIcon, RefreshCwIcon } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Button, buttonVariants } from "./components/ui/button.tsx";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "./components/ui/card.tsx";
import { Checkbox } from "./components/ui/checkbox.tsx";
import { Input } from "./components/ui/input.tsx";
import { api } from "./api";
import type { Show } from "./search";
import type { channel, Page, Todo, VisitorPage, VisitorTodo } from "./todos";

const route = getRouteApi("/");

/** What a read answers: a member's todos, or a share link's visitor's, which name nobody. */
type Shown = Todo | VisitorTodo;

/** Every todo, following nextCursor to the last page. */
export const todosQuery = queryOptions({
  queryKey: ["todos"],
  queryFn: async () => {
    const all: Shown[] = [];
    let cursor: string | undefined;
    do {
      const query = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
      const page = await api<Page | VisitorPage>(`api/todos${query}`);
      all.push(...page.todos);
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return all;
  },
});

const peopleQuery = (bricole: BrowserBricole) =>
  queryOptions({ queryKey: ["people"], queryFn: () => bricole.people.list() });

/** A key in the platform's EntityKey form: a slug of the title and a random suffix, no `_`. */
function keyFor(title: string): string {
  const slug = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const suffix = crypto.getRandomValues(new Uint32Array(1))[0]?.toString(36) ?? "0";
  return `${slug === "" ? "todo" : slug}-${suffix}`;
}

const views: { show: Show; label: string }[] = [
  { show: "all", label: "All" },
  { show: "open", label: "Open" },
  { show: "done", label: "Done" },
];

export function TodosPage() {
  const { bricole } = route.useRouteContext();
  const { show = "all" } = route.useSearch();
  const { viewer, artifact, live, comments } = bricole;
  const mayWrite = viewer.can("data.write");
  const mayComment = viewer.can("comments.write");

  const queryClient = useQueryClient();
  const todos = useQuery(todosQuery);
  const people = useQuery(peopleQuery(bricole));
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [published, setPublished] = useState(false);

  // The todos channel is subscribed in main.tsx, before the first read; this one only shows a banner.
  useEffect(
    () =>
      live?.subscribe("bricole", (event) => {
        if (typeof event === "object" && event !== null && !Array.isArray(event))
          if (event["type"] === "published") setPublished(true);
      }),
    [live],
  );

  const refreshed = () => queryClient.invalidateQueries({ queryKey: todosQuery.queryKey });
  const failed = (error: Error) => setStatus({ text: error.message, error: true });

  const add = useMutation({
    mutationFn: (title: string) =>
      api("api/todos", {
        method: "POST",
        body: JSON.stringify({ todos: [{ key: keyFor(title), title }] }),
      }),
    onSuccess: (_, title) => {
      setStatus({ text: `Added: ${title}.` });
      return refreshed();
    },
    onError: failed,
  });

  const tick = useMutation({
    mutationFn: ({ todo, done }: { todo: Shown; done: boolean }) =>
      api(`api/todos/${todo.key}/tick`, { method: "POST", body: JSON.stringify({ done }) }),
    onSuccess: (_, { todo, done }) => {
      setStatus({ text: done ? `Done: ${todo.title}.` : `Open again: ${todo.title}.` });
      return refreshed();
    },
    onError: failed,
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const title = String(new FormData(form).get("title") ?? "").trim();
    if (title === "") return;
    add.mutate(title, { onSuccess: () => form.reset() });
  }

  // Server code has no people list, so the page names act_ IDs from people.list(). Only a member's
  // read carries them, so only a member's page names anyone.
  const self = viewer.kind === "anonymous" ? undefined : viewer.id;
  const name = (id: string) =>
    id === self
      ? "you"
      : people.data === undefined
        ? "…"
        : (people.data.find((member: Member) => member.id === id)?.label ??
          "someone no longer shared");

  const all = todos.data ?? [];
  const open = all.filter((todo) => !todo.done).length;
  const shown = all.filter((todo) => show === "all" || todo.done === (show === "done"));

  return (
    <main className="mx-auto flex min-h-svh max-w-xl flex-col gap-6 px-4 py-8 sm:py-12">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">{artifact.title}</h1>
        <p className="text-sm text-muted-foreground">
          {mayWrite
            ? "You can add todos and tick them."
            : viewer.kind === "anonymous"
              ? "You're viewing this list from a shared link."
              : "You can see the todos. Adding and ticking them needs Contributor access."}
        </p>
      </header>

      {published && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-lg border bg-muted/50 px-3 py-2 text-sm"
        >
          A newer version of this app is published.
          <Button variant="outline" size="sm" onClick={() => location.reload()}>
            <RefreshCwIcon data-icon="inline-start" />
            Reload
          </Button>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Todos</CardTitle>
          <CardDescription className="tabular-nums">
            {todos.isSuccess ? `${open} open, ${all.length - open} done` : " "}
          </CardDescription>
          <CardAction>
            <nav aria-label="Show" className="flex gap-1">
              {views.map((view) => (
                <Link
                  key={view.show}
                  to="/"
                  search={view.show === "all" ? {} : { show: view.show }}
                  aria-current={view.show === show ? "page" : undefined}
                  className={buttonVariants({
                    variant: view.show === show ? "secondary" : "ghost",
                    size: "sm",
                  })}
                >
                  {view.label}
                </Link>
              ))}
            </nav>
          </CardAction>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          {mayWrite && (
            <form onSubmit={submit} className="flex gap-2">
              <Input
                name="title"
                required
                maxLength={200}
                autoComplete="off"
                placeholder="Add a todo"
                aria-label="New todo"
              />
              <Button type="submit" disabled={add.isPending}>
                Add
              </Button>
            </form>
          )}

          {todos.isPending ? (
            <p className="py-6 text-center text-muted-foreground">Loading todos…</p>
          ) : todos.isError ? (
            <div className="flex flex-col items-center gap-2 py-6 text-center" role="alert">
              <p className="text-destructive">{todos.error.message}</p>
              <Button variant="outline" size="sm" onClick={() => void todos.refetch()}>
                Try again
              </Button>
            </div>
          ) : shown.length === 0 ? (
            <p className="py-6 text-center text-muted-foreground">
              {all.length === 0
                ? mayWrite
                  ? "No todos yet. Add the first one above."
                  : "No todos yet."
                : show === "done"
                  ? "Nothing is done yet."
                  : "Everything is done."}
            </p>
          ) : (
            <ul className="-my-1 divide-y">
              {shown.map((todo) => (
                <li
                  key={todo.key}
                  data-bricole-entity={todo.key}
                  data-bricole-label={todo.title}
                  className="flex items-center gap-3 py-2.5"
                >
                  {/* The title stays outside a <label>, so selecting it to comment never ticks. */}
                  <Checkbox
                    className="mt-0.5 self-start"
                    aria-label={`Done: ${todo.title}`}
                    checked={todo.done}
                    disabled={!mayWrite || tick.isPending}
                    onCheckedChange={(done) => tick.mutate({ todo, done })}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span
                      className={
                        todo.done ? "break-words text-muted-foreground line-through" : "break-words"
                      }
                    >
                      {todo.title}
                    </span>
                    {/* A share link's visitor is sent nobody's ID, so there is no one to name. */}
                    {"createdBy" in todo && (
                      <span className="text-xs text-muted-foreground">
                        {todo.done && typeof todo.doneBy === "string"
                          ? `Done by ${name(todo.doneBy)}`
                          : `Added by ${name(todo.createdBy)}`}
                      </span>
                    )}
                  </div>
                  {mayComment && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Comment on ${todo.title}`}
                      onClick={() =>
                        comments.propose({
                          path: "/",
                          part: { entity: todo.key },
                          label: todo.title,
                        })
                      }
                    >
                      <MessageSquareIcon />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <p
        aria-live="polite"
        className={status?.error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
      >
        {status?.text}
      </p>
    </main>
  );
}

/**
 * What the router renders and main.tsx wires up: the view, the live channel whose notices refetch
 * its query, and the query a revealed comment waits for.
 */
export const view = {
  component: TodosPage,
  // The server's channel, by type only: importing src/todos.ts here would bundle Drizzle into the
  // page, and the type makes a different name fail to typecheck.
  channel: "todos" satisfies typeof channel,
  query: todosQuery,
};
