import { expect, test } from "bun:test";
import { renderHistory } from "./revisions";

const list = (from: number) => renderHistory("Avery", "/a/example", "Field notes", 45, from);

test("a long history starts at the head and pages down to revision one", () => {
  const first = list(45);
  expect(first.match(/<li class="list-row">/g)).toHaveLength(20);
  expect(first).toContain(
    'href="/a/example/revisions/45">Revision 45</a> <span class="chip">Current',
  );
  expect(first).toContain('href="/a/example/revisions?from=25">Older revisions');
  const last = list(5);
  expect(last.match(/<li class="list-row">/g)).toHaveLength(5);
  expect(last).toContain('href="/a/example/revisions/1"');
  expect(last).toContain('href="/a/example/revisions?from=25">Newer revisions');
  expect(last).not.toContain("Older revisions");
});
