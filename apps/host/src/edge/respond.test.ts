import { expect, test } from "bun:test";
import { acceptsHtml } from "./respond";

test.each([
  "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "TEXT/HTML",
  "Text/Html; charset=utf-8",
  "application/json;q=0.5, text/html",
  "text/html;q=0.5, application/json;q=0.5",
])("a page for %p", (accept) => {
  expect(acceptsHtml(accept)).toBe(true);
});

test.each([
  undefined,
  "",
  "*/*",
  "text/*",
  "application/json",
  "application/json, text/html;q=0",
  "application/json, TEXT/HTML; Q=0",
  "text/html;q=0.0",
  "application/json, text/html;q=0.9",
  "text/html;q=abc",
  "text/htmlx",
])("JSON for %p", (accept) => {
  expect(acceptsHtml(accept)).toBe(false);
});
