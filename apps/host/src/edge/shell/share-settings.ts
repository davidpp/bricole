import { errorRegistry, parseArtifactId, type ArtifactId, type ShareLink } from "@bricole/protocol";
import { Hono, type Context } from "hono";
import { limitsOf } from "../../domain/limits";
import { maxLinkAhead, maxLinkMs } from "../../domain/share-link";
import type { HostEnv } from "../env";
import { authenticate, type Authenticated } from "../identity/authenticate";
import { csrfRefusal } from "../identity/csrf";
import { formFields, readBounded } from "../oauth/bounded-body";
import { getShareLink, resetShareLink, setShareLink } from "../operations/share-link";
import { setWorkspaceAccess } from "../operations/workspace-access";
import { shellHeaders } from "./artifact";
import { isAdmin } from "./layout";
import { renderNotFoundPage, renderNotice } from "./notices";
import { readShareForm, readWorkspaceForm, type ShareForm } from "./share";
import { escapeHtml } from "./ui/html";

// The Share card's forms: session-only host routes that call the sharing operations, as the website
// settings page calls the website's.

export const shareLinkSettings = new Hono<HostEnv>();

/** A form this browser's own session posted from the card, and how to answer it. */
type Posted = {
  readonly auth: Authenticated;
  readonly id: ArtifactId;
  readonly fields: { get(name: string): unknown };
  readonly problem: (message: string, status: number) => Response | Promise<Response>;
  readonly back: string;
};

/**
 * Reads a form of the Share card, or answers why not. A browser session only, with its CSRF token
 * and the host's own Origin; the operation the form then calls holds the gate.
 */
async function posted(c: Context<HostEnv>): Promise<Posted | Response> {
  const auth = await authenticate(c);
  if (!auth) return c.redirect(`/auth/sign-in?next=${encodeURIComponent(c.req.path)}`, 303);
  if (auth.presented !== "session")
    return c.text("Use the sharing API with an agent credential.", 403);
  const actorLabel = auth.actor.label;
  const admin = isAdmin(auth.actor);
  const id = parseArtifactId(c.req.param("artifactId") ?? "");
  if (!id.ok) return c.html(renderNotFoundPage({ actorLabel, admin }), 404, shellHeaders);
  const back = `/a/${id.value}#access`;
  const problem = (message: string, status: number) =>
    c.html(
      renderNotice({
        title: "Sharing wasn’t changed",
        body: [escapeHtml(message)],
        action: { href: back, label: "Back to sharing" },
        actorLabel,
        admin,
      }),
      status as 400,
      shellHeaders,
    );
  const read = await readBounded(c.req.raw, 4096);
  const fields = read.ok ? await formFields(c.req.raw, read.value) : undefined;
  const csrf = fields?.get("csrf");
  if (fields === undefined || typeof csrf !== "string" || (await csrfRefusal(c, csrf)))
    return problem("Reload the page and try again.", 403);
  return { auth, id: id.value, fields, problem, back };
}

shareLinkSettings.post("/a/:artifactId/link", async (c) => {
  const post = await posted(c);
  if (post instanceof Response) return post;
  const form = readShareForm(post.fields, maxLinkMs(limitsOf(c.env).lifetimes));
  if (!form.ok) return post.problem(form.message, 400);
  const changed = await applyShareForm(c.env, post.auth, new URL(c.req.url), post.id, form.value);
  if (changed !== undefined) return post.problem(changed.message, changed.status);
  return c.redirect(post.back, 303);
});

shareLinkSettings.post("/a/:artifactId/workspace-access", async (c) => {
  const post = await posted(c);
  if (post instanceof Response) return post;
  const role = readWorkspaceForm(post.fields);
  const invalid = "Choose what everyone in this workspace can do.";
  if (role === undefined) return post.problem(invalid, 400);
  const set = await setWorkspaceAccess({
    env: c.env,
    auth: post.auth,
    url: new URL(c.req.url),
    input: { path: { artifact: post.id }, query: undefined, expected: undefined, body: { role } },
  });
  if (set.ok) return c.redirect(post.back, 303);
  const { message, status } = refused(set, invalid);
  return post.problem(message, status);
});

type Refused = { ok: false; error: { error: keyof typeof errorRegistry } };

/** What the card says for each refusal the share-link operations answer. */
const refusalCopy: Partial<Record<keyof typeof errorRegistry, string>> = {
  unauthenticated: "Sign in again, then change sharing.",
  insufficient_scope: "Only an owner can change who can open this.",
  forbidden: "Only an owner can change who can open this.",
  "not-found": "This page isn’t available to you any more.",
  csrf: "Reload the page and try again.",
};

const notNow = "Sharing couldn’t be changed just now. Try again in a moment.";

/**
 * A refused operation as the card says it, by its code, never the operation's own sentence, which
 * is written for an agent and names fields such as `expiresAt`. `invalid` is the card's sentence
 * for the one invalid request this call can make from the form.
 */
const refused = (answer: Refused, invalid: string) => ({
  message:
    answer.error.error === "invalid-request"
      ? invalid
      : (refusalCopy[answer.error.error] ?? notNow),
  status: errorRegistry[answer.error.error].status,
});

const expiryCopy = (env: Env) =>
  `Choose an expiry date from today to ${maxLinkAhead(limitsOf(env).lifetimes)} from now.`;

/** Runs the form's change as operations; a refusal comes back as its sentence and status. */
async function applyShareForm(
  env: Env,
  auth: Authenticated,
  url: URL,
  artifact: ArtifactId,
  form: ShareForm,
): Promise<{ message: string; status: number } | undefined> {
  const call = { env, auth, url } as const;
  const input = { path: { artifact }, query: undefined, expected: undefined } as const;
  if (form.intent === "reset") {
    const reset = await resetShareLink({ ...call, input: { ...input, body: undefined } });
    return reset.ok ? undefined : refused(reset, "Turn the link on before making a new one.");
  }
  if (form.access === "private") {
    const off = await setShareLink({ ...call, input: { ...input, body: { enabled: false } } });
    return off.ok ? undefined : refused(off, "Reload the page and try again.");
  }
  // On, with its expiry and password in one change, keeping the secret of a link already on: the
  // link never opens without the password it was saved with. "Anyone with the link" clears it, and
  // "Password protected" with the field left empty keeps the link's own, refused in that same change
  // if it has none.
  const password = form.access === "link" ? null : form.password;
  const keep = form.access === "password" && password === undefined;
  const on = await setShareLink({
    ...call,
    input: {
      ...input,
      body: {
        enabled: true,
        expiresAt: form.expiresAt,
        ...(password === undefined ? {} : { password }),
        ...(keep ? { requirePassword: true } : {}),
      },
    },
  });
  if (on.ok) return undefined;
  // The form checked the expiry against the operation's own ceiling, so with the password left
  // empty an invalid request is the operation's first check: the link has no password to keep.
  return refused(
    on,
    keep ? "Type a password of at least 8 characters, or choose Generate." : expiryCopy(env),
  );
}

/** The link's state for the card, read with the owner's grant; undefined when it can't be read. */
export async function shareLinkOf(
  env: Env,
  auth: Authenticated,
  url: URL,
  artifact: ArtifactId,
): Promise<ShareLink | undefined> {
  try {
    const found = await getShareLink({
      env,
      auth,
      url,
      input: { path: { artifact }, query: undefined, expected: undefined, body: undefined },
    });
    return found.ok ? found.json : undefined;
  } catch {
    // A fixed reason and the id, never the exception.
    console.error("artifact page: share link unavailable", { artifact, reason: "object" });
    return undefined;
  }
}
