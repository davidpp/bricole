// The page's one way to its own server. Paths are relative (`api/…`, never `/api/…`): the
// page is also served under a pinned revision's path, and on whichever origin the host gives it.

/** Calls a JSON route of this app's server; throws the server's own message when it refuses. */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { accept: "application/json", "content-type": "application/json" },
  });
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      typeof body === "object" && body !== null && "message" in body ? body.message : undefined;
    throw new Error(
      typeof message === "string" ? message : "The app did not answer. Try again in a moment.",
    );
  }
  return body as T;
}
