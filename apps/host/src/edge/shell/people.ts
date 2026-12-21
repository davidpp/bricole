import { maxEmailChars, maxLabelChars } from "@bricole/protocol/constants";
import css from "./people.css" with { type: "text" };
import { icons } from "./ui/icons";
import { callout, calloutCss } from "./ui/callout";
import { panel, panelActions, panelBody, panelCss, panelFoot, panelHint } from "./ui/panel";
import { actorKind, avatar, personCell, personYou } from "./ui/avatar";
import { radioCards, renderListingFilter, textField } from "./ui/field";
import { listCard, listHead, listRow, muted, rowLink } from "./ui/list-card";
import { escapeHtml } from "./ui/html";
import { linkButton, uiButton, uiButtonAwaitingUpgrade } from "./ui/button";
import {
  ActorId,
  AdmissionMode,
  ConnectionId,
  HostRole,
  TokenId,
  type ActorKind,
  type Admission,
  type HostAdmission,
  type ActorListing,
  type AgentTokenListing,
  type AnswerOf,
  type ConnectionListing,
  type DefinitionOf,
  type NamedActor,
  type OperationName,
} from "@bricole/protocol";
import { Hono, type Context } from "hono";
import type { HostEnv } from "../env";
import { authenticate, type Authenticated } from "../identity/authenticate";
import { csrfRefusal, csrfToken } from "../identity/csrf";
import { signInProvider } from "../identity/provider";
import { directory } from "../identity/store";
import { clientName } from "../oauth/clients";
import { formFields, readBounded } from "../oauth/bounded-body";
import { resourceOf } from "../oauth/resources";
import { invoke, type RawInput } from "../operations";
import { shellAssets, type ShellAssets } from "./assets";
import { day } from "./home";
import { adminDocument } from "./admin-switch";
import { initialOf, isAdmin } from "./layout";
import { renderErrorPage, renderNotFoundPage } from "./notices";
import { copyable, copyableCss, partIcons, partsCss } from "./page-parts";

// People: a host admin's page of every actor, their host role, tokens and connections. It is one
// more caller of the host operations: each route calls the operation's handler as the session's
// actor, so the host gate decides, and a refusal of the gate reads as a page that does not exist.
// Every form is a plain POST answered by a 303 back to the person, except issuing a token, whose
// answer is the one page that shows it.

export const peoplePages = new Hono<HostEnv>();

// Every answer under /people, raw text and redirects included: never cached, never framed.
for (const path of ["/people", "/people/*"])
  peoplePages.use(path, async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "private, no-store");
    c.res.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    c.res.headers.set("X-Frame-Options", "DENY");
  });

// ---------------------------------------------------------------------------------------------
// Routes

peoplePages.get("/people", async (c) => {
  const admitted = await admit(c);
  if (admitted instanceof Response) return admitted;
  if (admitted.actors === "unavailable")
    return c.html(renderPeopleUnavailable(admitted.auth.actor.label), 503);
  const { auth, actors } = admitted;
  const [named, admission] = await Promise.all([
    (async () => {
      try {
        return await directory(c.env).named(actors.map((actor) => actor.id));
      } catch {
        return "unavailable" as const;
      }
    })(),
    emailSignIn(c) ? run(c, auth, "getAdmission", {}) : undefined,
  ]);
  if (named === "unavailable") {
    console.error("people page: names unavailable", { reason: "directory" });
    return c.html(renderPeopleUnavailable(auth.actor.label), 503);
  }
  const refusal = admission === undefined ? undefined : readRefusal(admission);
  if (refusal !== undefined) return refusal === "signed-out" ? signedOut(c) : notFound(c, auth);
  return c.html(
    renderPeoplePage({
      viewer: auth.actor.id,
      actorLabel: auth.actor.label,
      csrf: (await csrfToken(c)) ?? "",
      actors,
      kinds: kindsOf(named),
      ...(admission === undefined
        ? {}
        : {
            admission: {
              state: admission !== "unavailable" && admission.ok ? admission.json : "unavailable",
              origin: new URL(c.req.url).origin,
            },
          }),
      flash: listFlash(new URL(c.req.url).searchParams),
      assets: await peopleAssets(c),
    }),
  );
});

peoplePages.post("/people", async (c) => {
  const admitted = await admitWrite(c, "/people");
  if (admitted instanceof Response) return admitted;
  const { auth, form } = admitted;
  const answer = await run(c, auth, "createActor", {
    body: { label: form.get("label"), hostRole: form.get("hostRole") },
  });
  if (answer === "unavailable") return back(c, "/people", { error: "unavailable" });
  if (answer.ok)
    return c.redirect(
      `/people/${answer.json.actor.id}?${new URLSearchParams({ done: "created" })}`,
      303,
    );
  if (answer.error.error === "invalid-request") return back(c, "/people", { error: "label" });
  return refused(c, auth, answer.error.error, "/people", "unavailable");
});

// Who may sign in by email. Registered before /people/:actor, whose routes would otherwise be asked
// first; "admission" is no actor ID either way. Each route is the not-found page unless the host
// signs in by email, since under Access or OIDC the identity provider decides.

const signIn = "/people";

peoplePages.post("/people/admission", async (c) => {
  const admitted = await admitAdmissionWrite(c);
  if (admitted instanceof Response) return admitted;
  const { auth, form } = admitted;
  const answer = await run(c, auth, "admitEmail", { body: { entry: form.get("entry") } });
  if (answer === "unavailable") return back(c, signIn, { error: "unavailable" }, "sign-in");
  if (answer.ok) {
    const done =
      answer.status === 200
        ? "already-admitted"
        : answer.json.entry.entry.startsWith("@")
          ? "domain-admitted"
          : "admitted";
    return back(c, signIn, { done }, "sign-in");
  }
  if (answer.error.error === "invalid-request")
    return back(c, signIn, { error: "entry" }, "sign-in");
  return refused(c, auth, answer.error.error, signIn, "unavailable", "sign-in");
});

peoplePages.post("/people/admission/remove", async (c) => {
  const admitted = await admitAdmissionWrite(c);
  if (admitted instanceof Response) return admitted;
  const { auth, form } = admitted;
  const answer = await run(c, auth, "removeAdmission", {
    path: { entry: form.get("entry") ?? "" },
  });
  if (answer === "unavailable") return back(c, signIn, { error: "unavailable" }, "sign-in");
  if (answer.ok) return back(c, signIn, { done: "admission-removed" }, "sign-in");
  // Only a form altered by hand sends an entry that is not one: either way it is not listed.
  if (answer.error.error === "not-found" || answer.error.error === "invalid-request")
    return back(c, signIn, { error: "entry-gone" }, "sign-in");
  return refused(c, auth, answer.error.error, signIn, "unavailable", "sign-in");
});

peoplePages.post("/people/admission/mode", async (c) => {
  const admitted = await admitAdmissionWrite(c);
  if (admitted instanceof Response) return admitted;
  const { auth, form } = admitted;
  const mode = AdmissionMode.safeParse(form.get("mode"));
  if (!mode.success) return c.text("Choose invite only or open.", 400);
  if (mode.data === "open" && form.get("confirm") !== "1")
    return c.redirect("/people/admission/open", 303);
  const answer = await run(c, auth, "setAdmissionMode", { body: { mode: mode.data } });
  if (answer === "unavailable") return back(c, signIn, { error: "unavailable" }, "sign-in");
  if (answer.ok)
    return back(c, signIn, { done: mode.data === "open" ? "opened" : "invite-only" }, "sign-in");
  return refused(c, auth, answer.error.error, signIn, "unavailable", "sign-in");
});

peoplePages.get("/people/admission/open", async (c) => {
  const admitted = await admit(c);
  if (admitted instanceof Response) return admitted;
  const { auth } = admitted;
  if (!emailSignIn(c)) return notFound(c, auth);
  const read = await run(c, auth, "getAdmission", {});
  const refusal = readRefusal(read);
  if (refusal !== undefined) return refusal === "signed-out" ? signedOut(c) : notFound(c, auth);
  if (read === "unavailable" || !read.ok)
    return c.html(renderErrorPage({ actorLabel: auth.actor.label, admin: true }), 503);
  if (read.json.mode === "open") return c.redirect("/people#sign-in", 303);
  return c.html(
    renderConfirmOpen({
      actorLabel: auth.actor.label,
      csrf: (await csrfToken(c)) ?? "",
      assets: await peopleAssets(c),
    }),
  );
});

peoplePages.get("/people/:actor", async (c) => {
  const found = await admitTarget(c);
  if (found instanceof Response) return found;
  return personPage(c, found);
});

