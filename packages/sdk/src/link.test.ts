import { expect, test } from "bun:test";
import { linkTo } from "./link";

const id = `art_${"q7".repeat(13)}`;
const host = "https://pew.example.invalid";

test("a reference opens the artifact's shell on the host", () => {
  expect(linkTo(host, `bricole://${id}`)).toBe(`${host}/a/${id}`);
  expect(linkTo("http://localhost:8787", `bricole://${id}`)).toBe(`http://localhost:8787/a/${id}`);
});

test("a reference to a thing opens its artifact", () => {
  expect(linkTo(host, `bricole://${id}/book.12:a-b`)).toBe(`${host}/a/${id}`);
});

test("anything else is no reference", () => {
  for (const ref of [
    "",
    id,
    `/a/${id}`,
    `https://evil.example/a/${id}`,
    `patente://${id}`,
    `bricole://${id}/`,
    `bricole://${id.toUpperCase()}`,
    `bricole://art_short`,
    `bricole://${id}/../x`,
    `bricole://${id}/a/b`,
    `bricole://x@${id}`,
    `bricole://${id}?next=//evil.example`,
    ` bricole://${id}`,
  ])
    expect(linkTo(host, ref)).toBeUndefined();
});

test("a thing's key follows the protocol's EntityKey: 1 to 128 characters", () => {
  expect(linkTo(host, `bricole://${id}/k`)).toBe(`${host}/a/${id}`);
  expect(linkTo(host, `bricole://${id}/${"k".repeat(128)}`)).toBe(`${host}/a/${id}`);
  expect(linkTo(host, `bricole://${id}/${"k".repeat(129)}`)).toBeUndefined();
});
