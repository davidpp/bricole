import { afterEach, expect, spyOn, test } from "bun:test";
import type { DiscoverInput, DiscoverResult } from "../../object/operations/discover";
import { discoverForPage } from "./settle";

// The artifact page's settle is best effort: a failed or slow base move leaves the page to render
// from discovery without it, naming no base.

const artifact = `art_${"p".repeat(26)}`;
const answer = (base: number | undefined) =>
  ({
    ok: true,
    value: { artifact: { id: artifact, title: "Plot 7", revision: 1 }, base },
  }) as unknown as DiscoverResult;

const logged = spyOn(console, "error").mockImplementation(() => undefined);
afterEach(() => logged.mockClear());

/** A discovery whose settle does `settle`, and whose plain read answers base 2. */
function discovery(settle: () => Promise<DiscoverResult>) {
  const asked: DiscoverInput[] = [];
  const discover = (input: DiscoverInput) => {
    asked.push(input);
    return input.settle ? settle() : Promise.resolve(answer(2));
  };
  return { asked, discover };
}

test("a settle that answers in time names the base it moved to", async () => {
  const { asked, discover } = discovery(async () => answer(3));
  const page = await discoverForPage(discover, artifact, 50);
  expect(page).toEqual({ found: answer(3), settled: true });
  expect(asked).toEqual([{ settle: true }]);
  expect(logged).not.toHaveBeenCalled();
});

test("a settle that fails gives way to discovery without it, logged once", async () => {
  const { asked, discover } = discovery(() => Promise.reject(new Error("provisioning failed")));
  const page = await discoverForPage(discover, artifact, 50);
  expect(page).toEqual({ found: answer(2), settled: false });
  expect(asked).toEqual([{ settle: true }, {}]);
  expect(logged).toHaveBeenCalledTimes(1);
  expect(String(logged.mock.calls[0]?.[0])).toContain(artifact);
});

test("a settle slower than the wait gives way to discovery without it, logged once", async () => {
  let finish: ((result: DiscoverResult) => void) | undefined;
  const { asked, discover } = discovery(
    () => new Promise<DiscoverResult>((resolve) => (finish = resolve)),
  );
  const started = Date.now();
  const page = await discoverForPage(discover, artifact, 20);
  expect(Date.now() - started).toBeLessThan(1000);
  expect(page).toEqual({ found: answer(2), settled: false });
  expect(asked).toEqual([{ settle: true }, {}]);
  expect(logged).toHaveBeenCalledTimes(1);
  // The move finishing later changes nothing the page already rendered.
  finish?.(answer(3));
});