peoplePages.post("/people/:actor/role", async (c) => {
  const found = await admitTargetWrite(c);
  if (found instanceof Response) return found;
  const { auth, target, form, person } = found;
  const role = HostRole.safeParse(form.get("role"));
  if (!role.success) return c.text("Choose Member, Creator or Admin.", 400);
  const self = target.id === auth.actor.id;
  if (self && target.hostRole === "admin" && role.data !== "admin" && form.get("confirm") !== "1")
    return c.redirect(`${person}/role?${new URLSearchParams({ to: role.data })}`, 303);
  const answer = await run(c, auth, "setHostRole", {
    path: { actor: target.id },
    body: { role: role.data },
  });
  if (answer === "unavailable") return back(c, person, { error: "unavailable" });
  if (answer.ok) {
    if (self && role.data !== "admin") return c.redirect("/", 303);
    return back(c, person, { done: "role" });
  }
  return refused(c, auth, answer.error.error, person, "last-admin");
});

peoplePages.get("/people/:actor/role", async (c) => {
  const found = await admitTarget(c);
  if (found instanceof Response) return found;
  const { auth, target } = found;
  const to = c.req.query("to");
  if (
    target.id !== auth.actor.id ||
    target.hostRole !== "admin" ||
    (to !== "member" && to !== "creator")
  )
    return notFound(c, auth);
  return c.html(
    renderConfirmSelfDemote({
      actorLabel: auth.actor.label,
      actor: target.id,
      csrf: (await csrfToken(c)) ?? "",
      to,
      assets: await peopleAssets(c),
    }),
  );
});

peoplePages.post("/people/:actor/tokens", async (c) => {
  const found = await admitTargetWrite(c);
  if (found instanceof Response) return found;
  const { auth, target, person } = found;
  const answer = await run(c, auth, "issueToken", { path: { actor: target.id } });
  if (answer === "unavailable") return back(c, person, { error: "unavailable" });
  if (!answer.ok) {
    if (answer.error.error === "not-found") return notFound(c, auth);
    return refused(c, auth, answer.error.error, person, "disabled");
  }
  const response = await receiptPage(c, found, {
    token: answer.json.token,
    tokenId: answer.json.tokenId,
  });
  // The receipt holds no form: with no-referrer a form's POST would carry Origin: null, which the
  // CSRF check refuses. Everything to do next is behind "I’ve stored it", a plain GET.
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
});

peoplePages.post("/people/:actor/tokens/:token/revoke", async (c) => {
  const token = TokenId.safeParse(c.req.param("token"));
  const found = await admitTargetWrite(c, token.success);
  if (found instanceof Response) return found;
  const { auth, target, person } = found;
  if (!token.success) return notFound(c, auth);
  const answer = await run(c, auth, "revokeToken", {
    path: { actor: target.id, token: token.data },
  });
  if (answer === "unavailable") return back(c, person, { error: "unavailable" });
  if (answer.ok) return back(c, person, { done: "token-revoked" });
  if (answer.error.error === "not-found") return back(c, person, { error: "gone" });
  return refused(c, auth, answer.error.error, person, "unavailable");
});

peoplePages.post("/people/:actor/connections/:connection/revoke", async (c) => {
  const connection = ConnectionId.safeParse(c.req.param("connection"));
  const found = await admitTargetWrite(c, connection.success);
  if (found instanceof Response) return found;
  const { auth, target, person } = found;
  if (!connection.success) return notFound(c, auth);
  const answer = await run(c, auth, "revokeConnection", {
    path: { actor: target.id, connection: connection.data },
  });
  if (answer === "unavailable") return back(c, person, { error: "unavailable" });
  // Revoking a connection already revoked answers its record, so it reads as done.
  if (answer.ok) return back(c, person, { done: "connection-revoked" });
  if (answer.error.error === "not-found") return back(c, person, { error: "gone" });
  return refused(c, auth, answer.error.error, person, "unavailable");
});

peoplePages.get("/people/:actor/connections/revoke", async (c) => {
  const found = await admitTarget(c);
  if (found instanceof Response) return found;
  const { auth, target, person } = found;
  const listed = await run(c, auth, "listConnections", { path: { actor: target.id } });
  if (listed === "unavailable")
    return c.html(
      renderPersonUnavailable({
        actorLabel: auth.actor.label,
        target,
        text: "Their connections couldn’t load, so nothing can be revoked yet. Reload the page in a moment; nothing was changed.",
        assets: await peopleAssets(c),
      }),
      503,
    );
  if (!listed.ok) return refused(c, auth, listed.error.error, person, "unavailable");
  const live = listed.json.connections.filter((connection) => connection.revokedAt === null);
  if (live.length === 0) return c.redirect(person, 303);
  const cliClient = await directory(c.env).cliClient();
  return c.html(
    renderConfirmRevokeAll({
      actorLabel: auth.actor.label,
      target,
      csrf: (await csrfToken(c)) ?? "",
      apps: live.map((connection) => appLabel(connection, cliClient)),
      assets: await peopleAssets(c),
    }),
  );
});

peoplePages.post("/people/:actor/connections/revoke", async (c) => {
  const found = await admitTargetWrite(c);
  if (found instanceof Response) return found;
  const { auth, target, person } = found;
  const answer = await run(c, auth, "revokeConnections", { path: { actor: target.id } });
  if (answer === "unavailable") return back(c, person, { error: "unavailable" });
  if (answer.ok)
    return back(c, person, {
      done: "connections-revoked",
      count: String(answer.json.connections.length),
    });
  return refused(c, auth, answer.error.error, person, "unavailable");
});

peoplePages.get("/people/:actor/disable", async (c) => {
  const found = await admitTarget(c);
  if (found instanceof Response) return found;
  const { auth, target, person } = found;
  if (target.disabledAt !== null) return c.redirect(person, 303);
  return c.html(
    renderConfirmDisable({
      actorLabel: auth.actor.label,
      target,
      self: target.id === auth.actor.id,
      csrf: (await csrfToken(c)) ?? "",
      assets: await peopleAssets(c),
    }),
  );
});

peoplePages.post("/people/:actor/disable", async (c) => {
  const found = await admitTargetWrite(c);
  if (found instanceof Response) return found;
  const { auth, target, person } = found;
  const answer = await run(c, auth, "disableActor", { path: { actor: target.id } });
  if (answer === "unavailable") return back(c, person, { error: "unavailable" });
  if (answer.ok) {
    if (target.id === auth.actor.id) return c.redirect("/", 303);
    return back(c, person, {
      done: "disabled",
      connections: String(answer.json.revokedConnections.length),
      tokens: String(answer.json.revokedTokens.length),
    });
  }
  return refused(c, auth, answer.error.error, person, "last-admin");
});

peoplePages.post("/people/:actor/enable", async (c) => {
  const found = await admitTargetWrite(c);
  if (found instanceof Response) return found;
  const { auth, target, person } = found;
  const answer = await run(c, auth, "enableActor", { path: { actor: target.id } });
  if (answer === "unavailable") return back(c, person, { error: "unavailable" });
  if (answer.ok) return back(c, person, { done: "enabled" });
  return refused(c, auth, answer.error.error, person, "unavailable");
});

// ---------------------------------------------------------------------------------------------
// Who may see the page, decided by the host gate

type PeopleContext = Context<HostEnv>;

type Admitted = {
  readonly auth: Authenticated;
  /** Every actor, oldest first, or "unavailable" when the directory did not answer. */
  readonly actors: readonly ActorListing[] | "unavailable";
};

/**
 * The signed-in browser's actor and every actor, when the host gate lets it list them. A bearer
 * credential gets 403 text, no session a sign-in (GET) or 401 text (POST), a session lookup that
 * throws the 503 page, and a refusal of the gate the not-found page, before anything else is read,
 * so a non-admin learns nothing of the route.
 */
async function admit(c: PeopleContext): Promise<Admitted | Response> {
  if (c.req.header("Authorization") !== undefined)
    return c.text("People require a signed-in browser.", 403);
  let auth: Authenticated | undefined;
  try {
    auth = await authenticate(c);
  } catch {
    // Who is asking is unknown, so the answer names neither the viewer nor People.
    console.error("people page: session unavailable", { reason: "directory" });
    return c.html(renderErrorPage({}), 503);
  }
  if (auth === undefined) return signedOut(c);
  const listed = await run(c, auth, "listActors", {});
  if (listed === "unavailable") return { auth, actors: "unavailable" };
  if (listed.ok) return { auth, actors: listed.json.actors };
  if (listed.error.error === "unauthenticated") return signedOut(c);
  if (listed.error.error === "unavailable") return { auth, actors: "unavailable" };
  return notFound(c, auth);
}

