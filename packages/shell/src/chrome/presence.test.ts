import { describe, expect, test } from "bun:test";
import { ActorId, type NamedActor } from "@bricole/protocol";
import { Failure } from "./api";
import { reading } from "./presence";

// What the bar does with each read of who is here, without a DOM. Seeing the faces and hearing
// the status line stay on the manual list.

const person = (letter: string, label: string): NamedActor => ({
  id: ActorId.parse(`act_${letter.repeat(26)}`),
  label,
  kind: "person",
});
const viewer = person("v", "Vera Fictional");
const ada = person("a", "Ada Fictional");
const bo = person("b", "Bo Fictional");
const listed = (...present: NamedActor[]) => ({ ok: true as const, value: { present } });
const failed = (code: string, status: number) => ({
  ok: false as const,
  error: new Failure(code, status),
});

describe("reading", () => {
  test("leaves out the viewer and says who else is here", () => {
    expect(reading(listed(ada, viewer, bo), viewer.id, "", 0)).toEqual({
      show: [ada, bo],
      heard: `${ada.id} ${bo.id}`,
      said: "2 here now: Ada Fictional, Bo Fictional",
    });
  });

  test("the viewer alone shows nothing and says nothing", () => {
    expect(reading(listed(viewer), viewer.id, "", 0)).toEqual({ show: [], heard: "" });
  });

  test("the same people again change nothing the status line says", () => {
    expect(reading(listed(ada), viewer.id, ada.id, 1)).toEqual({ show: [ada], heard: ada.id });
    // A new name for the same person is drawn, and still not announced as an arrival.
    const renamed = { ...ada, label: "Ada Renamed" };
    expect(reading(listed(renamed), viewer.id, ada.id, 1)).toEqual({
      show: [renamed],
      heard: ada.id,
    });
  });

  test("the same people back after a failed read are not announced again", () => {
    // The watcher keeps the last people heard through a failure, and passes them here.
    expect(reading(listed(ada, bo), viewer.id, `${ada.id} ${bo.id}`, 2)).toEqual({
      show: [ada, bo],
      heard: `${ada.id} ${bo.id}`,
    });
  });

  test("the last one leaving is said once", () => {
    expect(reading(listed(viewer), viewer.id, ada.id, 1)).toEqual({
      show: [],
      heard: "",
      said: "No one else is here now",
    });
  });

  test("a failed read clears the faces without saying anyone left, and keeps reading", () => {
    for (const [code, status] of [
      ["network", 0],
      ["unavailable", 503],
      ["malformed", 200],
    ] as const)
      expect(reading(failed(code, status), viewer.id, ada.id, 1)).toEqual({
        clear: true,
        stop: false,
      });
  });

  test("a refusal that asking again cannot change clears the faces silently and stops reading", () => {
    for (const [code, status] of [
      ["unauthenticated", 401],
      ["not-found", 404],
      ["forbidden", 403],
      ["insufficient_scope", 403],
      ["live-off", 409],
    ] as const)
      expect(reading(failed(code, status), viewer.id, "", 0)).toEqual({ clear: true, stop: true });
  });
});
