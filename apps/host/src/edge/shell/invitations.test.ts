import { describe, expect, spyOn, test } from "bun:test";
import { invitations } from "./invitations";

const id = "art_abcdefghijklmnopqrstuvwxyz";

/**
 * An invitation page asked with a bearer token, on a host whose identity Worker says `mail`, or
 * that has none. A host that can send mail refuses the token (403) before reading anything; one
 * that cannot has no invitation pages (404).
 */
function ask(path: string, mail: (() => Promise<boolean>) | undefined) {
  const env = {
    HOST_DOMAIN: "host.example",
    ...(mail === undefined ? {} : { IDENTITY: { mailEnabled: mail } }),
  };
  return invitations.request(
    `https://host.example${path}`,
    { headers: { Authorization: "Bearer pat_x" } },
    env as unknown as Env,
  );
}

describe("invitations follow the sender, not the provider", () => {
  test.each([`/a/${id}/invitations`, `/a/${id}/invitation`])(
    "%s is offered when the identity Worker can send mail",
    async (path) => {
      expect((await ask(path, async () => true)).status).toBe(403);
    },
  );

  test.each([`/a/${id}/invitations`, `/a/${id}/invitation`])(
    "%s is hidden without a sender",
    async (path) => {
      expect((await ask(path, undefined)).status).toBe(404);
      expect((await ask(path, async () => false)).status).toBe(404);
    },
  );

  test("is hidden when the identity Worker cannot answer", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const answer = await ask(`/a/${id}/invitations`, async () => {
        throw new Error("service unavailable");
      });
      expect(answer.status).toBe(404);
    } finally {
      logged.mockRestore();
    }
  });
});
