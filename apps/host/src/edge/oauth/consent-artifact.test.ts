import { expect, test } from "bun:test";
import { ActorId, ArtifactId } from "@bricole/protocol";
import { openArtifact } from "./consent-artifact";

// Who an agent's consent page names an artifact to: the directory answers for a grant, and the
// artifact itself for its workspace access.

const id = ArtifactId.parse(`art_${"g".repeat(26)}`);
const viewer = ActorId.parse(`act_${"a".repeat(26)}`);
const listed = { title: "Garden plan", owners: ["avery@example.com"] };

function host({ granted, opens }: { granted: boolean; opens: boolean }) {
  const asked: unknown[] = [];
  const env = {
    DIRECTORY: {
      idFromName: (name: string) => name,
      get: () => ({
        consentArtifact: async (_id: ArtifactId, _viewer: ActorId, admitted = false) =>
          granted || admitted ? listed : undefined,
      }),
    },
    ARTIFACTS: {
      idFromName: (name: string) => name,
      get: () => ({
        discover: async (caller: unknown) => {
          asked.push(caller);
          return opens ? { ok: true } : { ok: false, error: { error: "not-found" } };
        },
      }),
    },
  } as unknown as Env;
  return { env, asked };
}

test("a grant names the artifact without asking it", async () => {
  const { env, asked } = host({ granted: true, opens: false });
  expect(await openArtifact(env, id, viewer)).toEqual({ artifact: listed, admitted: false });
  expect(asked).toEqual([]);
});

test("without a grant the artifact decides, for that viewer, and a refusal names nothing", async () => {
  const open = host({ granted: false, opens: true });
  expect(await openArtifact(open.env, id, viewer)).toEqual({ artifact: listed, admitted: true });
  expect(open.asked).toMatchObject([{ actor: viewer, credential: { kind: "session" } }]);
  const closed = host({ granted: false, opens: false });
  expect(await openArtifact(closed.env, id, viewer)).toBeUndefined();
});