function signedOut(c: PeopleContext): Response {
  if (c.req.method === "GET") {
    const url = new URL(c.req.url);
    return c.redirect(`/auth/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`, 303);
  }
  return c.text("Sign in to manage people.", 401);
}

type Target = {
  readonly auth: Authenticated;
  readonly actors: readonly ActorListing[];
  readonly target: ActorListing;
  /** The person's page, where each form returns. */
  readonly person: string;
};

/** The admitted viewer and the actor `:actor` names; a malformed or unlisted ID is not found. */
async function admitTarget(c: PeopleContext, idsValid = true): Promise<Target | Response> {
  const admitted = await admit(c);
  if (admitted instanceof Response) return admitted;
  const { auth, actors } = admitted;
  if (actors === "unavailable") return c.html(renderPeopleUnavailable(auth.actor.label), 503);
  const id = ActorId.safeParse(c.req.param("actor"));
  const target = id.success ? actors.find((actor) => actor.id === id.data) : undefined;
  if (target === undefined || !idsValid) return notFound(c, auth);
  return { auth, actors, target, person: `/people/${target.id}` };
}

type Form = { get(name: string): string | undefined };

/** A POST's form after the gate, the CSRF check first: an expired form changes nothing. */
async function readForm(
  c: PeopleContext,
  back_: string,
  section?: FlashSection,
): Promise<Form | Response> {
  const read = await readBounded(c.req.raw, 4096);
  const fields = read.ok ? await formFields(c.req.raw, read.value) : undefined;
  const csrf = fields?.get("csrf");
  if (typeof csrf !== "string" || (await csrfRefusal(c, csrf)) !== undefined)
    return back(c, back_, { error: "expired" }, section);
  return {
    get: (name) => {
      const value = fields?.get(name);
      return typeof value === "string" ? value : undefined;
    },
  };
}

/**
 * A list-page POST after the gate. `offered` says whether the route exists on this host; when it
 * does not, the answer is not-found before the form is read, so no expired form redirects to it.
 */
async function admitWrite(
  c: PeopleContext,
  back_: string,
  section?: FlashSection,
  offered = true,
): Promise<{ readonly auth: Authenticated; readonly form: Form } | Response> {
  const admitted = await admit(c);
  if (admitted instanceof Response) return admitted;
  if (!offered) return notFound(c, admitted.auth);
  if (admitted.actors === "unavailable")
    return c.html(
      renderErrorPage({
        actorLabel: admitted.auth.actor.label,
        admin: isAdmin(admitted.auth.actor),
      }),
      503,
    );
  const form = await readForm(c, back_, section);
  if (form instanceof Response) return form;
  return { auth: admitted.auth, form };
}

async function admitTargetWrite(
  c: PeopleContext,
  idsValid = true,
): Promise<(Target & { readonly form: Form }) | Response> {
  const found = await admitTarget(c, idsValid);
  if (found instanceof Response) return found;
  const form = await readForm(c, found.person);
  if (form instanceof Response) return form;
  return { ...found, form };
}

/** Whether this host signs people in by email, the only provider whose admission it decides. */
function emailSignIn(c: PeopleContext): boolean {
  return signInProvider(c.env) === "email";
}

/** An admission form's POST: the gate, then not-found on a host that does not sign in by email,
 * before its form or CSRF token is read. */
async function admitAdmissionWrite(
  c: PeopleContext,
): Promise<{ readonly auth: Authenticated; readonly form: Form } | Response> {
  return admitWrite(c, signIn, "sign-in", emailSignIn(c));
}

function notFound(c: PeopleContext, auth: Authenticated): Response {
  return c.html(
    renderNotFoundPage({ actorLabel: auth.actor.label, admin: isAdmin(auth.actor) }),
    404,
  );
}

/**
 * A 303 back to `path` with the flash's keys. A `section` puts the flash there, and the browser
 * scrolls to it, so an admin admitting several addresses stays beside the form.
 */
function back(
  c: PeopleContext,
  path: string,
  query: Record<string, string>,
  section?: FlashSection,
): Response {
  if (section === undefined) return c.redirect(`${path}?${new URLSearchParams(query)}`, 303);
  return c.redirect(`${path}?${new URLSearchParams({ ...query, at: section })}#${section}`, 303);
}

/**
 * A write's refusal. `forbidden` is either this change refused (the last admin, a disabled actor)
 * or the viewer no longer an admin, which the handlers answer alike; listing the actors again tells
 * them apart, and the first reads as `rule`. (Seam: a distinct refusal code would spare the call.)
 */
async function refused(
  c: PeopleContext,
  auth: Authenticated,
  error: string,
  path: string,
  rule: ErrorKey,
  section?: FlashSection,
): Promise<Response> {
  if (error === "unauthenticated") return signedOut(c);
  if (error === "insufficient_scope") return notFound(c, auth);
  if (error === "forbidden") {
    const again = await run(c, auth, "listActors", {});
    switch (
      afterForbidden(again === "unavailable" ? "unavailable" : again.ok ? "admin" : "refused")
    ) {
      case "rule":
        return back(c, path, { error: rule }, section);
      case "not-found":
        return notFound(c, auth);
      case "unavailable":
        return c.html(
          renderErrorPage({ actorLabel: auth.actor.label, admin: isAdmin(auth.actor) }),
          503,
        );
    }
  }
  if (error === "csrf") return back(c, path, { error: "expired" }, section);
  return back(c, path, { error: "unavailable" }, section);
}

/**
 * What a write's `forbidden` means once the actors are listed again: the change's own rule only
 * when the viewer is still an admin; a refused recheck is a viewer who is not one; and a recheck
 * that failed tells neither, so nothing is claimed about the change.
 */
export function afterForbidden(
  recheck: "admin" | "refused" | "unavailable",
): "rule" | "not-found" | "unavailable" {
  if (recheck === "admin") return "rule";
  return recheck === "refused" ? "not-found" : "unavailable";
}

/**
 * How a credential read's answer bears on the page: a refusal of the gate reads as no page, an
 * ended credential as signed out. A read that failed costs only its panel.
 */
export function readRefusal(
  answer:
    | { readonly ok: true }
    | { readonly ok: false; readonly error: { readonly error: string } }
    | "unavailable",
): "not-found" | "signed-out" | undefined {
  if (answer === "unavailable" || answer.ok || answer.error.error === "unavailable")
    return undefined;
  return answer.error.error === "unauthenticated" ? "signed-out" : "not-found";
}

/**
 * Operation `name` as the session's actor, through the same parsing and handler as HTTP and MCP.
 * A directory that throws is "unavailable", logged with a fixed reason: the error may name an actor.
 */
async function run<N extends OperationName>(
  c: PeopleContext,
  auth: Authenticated,
  name: N,
  raw: Partial<Pick<RawInput, "path" | "body">>,
): Promise<AnswerOf<DefinitionOf<N>> | "unavailable"> {
  try {
    const answer = await invoke(
      name,
      {
        env: c.env,
        auth,
        url: new URL(c.req.url),
        waitUntil: (promise) => c.executionCtx.waitUntil(promise),
      },
      { path: raw.path ?? {}, query: {}, body: raw.body, expected: undefined },
    );
    // invoke runs handler `name`, whose answer is this definition's.
    return answer as AnswerOf<DefinitionOf<N>>;
  } catch {
    console.error("people page: operation failed", { operation: name, reason: "directory" });
    return "unavailable";
  }
}

