import { expect, test } from "bun:test";
import { delegatedToken } from "@bricole/protocol";
import { masked } from "./errors";
import { nearest, nearestOption, optionName, pasted, shown, whyMasked } from "./typed";

test("a typed argument is masked whole: a password or query holding a space is never printed", () => {
  expect(shown("https://user:two words@host.test/file")).toBe("https://host.test/file");
  expect(shown("https://host.test/a?q=one two#three four")).toBe("https://host.test/a");
  // A token anywhere hides the whole argument, even where the URL's query would drop it.
  expect(shown("https://host.test/a?token=pat_first secondHalf")).toBe("(hidden)");
  expect(shown("https://host.test/a?sig=" + "a".repeat(40))).toBe("(hidden)");
  for (const typed of [
    "https://user:two words@host.test/file",
    "https://host.test/a?token=pat_first secondHalf",
  ])
    expect(pasted(typed)).toBe("\u0000hidden\u0000");
});

test("an option's name ends at its = only when it is a plain name, so a URL is masked whole", () => {
  expect(optionName("--title=pat_first")).toBe("--title");
  expect(optionName("-h=x")).toBe("-h");
  expect(optionName("--confg")).toBe("--confg");
  for (const word of [
    "--https://u:Canary=two@host.test/file",
    "-https://u:Canary=two@host.test/file",
    "--x://host.test/a?q=secret",
  ]) {
    expect(optionName(word)).toBe(word);
    expect(nearestOption(word, ["--https", "--x", "--help"])).toBeUndefined();
    expect(shown(optionName(word))).not.toMatch(/Canary|two|secret/);
  }
});

test("a refusal says why a value is masked without quoting any of it", () => {
  expect(whyMasked("compat_layer")).toBe("holds the prefix of a Bricole token");
  expect(whyMasked("a".repeat(40))).toBe(
    "holds a run of 40 or more letters, digits, _ or -, as a token does",
  );
  expect(whyMasked("https://u:p@host.test")).toBe(
    "reads as a URL with a user, password, query or fragment",
  );
  expect(whyMasked("bell\u0007")).toBe("holds a control character");
  expect(whyMasked("a b ".repeat(31))).toBe("is over 120 characters");
  expect(whyMasked("field-station")).toBeUndefined();
  for (const value of ["compat_layer", "a".repeat(40), "https://u:p@host.test", "x".repeat(121)])
    expect(shown(value)).not.toBe(value);
});

test("an uppercase typo is corrected as its lowercase is", () => {
  expect(nearest("DEPLOY", ["deploy", "check"])).toBe("deploy");
  expect(nearest("Chek", ["deploy", "check"])).toBe("check");
  expect(nearestOption("-V", ["-h", "-v"])).toBe("-v");
  expect(nearestOption("--LIST", ["--list", "--json"])).toBe("--list");
});

test("an option is matched by its name, so the dashes every option shares never make a match", () => {
  const options = ["--config", "--new", "--json", "--help", "--version"];
  expect(nearestOption("--confg", options)).toBe("--config");
  expect(nearestOption("--bad", options)).toBeUndefined();
  expect(nearestOption("-hel", options)).toBe("--help");
  expect(nearest("--bad", options)).toBe("--new");
});

test("a sign-in token is hidden whole, in a word or a URL; an actor ID alone stays visible", () => {
  const actor = "act_abcdefghijklmnopqrstuvwxyz";
  const token = `${actor}:Grant0123456789ab:Secret0123456789abcdefghijklmnop`;
  for (const typed of [token, `x${token}y`, `https://host.test/${token}`, `say ${token} twice`]) {
    expect(shown(typed)).toBe("(hidden)");
    expect(whyMasked(typed)).toBe("holds a Bricole sign-in token");
    expect(pasted(typed)).toBe("\u0000hidden\u0000");
  }
  for (const visible of [actor, `${actor}:x`, `grant --actor ${actor}`]) {
    expect(shown(visible)).toBe(visible);
    expect(whyMasked(visible)).toBeUndefined();
  }
});

test("masked hides a whole sign-in token in running text, wherever it sits", () => {
  const token = "act_abcdefghijklmnopqrstuvwxyz:Grant0:Secret0";
  // A word before it long enough to read as a token's body would otherwise stop at the first colon.
  expect(masked(`Bearer_value_for_the_header_${token} was refused.`)).toBe(
    "Bearer_value_for_the_header_(hidden) was refused.",
  );
  expect(masked(`Sign-in ${token} has ended.`)).toBe("Sign-in (hidden) has ended.");
  expect(masked(`See https://bricole.example.invalid/cb?code=${token}&next=1 now.`)).toBe(
    "See https://bricole.example.invalid/cb?code=(hidden)&next=1 now.",
  );
  expect(masked("act_abcdefghijklmnopqrstuvwxyz granted")).toBe(
    "act_abcdefghijklmnopqrstuvwxyz granted",
  );
});

test("every token shape the host accepts as a sign-in is hidden whole", () => {
  // A fixed sequence, so a failure names the same token on every run.
  let seed = 1;
  const next = (below: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % below;
  };
  const word = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
  const run = (alphabet: string, length: number) =>
    Array.from({ length }, () => alphabet[next(alphabet.length)]).join("");
  const tokens = [
    `act_${"a".repeat(26)}:g:s`,
    `act_${"7".repeat(26)}:${"-".repeat(64)}:${"_".repeat(256)}`,
    `act_${"z".repeat(26)}:_:-`,
  ];
  for (let index = 0; index < 500; index++)
    tokens.push(
      `act_${run("abcdefghijklmnopqrstuvwxyz234567", 26)}:${run(word, 1 + next(64))}:${run(word, 1 + next(256))}`,
    );
  for (const token of tokens) {
    expect(delegatedToken.test(token)).toBe(true);
    expect({ token, masked: masked(token), shown: shown(token) }).toEqual({
      token,
      masked: "(hidden)",
      shown: "(hidden)",
    });
    expect({ token, inText: masked(`Bearer ${token}, refused.`) }).toEqual({
      token,
      inText: "Bearer (hidden), refused.",
    });
    expect(pasted(token)).toBe("\u0000hidden\u0000");
  }
});
