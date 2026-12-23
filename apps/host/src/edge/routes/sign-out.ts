import { Hono } from "hono";
import { finishGoogleSignOut } from "../../hosting/broker";
import type { HostEnv } from "../env";
import { endSession, sessionActor } from "../identity/session";
import { renderNotice } from "../shell/notices";

export const signOut = new Hono<HostEnv>();
const landing = "/auth/signed-out";

signOut.post("/auth/sign-out", async (c) => {
  const url = new URL(c.req.url);
  c.header("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'");
  if (url.search || c.req.header("Origin") !== url.origin || c.req.raw.headers.has("Authorization"))
    return c.body(null, 403);
  try {
    await endSession(c);
  } catch {
    return c.html(
      renderNotice({
        title: "Couldn’t confirm sign-out",
        body: ["Go back and choose Sign out again."],
      }),
      503,
    );
  }
  return c.env.MANAGED_GOOGLE_HOST ? finishGoogleSignOut(c) : c.redirect(landing, 303);
});

// A bookmark or a different tab may open this page with a live session.
signOut.get(landing, async (c) => {
  c.header("Content-Security-Policy", "frame-ancestors 'none'; base-uri 'none'");
  const signed = await sessionActor(c);
  if (signed)
    return c.html(
      renderNotice({
        title: "You’re signed in",
        body: ["To sign out, open the account menu."],
        actorLabel: signed.actor.label,
        admin: signed.actor.hostRole === "admin",
        action: { href: "/", label: "View your artifacts" },
      }),
    );
  return c.html(
    renderNotice({
      title: "You’re signed out",
      body: ["Your session in this workspace has ended on this browser."],
      action: { href: "/auth/sign-in?next=%2F", label: "Sign in" },
    }),
  );
});