/** The person page, its credentials read as the viewer; each panel fails alone. */
async function personPage(c: PeopleContext, { auth, actors, target }: Target): Promise<Response> {
  const [tokens, connections] = await Promise.all([
    run(c, auth, "listTokens", { path: { actor: target.id } }),
    run(c, auth, "listConnections", { path: { actor: target.id } }),
  ]);
  for (const listed of [tokens, connections]) {
    const refusal = readRefusal(listed);
    if (refusal !== undefined) return refusal === "signed-out" ? signedOut(c) : notFound(c, auth);
  }
  const tokenList = tokens !== "unavailable" && tokens.ok ? tokens.json.tokens : undefined;
  const connectionList =
    connections !== "unavailable" && connections.ok ? connections.json.connections : undefined;
  const revokers = (connectionList ?? []).flatMap((connection) =>
    connection.revokedBy === null ? [] : [connection.revokedBy],
  );
  let named: readonly NamedActor[];
  let cliClient: string | undefined;
  try {
    [named, cliClient] = await Promise.all([
      directory(c.env).named([...new Set([target.id, ...revokers])]),
      directory(c.env).cliClient(),
    ]);
  } catch {
    console.error("person page: names unavailable", { reason: "directory" });
    return c.html(
      renderPersonUnavailable({
        actorLabel: auth.actor.label,
        target,
        text: `${target.label}’s page couldn’t load. Reload the page in a moment; nothing was changed.`,
        assets: await peopleAssets(c),
      }),
      503,
    );
  }
  const labels = new Map(named.map((actor) => [actor.id, actor.label] as const));
  // A revoker the directory does not list would be corrupt state; such a row reads as an admin's.
  for (const actor of actors) if (!labels.has(actor.id)) labels.set(actor.id, actor.label);
  return c.html(
    renderPersonPage({
      temporary: c.env.MANAGED_GOOGLE_HOST === true,
      viewer: auth.actor.id,
      actorLabel: auth.actor.label,
      origin: new URL(c.req.url).origin,
      csrf: (await csrfToken(c)) ?? "",
      target,
      kind: kindsOf(named).get(target.id) ?? "person",
      tokens: tokenList,
      connections: connectionList,
      cliClient,
      labels,
      flash: personFlash(new URL(c.req.url).searchParams, target, auth.actor.id),
      assets: await peopleAssets(c),
    }),
  );
}

/**
 * The one answer that shows a token just issued. The viewer's credential reads are asked again
 * first, so a viewer who stopped being an admin since the issue sees the not-found page instead of
 * the secret; the token stays live and listed, for an admin to revoke. A read that only failed
 * still shows it, since nowhere else ever will.
 */
async function receiptPage(
  c: PeopleContext,
  { auth, target }: Target,
  issued: Issued,
): Promise<Response> {
  const refusal = readRefusal(await run(c, auth, "listTokens", { path: { actor: target.id } }));
  if (refusal !== undefined) return refusal === "signed-out" ? signedOut(c) : notFound(c, auth);
  let named: readonly NamedActor[] = [];
  try {
    named = await directory(c.env).named([target.id]);
  } catch {
    console.error("token receipt: name unavailable", { reason: "directory" });
  }
  return c.html(
    renderTokenReceipt({
      temporary: c.env.MANAGED_GOOGLE_HOST === true,
      actorLabel: auth.actor.label,
      target,
      kind: kindsOf(named).get(target.id) ?? "agent",
      issued,
      assets: await peopleAssets(c),
    }),
  );
}

/**
 * People's shell entry: the listing filter, the Copy button and UI SDK with its agent bridge. Every
 * People page links it, and no other host page does.
 */
function peopleAssets(c: PeopleContext): Promise<ShellAssets | undefined> {
  return shellAssets(c.env, c.req.url, "src/admin/people.ts");
}

function kindsOf(named: readonly NamedActor[]): Map<ActorId, ActorKind> {
  return new Map(named.map((actor) => [actor.id, actor.kind] as const));
}

// ---------------------------------------------------------------------------------------------
// Flashes: only these keys are read, and nothing from the query is echoed

export type ErrorKey = "last-admin" | "disabled" | "gone" | "label" | "expired" | "unavailable";

/** A part of the list page a flash can sit in, rather than under the page head. */
export type FlashSection = "sign-in";

export type Flash = {
  readonly kind: "status" | "alert";
  /** The query value it answers, such as `disabled` for done=disabled. */
  readonly key: string;
  /** Plain text: the page escapes it in the callout and puts it first in the title. */
  readonly text: string;
  /** Where on the list page it shows, when not under the page head. */
  readonly section?: FlashSection;
};

const roleNames: Record<HostRole, string> = {
  member: "Member",
  creator: "Creator",
  admin: "Admin",
};
const aRole = (role: HostRole) => (role === "admin" ? "an admin" : `a ${role}`);

const sharedErrors = {
  expired: "That form had expired, so nothing changed. Try again.",
  unavailable: "Bricole couldn’t save that just now. Nothing changed; try again in a moment.",
} as const;

const admitted = "Send them this host’s address; Bricole doesn’t email them.";

/** The list's flash: an agent's name refused, or the outcome of a Who can sign in form. */
export function listFlash(query: URLSearchParams): Flash | undefined {
  const inSignIn = (flash: Flash): Flash => ({ ...flash, section: "sign-in" });
  switch (query.get("done")) {
    case "admitted":
      return inSignIn(status("admitted", `Admitted. ${admitted}`));
    case "domain-admitted":
      return inSignIn(
        status("domain-admitted", `Everyone at that domain can now sign in. ${admitted}`),
      );
    case "already-admitted":
      return inSignIn(status("already-admitted", "That was already admitted. Nothing changed."));
    case "admission-removed":
      return inSignIn(
        status(
          "admission-removed",
          "Removed. Anyone who already signed in with it keeps signing in until you disable them.",
        ),
      );
    case "opened":
      return inSignIn(status("opened", "Sign-in is open: anyone with an email address can join."));
    case "invite-only":
      return inSignIn(
        status("invite-only", "Sign-in is invite only. New people need to be admitted first."),
      );
  }
  const error = query.get("error");
  if (error === "label")
    return alert(error, `Give the agent a name, up to ${maxLabelChars} characters.`);
  if (error === "entry")
    return inSignIn(
      alert(
        error,
        "That isn’t an email address or a domain. Enter one address, like sam@example.com, or @ and a domain, like @example.com.",
      ),
    );
  if (error === "entry-gone")
    return inSignIn(alert(error, "That was already removed. The list below is current."));
  if (error === "expired" || error === "unavailable") {
    const flash = alert(error, sharedErrors[error]);
    return query.get("at") === "sign-in" ? inSignIn(flash) : flash;
  }
  return undefined;
}

/** A count from the query, or undefined unless it is a plain non-negative integer. */
function count(value: string | null): number | undefined {
  return value !== null && /^\d{1,6}$/.test(value) ? Number(value) : undefined;
}

function counted(n: number, one: string, many: string): string {
  return n === 0 ? `no ${many}` : `${n} ${n === 1 ? one : many}`;
}

