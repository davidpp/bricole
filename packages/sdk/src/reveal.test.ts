import { describe, expect, test } from "bun:test";
import { lookWithApp } from "./annotator/reveal";

// A reveal's order of looks: the page looks, the app shows the view when the target is missing or
// hidden, and the page looks again. Each look here is what the page saw at that moment.

const looks = (...seen: string[]) => {
  let at = 0;
  return () => seen[Math.min(at++, seen.length - 1)] ?? "";
};
const shows = (seen: string) => seen === "shown";

describe("lookWithApp", () => {
  test("leaves the app alone when the target is already shown", async () => {
    let called = 0;
    const answer = await lookWithApp(looks("shown"), shows, () => void called++);
    expect(answer).toEqual({ seen: "shown", settled: true });
    expect(called).toBe(0);
  });

  test("asks the app when the target is found but hidden, then looks again", async () => {
    const order: string[] = [];
    const look = looks("hidden", "shown");
    const answer = await lookWithApp(
      () => {
        order.push("look");
        return look();
      },
      shows,
      async () => {
        order.push("app");
        await Promise.resolve();
      },
    );
    expect(answer).toEqual({ seen: "shown", settled: true });
    expect(order).toEqual(["look", "app", "look"]);
  });

  test("asks the app when the target is missing, and answers what the second look saw", async () => {
    expect((await lookWithApp(looks("missing", "shown"), shows, () => {})).seen).toBe("shown");
    expect(await lookWithApp(looks("missing", "missing"), shows, () => {})).toEqual({
      seen: "missing",
      settled: true,
    });
  });

  test("looks again after a handler that throws, at once or later", async () => {
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const thrown = await lookWithApp(looks("missing", "shown"), shows, () => {
        throw new Error("no such tab");
      });
      expect(thrown).toEqual({ seen: "shown", settled: true });
      const rejected = await lookWithApp(looks("missing", "missing"), shows, () =>
        Promise.reject(new Error("no such tab")),
      );
      expect(rejected).toEqual({ seen: "missing", settled: true });
      expect(errors).toHaveLength(2);
    } finally {
      console.error = original;
    }
  });

  test("stops waiting on a handler past the deadline, looks again, and says it did not settle", async () => {
    const answer = await lookWithApp(
      looks("missing", "missing"),
      shows,
      () => new Promise<void>(() => {}),
      20,
    );
    expect(answer).toEqual({ seen: "missing", settled: false });
  });

  test("answers the first look without a handler", async () => {
    expect(await lookWithApp(looks("hidden", "shown"), shows, undefined)).toEqual({
      seen: "hidden",
      settled: true,
    });
  });
});
