import { expect, test } from "bun:test";
import { UsageError, program } from "./args";
import { parseIndex } from "./catalog";
import { plan } from "./plan";

const entries = parseIndex({
  templates: ["alpha", "beta", "meal-plan"].map((name) => ({
    name,
    title: `The ${name}`,
    description: "A fictional template.",
    path: name,
    manifest: `${name}/template.json`,
    skill: `${name}/SKILL.md`,
    version: "0.1.0",
    license: "MIT",
    tags: { kind: "app", primitive: [], use: [] },
    default: name === "beta",
  })),
});

/** The plan for `argv` as parseCommand would split it: folders, then -t's value. */
function planned(argv: string[], interactive = false) {
  const at = argv.indexOf("-t");
  const template = at === -1 ? undefined : argv[at + 1];
  const indices = [...argv.keys()].filter((i) => at === -1 || (i !== at && i !== at + 1));
  const dirs = indices.map((i) => argv[i]!);
  return plan(
    { dirs, at: indices, ...(template === undefined ? {} : { template }) },
    entries,
    argv,
    interactive,
  );
}

function refusal(argv: string[]): { message: string; fix: string | undefined } {
  try {
    planned(argv);
  } catch (error) {
    if (error instanceof UsageError) return { message: error.message, fix: error.fix };
    throw error;
  }
  throw new Error(`${argv.join(" ")} was accepted.`);
}

test("a folder and a template in the catalog make a plan", () => {
  expect(planned(["my-app", "-t", "alpha"])).toMatchObject({
    dir: "my-app",
    template: { name: "alpha" },
  });
});

test("without a terminal, what is missing is named, with the catalog and a command that works", () => {
  expect(refusal([])).toEqual({
    message: "Missing a folder and --template. Templates: beta, alpha, meal-plan.",
    fix: `${program} my-app --template beta`,
  });
  expect(refusal(["field-station"])).toEqual({
    message: "Missing --template. Templates: beta, alpha, meal-plan.",
    fix: `${program} field-station --template beta`,
  });
  expect(refusal(["-t", "alpha"])).toEqual({
    message: "Missing the folder to create.",
    fix: `${program} my-app -t alpha`,
  });
});

test("on a terminal, what is missing is left for the prompts", () => {
  expect(planned([], true)).toEqual({});
  expect(planned(["my-app"], true)).toEqual({ dir: "my-app" });
});

test("a mistyped template gets the nearest name, and a command that lists the catalog", () => {
  expect(refusal(["my-app", "-t", "aplha"])).toEqual({
    message: 'No template is named "aplha". Did you mean "alpha"?',
    fix: `${program} --list`,
  });
  expect(refusal(["my-app", "-t", "zzz"])).toEqual({
    message: 'No template is named "zzz". Templates: beta, alpha, meal-plan.',
    fix: `${program} --list`,
  });
});

test("a mistyped template with no folder is answered the same way", () => {
  expect(refusal(["-t", "aplha"])).toEqual({
    message: 'No template is named "aplha". Did you mean "alpha"?',
    fix: `${program} --list`,
  });
});

test("an unknown template in a custom catalog lists the same source and ref", () => {
  const from = { repository: "/tmp/field apps", ref: "v1" };
  try {
    plan({ dirs: [], template: "removed", from }, entries, [], false);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    expect(error.fix).toBe(`${program} --list --from '/tmp/field apps' --ref v1`);
    return;
  }
  throw new Error("An unknown template was accepted.");
});

test("two folders offer the template order only when the first names a template", () => {
  expect(refusal(["alpha", "my-app"])).toEqual({
    message: 'create-bricole takes one folder, so "my-app" is not understood.',
    fix: `${program} my-app --template alpha`,
  });
  expect(refusal(["review-folder", "my-app"])).toEqual({
    message: 'create-bricole takes one folder, so "my-app" is not understood.',
    fix: `${program} review-folder`,
  });
});

test("a template name is corrected by bricole's rule, and one shaped like a secret is never printed", () => {
  expect(refusal(["my-app", "-t", "me"]).message).toBe(
    'No template is named "me". Did you mean "meal-plan"?',
  );
  for (const typed of [
    "https://user:first@second@example.test",
    "mypat_short",
    `pat_${"F".repeat(43)}`,
    "a".repeat(41),
  ]) {
    const { message, fix } = refusal(["my-app", "-t", typed]);
    expect(`${message} ${fix}`).not.toMatch(
      /first|second|pat_|FFFF|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/,
    );
  }
});
