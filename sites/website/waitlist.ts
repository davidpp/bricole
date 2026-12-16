const bodyLimit = 4096;
const emailPattern = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

// Read incrementally so a chunked request has the same limit as a regular form submission.
async function readForm(request: Request): Promise<URLSearchParams | null> {
  const reader = request.body?.getReader();
  if (!reader) return new URLSearchParams();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return new URLSearchParams(text + decoder.decode());
    bytes += chunk.value.byteLength;
    if (bytes > bodyLimit) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
}

function result(request: Request, status: number, message: string): Response {
  const ok = status === 200;
  const headers = new Headers({ "Cache-Control": "no-store", Vary: "Accept" });
  if (status === 405) headers.set("Allow", "POST");
  if (request.headers.get("Accept")?.includes("application/json")) {
    return Response.json({ ok, message }, { status, headers });
  }
  headers.set("Content-Type", "text/html; charset=utf-8");
  const heading = ok ? "You’re on the list." : "Check your signup.";
  return new Response(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading} · Bricole</title><style>
html{font:110%/1.5 system-ui,sans-serif;background:#f7f3ed;color:#2b2538}
main{max-width:30rem;margin:15vh auto;padding:1.5rem}h1{line-height:1.1}
a{color:#493680;text-underline-offset:.2em}
</style><main><a href="/">Bricole</a><h1>${heading}</h1><p>${message}</p>
<a href="/#waitlist">Return to Bricole</a></main></html>`, { status, headers });
}

export const signupConfirmation = "You’re on the Bricole hosted waitlist. We’ll email you when hosting opens.";
export const insertEmail = "INSERT INTO hosted_waitlist (email) VALUES (?) ON CONFLICT(email) DO NOTHING";

export async function signup(
  request: Request,
  save: (email: string) => Promise<void> | void,
  successMessage: string,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/waitlist") return new Response("Page not found", { status: 404 });
  if (request.method !== "POST") return result(request, 405, "Use the signup form to join.");
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return result(request, 403, "Open Bricole to sign up.");
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/x-www-form-urlencoded") {
    return result(request, 415, "Use the email field on the signup form.");
  }
  const form = await readForm(request);
  if (!form) return result(request, 413, "The signup is too large. Enter just your email address.");
  const emails = form.getAll("email");
  const email = emails[0]?.trim() ?? "";
  if (emails.length !== 1 || email.length > 254 || !emailPattern.test(email)) {
    return result(request, 422, "Enter a valid email address and try again.");
  }
  try {
    await save(email);
  } catch {
    return result(request, 503, "We couldn’t save your signup. Please try again.");
  }
  return result(request, 200, successMessage);
}