/** The person page's flash after a 303, in the design's words, the label from the directory. */
export function personFlash(
  query: URLSearchParams,
  target: ActorListing,
  viewer: ActorId,
): Flash | undefined {
  const label = target.label;
  switch (query.get("done")) {
    case "created":
      return status(
        "created",
        `${label} was added as ${aRole(target.hostRole)}. Issue it a token so it can act.`,
      );
    case "role":
      return status(
        "role",
        `${label} is now ${aRole(target.hostRole)}. It takes effect on their next request.`,
      );
    case "token-revoked":
      return status("token-revoked", "Token revoked. Its next request is refused.");
    case "connection-revoked":
      return status(
        "connection-revoked",
        "Connection revoked. That app’s next request is refused.",
      );
    case "connections-revoked": {
      const n = count(query.get("count"));
      return n === undefined
        ? undefined
        : status("connections-revoked", `${n} ${n === 1 ? "connection" : "connections"} revoked.`);
    }
    case "disabled": {
      const connections = count(query.get("connections"));
      const tokens = count(query.get("tokens"));
      if (connections === undefined || tokens === undefined) return undefined;
      return status(
        "disabled",
        `${label} is disabled. ${capitalize(counted(connections, "connection", "connections"))} and ${counted(tokens, "token", "tokens")} stopped working. Enable them below to restore sign-in.`,
      );
    }
    case "enabled":
      return status("enabled", `${label} can sign in again.`);
  }
  switch (query.get("error")) {
    case "last-admin":
      return alert(
        "last-admin",
        target.id === viewer
          ? "You’re the only admin, so you can’t stop being one. Make someone else an admin first."
          : `${label} is the only admin. Make someone else an admin first.`,
      );
    case "disabled":
      return alert("disabled", `${label} is disabled. Enable them before issuing a token.`);
    case "gone":
      return alert("gone", "That was already revoked. The lists below are current.");
    case "expired":
      return alert("expired", sharedErrors.expired);
    case "unavailable":
      return alert("unavailable", sharedErrors.unavailable);
  }
  return undefined;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const status = (key: string, text: string): Flash => ({ kind: "status", key, text });
const alert = (key: string, text: string): Flash => ({ kind: "alert", key, text });

function renderFlash(flash: Flash | undefined): string {
  if (flash === undefined) return "";
  const text = escapeHtml(flash.text);
  return flash.kind === "status"
    ? `${callout(`${partIcons.check}<p>${text}</p>`, { hook: "flash", attrs: ` role="status"` })}\n`
    : `${callout(`${partIcons.alert}<p>${text}</p>`, { tone: "error", hook: "flash", attrs: ` role="alert"` })}\n`;
}

// A status or alert present at load is not reliably announced, so the title, which is read when
// the page arrives after the form's 303, leads with what happened.
const titled = (title: string, flash: Flash | undefined) =>
  flash === undefined ? title : `${flash.text} ${title}`;

// ---------------------------------------------------------------------------------------------
// The list

const lede =
  "Everyone on this host, their host role, and the tokens and connections that act as them.";

export type PeoplePage = {
  readonly viewer: ActorId;
  readonly actorLabel: string;
  readonly csrf: string;
  readonly actors: readonly ActorListing[];
  /** What the directory says each actor is; one it does not name reads as a person. */
  readonly kinds: ReadonlyMap<ActorId, ActorKind>;
  /** Who may sign in, on a host that signs people in by email; absent on any other. */
  readonly admission?: SignInAdmission | undefined;
  readonly flash?: Flash | undefined;
  readonly assets?: ShellAssets | undefined;
};

export type SignInAdmission = {
  /** The mode and entries, or "unavailable" when they did not load. */
  readonly state: HostAdmission | "unavailable";
  /** This host's address, which an admitted person opens to sign in. */
  readonly origin: string;
};

/** Whether new people on this host are known to need admitting before they can sign in. */
const invitesOnly = (admission: SignInAdmission | undefined) =>
  admission !== undefined && admission.state !== "unavailable" && admission.state.mode === "invite";

export function renderPeoplePage(page: PeoplePage): string {
  const admins = page.actors.filter(
    (actor) => actor.hostRole === "admin" && actor.disabledAt === null,
  );
  const onlyAdmin = admins.length === 1 && admins[0]?.id === page.viewer;
  const firstRun = page.actors.length === 1;
  const note = !onlyAdmin
    ? ""
    : firstRun
      ? `${callout(`${partIcons.info}<p><strong>You’re this host’s first admin.</strong> ${invitesOnly(page.admission) ? "Admit your teammates’ email addresses under Who can sign in; each appears here the first time they sign in, as a member." : "Teammates appear here the first time they sign in, as members."} Open someone to change their host role. To let a program act on this host, add an agent below and issue it a token.</p>`, { hook: "first-run" })}\n`
      : `${callout(`${partIcons.info}<p>You’re the only admin, so you can’t stop being one until you make someone else an admin.</p>`, { hook: "first-run" })}\n`;
  const filter =
    page.actors.length >= 2
      ? `<div class="people-toolbar">${renderListingFilter("Filter people")}</div>\n`
      : "";
  const rows = page.actors.map((actor) => renderRow(actor, page)).join("\n");
  const empty =
    page.actors.length >= 2
      ? `<p class="filter-empty" data-filter-empty hidden>No one matches. Try fewer letters.</p>\n`
      : "";
  return adminDocument({
    section: "people",
    title: titled("People", page.flash),
    actorLabel: page.actorLabel,
    // Only an admin reaches People: listActors's host gate decides before any of these renders.
    admin: true,
    assets: page.assets,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    pageHead: {
      title: "People",
      titleId: "people-title",
      lede,
      actions: linkButton({ tone: "secondary", href: "#add-agent", label: "Add an agent" }),
    },
    body: `${renderFlash(page.flash?.section === undefined ? page.flash : undefined)}${note}${filter}<h2 class="visually-hidden" id="people-list-title">People</h2>
${listCard(
  `
${listHead("<span>Name</span><span>Host role</span><span>Status</span><span>Added</span><span></span>", { attrs: ` aria-hidden="true"` })}
<ul class="people-items" aria-labelledby="people-list-title">
${rows}
</ul>
`,
  { hook: "people-rows" },
)}
${empty}${renderSignIn(page)}${renderAddAgent(page.csrf, peopleArrive(page.admission))}`,
  });
}

function renderRow(actor: ActorListing, page: PeoplePage): string {
  const agent = page.kinds.get(actor.id) === "agent";
  const marks = [
    agent ? `${actorKind("Agent")}` : "",
    actor.id === page.viewer ? `${personYou("(you)")}` : "",
  ]
    .filter((mark) => mark !== "")
    .join(" ");
  const state =
    actor.disabledAt === null
      ? `<span class="status">Active</span>`
      : `<span class="status is-off">Disabled</span>`;
  return listRow(
    `
${personCell(`${avatar(escapeHtml(initialOf(actor.label)), { agent, attrs: ` aria-hidden="true"` })}<span>${rowLink(escapeHtml(actor.label), `/people/${actor.id}`)}${marks === "" ? "" : ` ${marks}`}</span>`)}
<span class="row-facts"><span class="row-role">${roleNames[actor.hostRole]}</span><span class="row-status">${state}</span><span class="row-added"><span class="phone-only">Added </span>${time(actor.createdAt)}</span></span>${icons.chevron}
`,
    actor.disabledAt === null ? {} : { hook: "is-disabled" },
  );
}

function time(iso: string, prefix = ""): string {
  return `<time datetime="${escapeHtml(iso)}">${prefix}${escapeHtml(day(iso))}</time>`;
}

const roleHints: Record<HostRole, string> = {
  member: "Opens what is shared with them.",
  creator: "Also creates artifacts.",
  admin: "Also manages people, tokens and connections.",
};

/** The three host roles as UI SDK radio cards, named by the legend whose id is `labelledBy`. */
function roleChoices(name: string, checked: HostRole, labelledBy: string): string {
  return radioCards(
    HostRole.options.map((role) => ({
      value: role,
      label: roleNames[role],
      hint: roleHints[role],
    })),
    { name, checked, id: `${name}-choice`, labelledBy, hook: "role-choices" },
  );
}

/**
 * Says why a form's submit button (uiButtonAwaitingUpgrade) is off. It is in the markup on every
 * load; People's entry removes it once the elements upgrade and it enables the button, so a script
 * that never loads or fails leaves it standing. Static text, not a live region, since a
 * normal load shows it only until the script runs.
 */
function awaitsScriptNote(action: string): string {
  return callout(
    `${partIcons.info}<p>${action} turns on once this page’s script loads. If it stays off, reload the page.</p>`,
    { hook: "script-note", attrs: " data-awaits-upgrade" },
  );
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

/**
 * How people reach this host, for the Add an agent hint: admitted first, on their own, or unknown
 * when who can sign in did not load.
 */
function peopleArrive(admission: SignInAdmission | undefined): "admitted" | "freely" | "unknown" {
  if (admission?.state === "unavailable") return "unknown";
  return invitesOnly(admission) ? "admitted" : "freely";
}

const arriving = {
  admitted:
    "People aren’t added here: admit their email address above, and they appear the first time they sign in.",
  freely: "People don’t need adding: they appear here the first time they sign in.",
  unknown: "People aren’t added here: they appear the first time they sign in.",
} as const;

function renderAddAgent(csrf: string, arrive: keyof typeof arriving): string {
  return `${panel(
    `
${hidden("csrf", csrf)}
${panelBody(`
<h2 id="add-agent-title">Add an agent</h2>
${panelHint(`An agent is a program that acts on this host with a token: a release script, an importer, a CI job. ${arriving[arrive]}`)}
${textField({ label: "Name", id: "agent-name", hint: "Shown wherever it acts: comments, sharing, activity.", hook: "field-stack", attrs: ` name="label" required maxlength="${maxLabelChars}" autocomplete="off" placeholder="Release bot"` })}
<fieldset class="role-field"><legend class="field-label" id="add-agent-role">Host role</legend>
${roleChoices("hostRole", "member", "add-agent-role")}
</fieldset>
${awaitsScriptNote("Create agent")}
`)}
${panelFoot(`<p>You issue its token on the next page.</p>${panelActions(uiButtonAwaitingUpgrade({ type: "submit", label: "Create agent" }))}`)}
`,
    {
      tag: "form",
      hook: "add-agent",
      attrs: ` id="add-agent" method="post" action="/people" aria-labelledby="add-agent-title"`,
    },
  )}`;
}

/** Who can sign in's heading, what the mode means, and the action that changes it. */
function signInHead(hint: string, action: string): string {
  return panelBody(
    `<div><h2 id="sign-in-title">Who can sign in</h2>
${panelHint(hint)}</div>${action}`,
    { row: true },
  );
}

/** Entries shown before the rest fold under "N more", newest first. */
const entriesShown = 12;

/**
 * Who can sign in: the mode with the action that changes it, the form that admits an address or
 * domain, and every entry, newest first, each with its Remove. On a host that does not sign in by
 * email, nothing.
 */
function renderSignIn(page: PeoplePage): string {
  const { admission } = page;
  if (admission === undefined) return "";
  const { state } = admission;
  const flash = page.flash?.section === "sign-in" ? renderFlash(page.flash).replace(/\n$/, "") : "";
  if (state === "unavailable")
    return `\n<div class="sign-in" id="sign-in">${flash}${panel(
      `
${signInHead("People sign in with a code sent to their email address.", "")}
<p class="cred-empty">Who can sign in couldn’t load. Reload to try again.</p>
`,
      { attrs: ` aria-labelledby="sign-in-title"` },
    )}</div>\n`;
  const open = state.mode === "open";
  const mode = open
    ? signInHead(
        "<strong>Anyone with an email address.</strong> Each new person joins as a member and sees only what’s shared with them.",
        `<form method="post" action="/people/admission/mode" data-agent-confirm="Makes sign-in invite only: from the next sign-in code, only admitted addresses, people who signed in before and people invited to an artifact can sign in.">${hidden("csrf", page.csrf)}${hidden("mode", "invite")}${uiButton({ tone: "secondary", type: "submit", label: "Make invite only" })}</form>`,
      )
    : signInHead(
        "<strong>Only people you admit.</strong> A sign-in code goes to the addresses and domains below, to anyone who has signed in here before, to people invited to an artifact, and to the creators named when this host was set up.",
        linkButton({
          tone: "secondary",
          href: "/people/admission/open",
          label: "Open to everyone…",
        }),
      );
  const add = `<form class="sign-in-add" method="post" action="/people/admission" data-agent-confirm="Admits this address or domain, so it can get a sign-in code for this host.">
${hidden("csrf", page.csrf)}
${textField({ label: "Admit an email address or @domain", id: "sign-in-entry", hook: "sign-in-field", attrs: ` name="entry" type="text" inputmode="email" autocapitalize="none" autocomplete="off" spellcheck="false" required maxlength="${maxEmailChars}" placeholder="sam@example.com or @example.com"` })}
${uiButton({ tone: "secondary", type: "submit", label: "Admit" })}
</form>`;
  const labels = new Map(page.actors.map((actor) => [actor.id, actor.label] as const));
  const entries = state.entries.toReversed();
  const row = (item: Admission) => {
    const entry = escapeHtml(item.entry);
    const domain = item.entry.startsWith("@");
    const by =
      item.addedBy === null
        ? " by the operator"
        : labels.has(item.addedBy)
          ? ` by ${escapeHtml(labels.get(item.addedBy) ?? "")}`
          : "";
    return `<li class="cred-row">
<div class="cred-what"><p class="cred-title"><strong>${entry}</strong>${domain ? ` ${muted("everyone at this domain")}` : ""}</p>
<p class="cred-meta"><span>Added ${time(item.addedAt)}${by}</span></p></div>
<form method="post" action="/people/admission/remove" data-agent-confirm="Removes ${entry} from who can sign in. Nobody already signed in is signed out.">${hidden("csrf", page.csrf)}${hidden("entry", item.entry)}${uiButton({ tone: "secondary", small: true, type: "submit", label: `Remove<span class="visually-hidden"> ${entry}</span>` })}</form>
</li>`;
  };
  const shown = entries.slice(0, entriesShown);
  const more = entries.slice(entriesShown);
  const rows =
    entries.length === 0
      ? `<p class="cred-empty">${open ? "No one admitted. While sign-in is open, nobody needs to be." : "No one admitted yet. Admit a teammate’s address, then send them this host’s address."}</p>`
      : `<ul class="cred-rows" aria-label="Admitted">\n${shown.map(row).join("\n")}\n</ul>${
          more.length === 0
            ? ""
            : `\n<details class="cred-past sign-in-more"><summary>${icons.chevron}${more.length} more</summary>
<ul class="cred-rows" aria-label="More admitted">
${more.map(row).join("\n")}
</ul></details>`
        }`;
  return `\n<div class="sign-in" id="sign-in">${flash}${panel(
    `
${mode}
${add}
${rows}
${panelFoot(`<p class="sign-in-note">Admitting someone sends no email. Share <code>${escapeHtml(admission.origin)}</code> with them, and they sign in with the address you admitted. Removing an address signs no one out.</p>`)}
`,
    { attrs: ` aria-labelledby="sign-in-title"` },
  )}</div>\n`;
}

export function renderPeopleUnavailable(actorLabel: string): string {
  const flash = alert(
    "unavailable",
    "People couldn’t load. Reload the page in a moment; nothing was changed.",
  );
  return adminDocument({
    section: "people",
    title: titled("People", flash),
    actorLabel,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    pageHead: { title: "People", titleId: "people-title", lede },
    body: renderFlash(flash),
  });
}

// ---------------------------------------------------------------------------------------------
// One person

/** The way back from one person's pages to People, in the section frame's bar. */
const backToPeople = { href: "/people", to: "People" };

/**
 * A read for one person's page failed after the viewer was admitted as an admin: their head in the
 * section frame, with the alert in place of the panels, so the switch and edges stay put.
 */
export function renderPersonUnavailable(page: {
  readonly actorLabel: string;
  readonly target: ActorListing;
  /** Plain text. */
  readonly text: string;
  readonly assets?: ShellAssets | undefined;
}): string {
  const flash = alert("unavailable", page.text);
  return adminDocument({
    section: "people",
    title: titled(page.target.label, flash),
    actorLabel: page.actorLabel,
    admin: true,
    assets: page.assets,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    pageHead: { title: page.target.label },
    back: backToPeople,
    body: renderFlash(flash),
  });
}

/** A token just issued: shown in this answer only, never stored, logged or redirected. */
export type Issued = { readonly token: string; readonly tokenId: TokenId };

export type PersonPage = {
  readonly temporary?: boolean;
  readonly viewer: ActorId;
  readonly actorLabel: string;
  readonly origin: string;
  readonly csrf: string;
  readonly target: ActorListing;
  readonly kind: ActorKind;
  /** Live tokens, or undefined when they did not load. */
  readonly tokens: readonly AgentTokenListing[] | undefined;
  /** Every connection, revoked ones included, or undefined when they did not load. */
  readonly connections: readonly ConnectionListing[] | undefined;
  /** Each actor's label, for who revoked a connection. */
  readonly labels: ReadonlyMap<ActorId, string>;
  /** The host's own CLI client ID, named by product; undefined before the host created one. */
  readonly cliClient?: string | undefined;
  readonly flash?: Flash | undefined;
  readonly assets?: ShellAssets | undefined;
};

// An actor created here has neither signed in nor held a token, so it is neither kind yet.
const unknownKindOf = (kind: ActorKind, target: ActorListing) =>
  kind === "person" && !target.accessLinked;

function renderFacts(target: ActorListing, kind: ActorKind): string {
  const named = unknownKindOf(kind, target)
    ? `<span>No sign-in or token yet</span>`
    : `${actorKind(kind === "agent" ? "Agent" : "Person")}`;
  const state =
    target.disabledAt !== null
      ? `<span class="status is-off">Disabled ${escapeHtml(day(target.disabledAt))}</span>`
      : `<span class="status">Active</span>`;
  return `<p class="person-facts">${named}${state}<span>Added ${time(target.createdAt)}</span><code class="mono">${target.id}</code></p>`;
}

export function renderPersonPage(page: PersonPage): string {
  const { target } = page;
  const label = escapeHtml(target.label);
  const path = `/people/${target.id}`;
  const disabled = target.disabledAt !== null;
  const unknownKind = unknownKindOf(page.kind, target);
  const facts = renderFacts(target, page.kind);
  const flashDisabled = page.flash?.kind === "status" && page.flash.key === "disabled";
  const disabledNote =
    disabled && !flashDisabled
      ? `${callout(`${partIcons.info}<p>Disabled on ${escapeHtml(day(target.disabledAt ?? ""))}. No sign-in, token or connection works for ${label} until you enable them.</p>`, { tone: "attention", hook: "flash" })}\n`
      : "";
  const programLike = page.kind === "agent" || unknownKind;
  const enable = `${panel(
    `
${hidden("csrf", page.csrf)}
${panelBody(
  `<div><h2 id="enable-title">Enable ${label}</h2>
${panelHint(`${programLike ? "It can act again once you issue it a new token." : "They can sign in again. Their agents connect again through consent."} Nothing the disable revoked comes back.`)}</div>
${uiButton({ tone: "secondary", type: "submit", label: "Enable" })}`,
  { row: true },
)}
`,
    { tag: "form", attrs: ` method="post" action="${path}/enable" aria-labelledby="enable-title"` },
  )}`;
  const disable = `${panel(
    `
${panelBody(
  `<div><h2 id="disable-title">Disable ${label}</h2>
${panelHint("Ends every session, token and connection that acts as them, from its next request, so there’s no need to revoke them first. Their sharing stays as it is.")}</div>
${linkButton({ tone: "secondary", href: `${path}/disable`, label: "Disable…" })}`,
  { row: true },
)}
`,
    { danger: true, attrs: ` aria-labelledby="disable-title"` },
  )}`;
  const connections = renderConnections(page, programLike);
  const body = [
    facts,
    renderFlash(page.flash) + disabledNote,
    disabled ? enable : "",
    renderRole(page),
    renderTokens(page),
    connections,
    disabled ? "" : disable,
  ]
    .filter((part) => part !== "")
    .join("\n");
  return adminDocument({
    section: "people",
    title: titled(target.label, page.flash),
    actorLabel: page.actorLabel,
    admin: true,
    assets: page.assets,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    pageHead: { title: target.label },
    back: backToPeople,
    body,
  });
}

/**
 * The answer to issuing a token: the person's head and facts, then the token, and no form, since
 * this answer is sent with no referrer. Revoking it or issuing another is on the person's page,
 * one GET away behind "I’ve stored it".
 */
export function renderTokenReceipt(page: {
  readonly temporary?: boolean;
  readonly actorLabel: string;
  readonly target: ActorListing;
  readonly kind: ActorKind;
  readonly issued: Issued;
  readonly assets?: ShellAssets | undefined;
}): string {
  const { target, issued } = page;
  return adminDocument({
    section: "people",
    title: target.label,
    actorLabel: page.actorLabel,
    admin: true,
    assets: page.assets,
    components: [panelCss, calloutCss],
    css: [partsCss, copyableCss, css],
    pageHead: { title: target.label },
    back: backToPeople,
    body: `${renderFacts(target, page.kind)}
${panel(
  `
${panelBody(`
<h2 id="token-once-title">Copy the new token now</h2>
${panelHint("This is the only time Bricole shows it. Store it where the program reads its secrets. If it’s lost, revoke it and issue another." + (page.temporary ? " This token expires in 24 hours." : ""))}
${copyable("issued-token", issued.token, "the token", "token-once-title")}
<p class="token-once-id">Click the token once to select all of it. On ${escapeHtml(target.label)}’s page it’s listed as <code class="mono">${issued.tokenId}</code>.</p>
`)}
${panelFoot(`<p>Reloading this page issues another token.</p>${panelActions(`${linkButton({ href: `/people/${target.id}`, label: "I’ve stored it" })}`)}`)}
`,
  // The bridge on this page lists nothing in the panel and never reads the token.
  { hook: "token-once", attrs: ` aria-labelledby="token-once-title" data-agent-hidden` },
)}`,
  });
}

function renderRole(page: PersonPage): string {
  const { target } = page;
  return `${panel(
    `
${hidden("csrf", page.csrf)}
${panelBody(
  `<legend id="role-title">Host role</legend>
${panelHint(`What ${escapeHtml(target.label)} may do on this host as a whole. Their access to each artifact is set by sharing, and doesn’t change here.`, { attrs: ` id="role-hint"` })}
${roleChoices("role", target.hostRole, "role-title")}
${awaitsScriptNote("Save role")}
`,
  { tag: "fieldset", hook: "role-field", attrs: ` aria-describedby="role-hint"` },
)}
${panelFoot(`<p>Takes effect on their next request.</p>${panelActions(uiButtonAwaitingUpgrade({ tone: "secondary", type: "submit", label: "Save role", attrs: ` data-agent-confirm="Saves ${escapeHtml(target.label)}’s host role, which changes what they may do on this host from their next request."` }))}`)}
`,
    {
      tag: "form",
      attrs: ` method="post" action="/people/${target.id}/role" aria-labelledby="role-title"`,
    },
  )}`;
}

function renderTokens(page: PersonPage): string {
  const { target, tokens } = page;
  const label = escapeHtml(target.label);
  const path = `/people/${target.id}`;
  const disabled = target.disabledAt !== null;
  const rows =
    tokens === undefined
      ? `<p class="cred-empty">Tokens couldn’t load. Reload to try again.</p>`
      : tokens.length === 0
        ? `<p class="cred-empty">No working tokens. Issue one to let a program act as ${label}.</p>`
        : `<ul class="cred-rows">
${tokens
  .map(
    (token) => `<li class="cred-row">
<div class="cred-what"><span><code class="mono">${token.id}</code></span><span class="cred-meta">Issued ${escapeHtml(day(token.issuedAt))}</span></div>
<form method="post" action="${path}/tokens/${token.id}/revoke" data-agent-confirm="Revokes token ${token.id}. A program using it stops working on its next request.">${hidden("csrf", page.csrf)}${uiButton({ tone: "secondary", small: true, type: "submit", label: `Revoke<span class="visually-hidden"> token ${token.id}</span>` })}</form>
</li>`,
  )
  .join("\n")}
</ul>`;
  const none = tokens !== undefined && tokens.length === 0;
  const foot = disabled
    ? `Enable ${label} before issuing a token.`
    : "Revoking one stops its next request. Other tokens keep working.";
  return `${panel(
    `
${panelBody(
  `<h2 id="tokens-title">Tokens</h2>
${panelHint(`A <code>pat_</code> token lets a program act as ${label} over HTTP and MCP. Bricole shows a token once, when you issue it, and keeps only its digest.${page.temporary ? " Tokens expire after 24 hours." : ""}`)}`,
  { hook: "cred-head" },
)}
${rows}
${panelFoot(
  `
${hidden("csrf", page.csrf)}
<p>${foot}</p>${panelActions(`${uiButton({ tone: none ? "primary" : "secondary", type: "submit", label: "Issue token", attrs: disabled ? " disabled" : "" }, disabled ? " disabled" : "")}`)}
`,
  { tag: "form", attrs: ` method="post" action="${path}/tokens"` },
)}
`,
    { attrs: ` aria-labelledby="tokens-title"` },
  )}`;
}

function appLabel(connection: ConnectionListing, cliClient: string | undefined): string {
  const app = clientName(
    connection.clientId,
    connection.clientDomain ?? undefined,
    connection.clientName,
    cliClient,
  );
  return app.kind === "product" ? app.label : `An app from ${app.domain}`;
}

/** Where a connection reaches, never an artifact's title, which the admin may not be allowed. */
function reach(origin: string, connection: ConnectionListing): string {
  const resource = resourceOf(origin, connection.resource);
  if (resource?.kind === "authoring" || resource?.kind === "api") return "on this host";
  if (resource?.kind === "artifact") return `at <code>/a/${resource.artifact}</code>`;
  return `at <code>${escapeHtml(connection.resource)}</code>`;
}

function renderConnections(page: PersonPage, programLike: boolean): string {
  const { target, connections } = page;
  // A program acts by token: with no connection at all, there is no one to consent for it.
  if (connections !== undefined && connections.length === 0 && programLike) return "";
  const label = escapeHtml(target.label);
  const path = `/people/${target.id}`;
  const live = connections?.filter((connection) => connection.revokedAt === null) ?? [];
  const past = connections?.filter((connection) => connection.revokedAt !== null) ?? [];
  const row = (connection: ConnectionListing) => {
    const app = appLabel(connection, page.cliClient);
    const connected = `Connected ${escapeHtml(day(connection.createdAt))}`;
    const when =
      connection.revokedAt !== null
        ? `<span>Revoked ${escapeHtml(day(connection.revokedAt))} by ${connection.revokedBy === null ? "the operator or a disable" : escapeHtml(page.labels.get(connection.revokedBy) ?? "an admin")}</span>`
        : connection.lastUsedAt === null
          ? `<span>Not used yet</span>`
          : `<span>Last used ${escapeHtml(day(connection.lastUsedAt))}</span>`;
    const revoke =
      connection.revokedAt === null
        ? `\n<form method="post" action="${path}/connections/${connection.id}/revoke" data-agent-confirm="Revokes ${escapeHtml(app)}’s connection as ${label}. It stops working on its next request.">${hidden("csrf", page.csrf)}${uiButton({ tone: "secondary", small: true, type: "submit", label: `Revoke<span class="visually-hidden"> ${escapeHtml(app)}, ${connected.toLowerCase()}</span>` })}</form>`
        : "";
    return `<li class="cred-row">
<div class="cred-what"><p class="cred-title"><strong>${escapeHtml(app)}</strong> ${muted(reach(page.origin, connection))}</p>
<p class="cred-scopes">${connection.scopes.map((scope) => `<code>${escapeHtml(scope)}</code>`).join(" ")}</p>
<p class="cred-meta"><span>${connected}</span>${when}<code class="mono">${connection.id}</code></p></div>${revoke}
</li>`;
  };
  const rows =
    connections === undefined
      ? `<p class="cred-empty">Connections couldn’t load. Reload to try again.</p>`
      : live.length === 0
        ? `<p class="cred-empty">No live connections. When ${label} allows an app such as Claude Code to act as them, it appears here.</p>`
        : `<ul class="cred-rows">\n${live.map(row).join("\n")}\n</ul>`;
  const history =
    past.length === 0
      ? ""
      : `\n<details class="cred-past"><summary>${icons.chevron}${past.length === 1 ? "1 revoked connection" : `${past.length} revoked connections`}</summary>
<ul class="cred-rows">
${past.map(row).join("\n")}
</ul></details>`;
  const foot =
    live.length === 0
      ? ""
      : `\n${panelFoot(`<p>An app connects again only through ${label}’s consent.</p>${panelActions(`${linkButton({ tone: "secondary", href: `${path}/connections/revoke`, label: "Revoke all…" })}`)}`)}`;
  return `${panel(
    `
${panelBody(
  `<h2 id="connections-title">Connected agents</h2>
${panelHint(`The apps ${label} allowed to act as them, with the permissions each holds.${page.temporary ? " Connections expire after 24 hours, even if they haven’t been revoked." : ""}`)}`,
  { hook: "cred-head" },
)}
${rows}${history}${foot}
`,
    { attrs: ` aria-labelledby="connections-title"` },
  )}`;
}

// ---------------------------------------------------------------------------------------------
// Confirmations: the GET is the page, the POST acts, as Delete does

function renderConfirm(parts: {
  readonly actorLabel: string;
  readonly title: string;
  readonly lede: string;
  readonly action: string;
  readonly cancel: string;
  readonly csrf: string;
  /** Each consequence, already escaped: a loss, or what stays. */
  readonly consequences: readonly (readonly ["loss" | "stays", string])[];
  readonly fields?: string;
  readonly button: string;
  /**
   * What the action does, already escaped, for an agent in the browser: the form is marked
   * `data-agent-confirm`, so the person presses its button themselves.
   */
  readonly agentConfirm: string;
  readonly assets?: ShellAssets | undefined;
}): string {
  const items = parts.consequences
    .map(
      ([kind, text]) =>
        `<li>${kind === "loss" ? partIcons.alert : partIcons.info}<span>${text}</span></li>`,
    )
    .join("\n");
  return adminDocument({
    section: "people",
    // Inside one person: their page is the way back, through Cancel.
    inside: true,
    narrow: true,
    title: parts.title,
    actorLabel: parts.actorLabel,
    // Each confirmation's GET is gated by listActors, so its viewer is an admin.
    admin: true,
    assets: parts.assets,
    components: [panelCss, calloutCss],
    css: [partsCss, css],
    pageHead: { title: parts.title, lede: parts.lede },
    body: `${panel(
      `
${hidden("csrf", parts.csrf)}
${panelBody(`
<h2>What happens</h2>
<ul class="consequences">
${items}
</ul>
`)}
${panelFoot(`${panelActions(`${linkButton({ tone: "secondary", href: parts.cancel, label: "Cancel" })}${parts.fields ?? ""}${uiButton({ tone: "danger", type: "submit", label: escapeHtml(parts.button) })}`)}`)}
`,
      {
        tag: "form",
        danger: true,
        attrs: ` method="post" action="${parts.action}" data-agent-confirm="${parts.agentConfirm}"`,
      },
    )}`,
  });
}

export function renderConfirmDisable(page: {
  readonly actorLabel: string;
  readonly target: ActorListing;
  readonly self: boolean;
  readonly csrf: string;
  readonly assets?: ShellAssets | undefined;
}): string {
  const label = escapeHtml(page.target.label);
  const path = `/people/${page.target.id}`;
  return renderConfirm({
    actorLabel: page.actorLabel,
    title: `Disable ${page.target.label}?`,
    lede: "This signs them out of this host and stops everything that acts as them.",
    action: `${path}/disable`,
    cancel: path,
    csrf: page.csrf,
    consequences: [
      [
        "loss",
        `Every browser session, <code>pat_</code> token and connected agent of ${label} stops working on its next request.${page.self ? " You’ll be signed out." : ""}`,
      ],
      ["loss", `${label} can’t sign in until an admin enables them again.`],
      [
        "stays",
        "Their sharing on each artifact stays. Enabling them later brings back sign-in, not the tokens or connections.",
      ],
    ],
    button: `Disable ${page.target.label}`,
    agentConfirm: `Disables ${label}: every session, token and connection acting as them stops working.`,
    assets: page.assets,
  });
}

/** "A", "A and B", "A, B and C". */
function andList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function renderConfirmRevokeAll(page: {
  readonly actorLabel: string;
  readonly target: ActorListing;
  readonly csrf: string;
  readonly apps: readonly string[];
  readonly assets?: ShellAssets | undefined;
}): string {
  const label = escapeHtml(page.target.label);
  const path = `/people/${page.target.id}`;
  const n = page.apps.length;
  const names = andList([...new Set(page.apps)].map(escapeHtml));
  return renderConfirm({
    actorLabel: page.actorLabel,
    title: `Revoke every connection of ${page.target.label}?`,
    lede: "Each app they allowed loses access on its next request.",
    action: `${path}/connections/revoke`,
    cancel: path,
    csrf: page.csrf,
    consequences: [
      ["loss", `${n} connected ${n === 1 ? "agent stops" : "agents stop"} working: ${names}.`],
      ["stays", `${label} can still sign in, and can allow an app again from the app itself.`],
      ["stays", "Tokens aren’t affected. Revoke those one at a time above."],
    ],
    button: `Revoke ${n} ${n === 1 ? "connection" : "connections"}`,
    agentConfirm: `Revokes every connection of ${label}: ${names} stop working.`,
    assets: page.assets,
  });
}

export function renderConfirmSelfDemote(page: {
  readonly actorLabel: string;
  readonly actor: ActorId;
  readonly csrf: string;
  readonly to: "member" | "creator";
  readonly assets?: ShellAssets | undefined;
}): string {
  const path = `/people/${page.actor}`;
  return renderConfirm({
    actorLabel: page.actorLabel,
    title: "Stop being an admin?",
    lede: `You’re changing your own host role to ${roleNames[page.to]}.`,
    action: `${path}/role`,
    cancel: path,
    csrf: page.csrf,
    consequences: [
      ["loss", "You lose this page, and every admin action, on your next request."],
      ["loss", "Only another admin, or the operator token, can make you an admin again."],
    ],
    fields: `${hidden("role", page.to)}${hidden("confirm", "1")}`,
    button: `Change my role to ${roleNames[page.to]}`,
    agentConfirm: `Changes your own host role to ${roleNames[page.to]}: you lose every admin action.`,
    assets: page.assets,
  });
}

export function renderConfirmOpen(page: {
  readonly actorLabel: string;
  readonly csrf: string;
  readonly assets?: ShellAssets | undefined;
}): string {
  return renderConfirm({
    actorLabel: page.actorLabel,
    title: "Open sign-in to everyone?",
    lede: "Today a new address needs admitting before it can get a sign-in code.",
    action: "/people/admission/mode",
    cancel: "/people#sign-in",
    csrf: page.csrf,
    consequences: [
      ["loss", "Any email address can ask for a sign-in code and join this host."],
      [
        "loss",
        "People who join while it’s open keep signing in after you make it invite only again. Disable anyone who shouldn’t.",
      ],
      ["stays", "Host roles work as they do today: opening sign-in grants no one a new role."],
      ["stays", "The addresses and domains you admitted are kept for when you switch back."],
    ],
    fields: `${hidden("mode", "open")}${hidden("confirm", "1")}`,
    button: "Open sign-in to everyone",
    agentConfirm:
      "Opens sign-in to every email address: anyone can get a code and join this host as a member.",
    assets: page.assets,
  });
}
