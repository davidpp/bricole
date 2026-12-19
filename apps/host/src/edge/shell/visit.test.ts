import { ArtifactId } from "@bricole/protocol";
import { expect, test } from "bun:test";
import { memberPage, openerPage, visitorPage, visitPolicy } from "./visit";

// The share link's pages, rendered with fictional data, and each checked against the policy its
// route sends: a resource the policy refuses would pass curl and fail in the browser.

const artifact = ArtifactId.parse(`art_${"g".repeat(26)}`);
const appOrigin = `http://view-${"g".repeat(26)}.localhost:8787`;
const nonce = "n0nce";

/** The policy's sources for one directive, `default-src` when it names none. */
function sources(policy: string, directive: string): string[] {
  const all = new Map(
    policy.split(";").map((part) => {
      const [name = "", ...values] = part.trim().split(/\s+/);
      return [name, values] as const;
    }),
  );
  return [...(all.get(directive) ?? all.get("default-src") ?? [])];
}

/** Every resource the page loads or runs that `policy` would refuse, as `kind what`. */
function blocked(html: string, policy: string): string[] {
  const out: string[] = [];
  const allows = (directive: string, url: string | undefined, nonced: boolean) => {
    const list = sources(policy, directive);
    if (url === undefined) return nonced && list.includes(`'nonce-${nonce}'`);
    if (url.startsWith("data:")) return list.includes("data:");
    if (url.startsWith("/")) return list.includes("'self'");
    return list.some((source) => url.startsWith(source));
  };
  for (const [, tag, attrs = ""] of html.matchAll(/<(script|style)([^>]*)>/g))
    if (!allows(`${tag}-src`, /src="([^"]+)"/.exec(attrs)?.[1], attrs.includes(`nonce="${nonce}"`)))
      out.push(`${tag} ${attrs}`);
  for (const [, attrs = ""] of html.matchAll(/<link([^>]*)>/g)) {
    const href = /href="([^"]+)"/.exec(attrs)?.[1];
    const directive = attrs.includes('rel="stylesheet"')
      ? "style-src"
      : attrs.includes('as="font"')
        ? "font-src"
        : "img-src";
    if (!allows(directive, href, false)) out.push(`link ${href}`);
  }
  for (const [, src] of html.matchAll(/<img[^>]*\ssrc="([^"]+)"/g))
    if (!allows("img-src", src, false)) out.push(`img ${src}`);
  for (const [, src] of html.matchAll(/<iframe[^>]*\ssrc="([^"]+)"/g))
    if (!allows("frame-src", src, false)) out.push(`iframe ${src}`);
  return out;
}

test("the opener names nothing about the artifact and holds every state the script shows", () => {
  const page = openerPage(nonce);
  expect(page).not.toContain("art_");
  expect(page).toContain("<title>Shared with you · Bricole</title>");
  for (const state of ["opening", "password", "broken", "incomplete", "unreachable"])
    expect(page).toContain(`data-state="${state}"`);
  expect(page).toContain("This link doesn’t work");
  expect(page).toContain("Open the link you were sent");
  expect(page).toContain('autocomplete="current-password"');
  expect(blocked(page, visitPolicy(nonce, "opener"))).toEqual([]);
  // The secret goes only into a POST body to this same address.
  expect(sources(visitPolicy(nonce, "opener"), "connect-src")).toEqual(["'self'"]);
});

test("the skip link on a page that keeps the link moves focus by script, not by the fragment", () => {
  const skip = /<a class="skip-link"[^>]*>/;
  const opener = openerPage(nonce);
  expect(skip.exec(opener)?.[0]).toContain("data-skip-focus");
  expect(opener).toContain('document.querySelectorAll("[data-skip-focus]")');
  const visitor = visitorPage({
    nonce,
    artifact,
    title: "Garden plan",
    path: "/",
    appOrigin,
    assets: undefined,
    signedIn: false,
  });
  expect(skip.exec(visitor)?.[0]).toContain("data-skip-focus");
});

test("a member is sent on to their own page", () => {
  const page = memberPage(nonce, artifact);
  expect(page).toContain(`location.replace("/a/${artifact}")`);
  expect(blocked(page, visitPolicy(nonce, "member"))).toEqual([]);
});

test("the visitor's shell frames the app with no relay, and holds none of a member's controls", () => {
  const page = visitorPage({
    nonce,
    artifact,
    title: "Garden <plan>",
    path: "/beds?row=2",
    appOrigin,
    assets: { scriptSrc: "/assets/shell-abc.js", styleHrefs: ["/assets/shell-abc.css"] },
    signedIn: false,
  });
  const frame = /<iframe[^>]*>/.exec(page)?.[0] ?? "";
  expect(frame).toContain('class="app-frame"');
  expect(frame).toContain('data-relay="off"');
  expect(frame).toContain(`allow="clipboard-write ${appOrigin}"`);
  expect(frame).toContain(`data-visit="/s/${artifact}"`);
  expect(frame).toContain(`data-app-origin="${appOrigin}"`);
  expect(frame).toContain(`src="/a/${artifact}/entry?path=%2Fbeds%3Frow%3D2"`);
  expect(page).toContain("Garden &lt;plan&gt;");
  expect(page).toContain(`href="/auth/sign-in?next=%2Fs%2F${artifact}"`);
  expect(page).toContain("View only");
  const markup = page.replace(/<style[\s\S]*?<\/style>/g, "");
  for (const absent of [
    "bricole-csrf",
    "popovertarget",
    "comments",
    "share-button",
    "More actions",
  ])
    expect(markup).not.toContain(absent);
  expect(blocked(page, visitPolicy(nonce, "visitor", appOrigin))).toEqual([]);
  expect(sources(visitPolicy(nonce, "visitor", appOrigin), "frame-src")).toContain(appOrigin);
});

test("a signed-in visitor without access sees no Sign in", () => {
  const page = visitorPage({
    nonce,
    artifact,
    title: "Garden plan",
    path: "/",
    appOrigin,
    assets: undefined,
    signedIn: true,
  });
  expect(page).not.toContain("/auth/sign-in");
});
