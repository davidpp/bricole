/**
 * The artifact origin's framing rule: only the host's shell may frame any answer on
 * it, static file, fallback or server-rendered page alike, so a sibling artifact's page cannot
 * frame this one while the viewer holds its cookie. The rule is a policy of its own, appended
 * rather than merged: a browser enforces every policy a response carries, so a bundle's stricter
 * `frame-ancestors` and the pinned view's policy still hold. A WebSocket upgrade passes as it is,
 * since copying it would drop the socket and a policy means nothing to it.
 */
export function framedByShell(answer: Response, shellOrigin: string): Response {
  if (answer.status === 101 || answer.webSocket) return answer;
  // An answer from the artifact object may have immutable headers, so it is copied.
  const framed = new Response(answer.body, answer);
  framed.headers.append("Content-Security-Policy", `frame-ancestors ${shellOrigin}`);
  return framed;
}
