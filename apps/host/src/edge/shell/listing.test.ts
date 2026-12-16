import { ActorId, ArtifactId } from "@bricole/protocol";
import { describe, expect, test } from "bun:test";
import { renderArtifactPage, type ArtifactPage } from "./artifact";
import {
  asksToList,
  describeScope,
  listingMenuItems,
  renderListingAsk,
  renderListingGrants,
  type ListingBar,
} from "./listing";
import type { ListingAccess, ListingGrantOf } from "../../object/directory/listing-grants";
import { listingAllowPath, listingRevokePath } from "../routes/listing-grants";

// The band that asks, Stop allowing and the Settings rows: which shows when, that every
// form posts to the host's route with the session's CSRF token, and that the publisher's filters
// and titles are escaped wherever they appear in host chrome.

const artifact = ArtifactId.parse(`art_${"q".repeat(26)}`);
const hostile = `"><script>alert(1)</script>`;

const access = (fields: Partial<ListingAccess>): ListingAccess => ({
  declared: null,
  granted: null,
  hostWide: null,
  canGrantEveryone: false,
  ...fields,
});
const bar = (fields: Partial<ListingAccess>): ListingBar => ({
  artifact,
  access: access(fields),
  csrf: "csrf-token-value",
});
const own = (scope: string[]) => ({ scope, hostWide: false });
const everyone = (scope: string[]) => ({ scope, hostWide: true });

describe("asksToList", () => {
  test("only a declared listing asks, and only until a grant of the same scope answers", () => {
    expect(asksToList(access({}))).toBe(false);
    expect(asksToList(access({ granted: own(["team"]) }))).toBe(false);
    expect(asksToList(access({ declared: [] }))).toBe(true);
    expect(asksToList(access({ declared: ["team=design"] }))).toBe(true);
    // Both come canonical from the directory.
    expect(
      asksToList(
        access({
          declared: ["project", "team=design"],
          granted: own(["project", "team=design"]),
        }),
      ),
    ).toBe(false);
    // A republish that asks for more asks again, the old grant answering meanwhile.
    expect(asksToList(access({ declared: [], granted: own(["team=design"]) }))).toBe(true);
    expect(asksToList(access({ declared: ["team=design"], granted: own([]) }))).toBe(true);
  });

  test("a host-wide grant answers as the viewer's own does, and the viewer's own row wins", () => {
    const hostWide = { scope: ["team=design"] };
    expect(
      asksToList(
        access({ declared: ["team=design"], granted: everyone(["team=design"]), hostWide }),
      ),
    ).toBe(false);
    expect(asksToList(access({ declared: ["team=design"], hostWide }))).toBe(false);
    expect(asksToList(access({ declared: ["team=design"], granted: own([]), hostWide }))).toBe(
      true,
    );
  });
});

describe("the band", () => {
  test("posts the declared scope as the directory gave it, with the CSRF token, to the allow route", () => {
    const html = renderListingAsk(bar({ declared: ["project", "team=design"] }));
    expect(html).toContain(`<form class="listing-ask" method="post" action="${listingAllowPath}"`);
    expect(html).toContain('<input type="hidden" name="csrf" value="csrf-token-value">');
    expect(html).toContain(`<input type="hidden" name="artifact" value="${artifact}">`);
    expect(html).toContain(
      `<input type="hidden" name="scope" value="${'["project","team=design"]'.replaceAll('"', "&quot;")}">`,
    );
    expect(html).toContain('<button class="action is-small" type="submit">Allow</button>');
    expect(html).not.toContain("Allow for everyone");
    expect(html).toContain("tagged");
  });

  test("an admin also gets Allow for everyone, a submit of the same form", () => {
    const html = renderListingAsk(bar({ declared: [], canGrantEveryone: true }));
    expect(html).toContain(
      '<button class="secondary is-small" type="submit" name="everyone" value="1">Allow for everyone</button>',
    );
    expect(html).toContain("<strong>all</strong> the artifacts you can open");
  });

  test("says when it asks again, and is gone once the grant matches", () => {
    expect(renderListingAsk(bar({ declared: [], granted: own(["team"]) }))).toContain("now asks");
    expect(renderListingAsk(bar({ declared: ["team"], granted: own(["team"]) }))).toBe("");
    expect(renderListingAsk(bar({}))).toBe("");
  });

  test("escapes every filter and sets each off as a chip", () => {
    const html = renderListingAsk(bar({ declared: [`team=${hostile}`, "!archived", "project"] }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(describeScope(["team=Design", "team=Ops", "project", "!archived"])).toBe(
      'tagged <span class="scope-tag">team: Design</span> or <span class="scope-tag">team: Ops</span> and <span class="scope-tag">project</span> <span class="scope-any">with any value</span> and not tagged <span class="scope-tag">archived</span>',
    );
  });
});

const items = (fields: Partial<ListingAccess>) => listingMenuItems(bar(fields)).join("\n");

describe("Stop allowing", () => {
  test("nothing without a grant", () => {
    expect(listingMenuItems(bar({ declared: [] }))).toEqual([]);
  });

  test("the viewer's own grant is theirs to stop, with the CSRF token", () => {
    const html = items({ granted: own([]) });
    expect(html).toContain(`<form class="menu-form" method="post" action="${listingRevokePath}">`);
    expect(html).toContain('<input type="hidden" name="csrf" value="csrf-token-value">');
    expect(html).toContain("Stop allowing this page to list your artifacts");
    expect(html).not.toContain('name="everyone"');
  });

  test("a host-wide grant is read-only for a member, and says what it still lists", () => {
    const html = items({
      declared: ["team=design"],
      granted: everyone(["team=design"]),
      hostWide: { scope: ["team=design"] },
    });
    expect(html).not.toContain("<form");
    expect(html).toContain("An admin allows this page for everyone");
    expect(html).toContain("team: design");
    const both = items({ declared: [], granted: own([]), hostWide: { scope: [] } });
    expect(both).toContain("Stop allowing this page to list your artifacts");
    expect(both).toContain(
      "An admin also allows this page for everyone, to list all the artifacts you can open.",
    );
  });

  test("an admin stops a host-wide grant with everyone=1", () => {
    const html = items({
      declared: [],
      granted: own([]),
      hostWide: { scope: [] },
      canGrantEveryone: true,
    });
    expect(html).toContain("Stop allowing this page to list your artifacts");
    expect(html).toContain('<input type="hidden" name="everyone" value="1">');
    expect(html).toContain("Stop allowing this page to list artifacts for everyone");
    // Holding both, the admin is told what the host-wide grant still lists.
    expect(html).toContain("An admin also allows this page for everyone");
    expect(
      items({ granted: everyone([]), hostWide: { scope: [] }, canGrantEveryone: true }),
    ).not.toContain("menu-note");
  });

  test("a host-wide grant the page no longer asks for is never named as what remains", () => {
    // The page now asks for everything; the admin's grant was for team=design, so it lists nothing.
    const stale = { declared: [], hostWide: { scope: ["team=design"] } };
    expect(items({ ...stale, granted: own([]) })).not.toContain("An admin");
    expect(items({ ...stale, granted: everyone(["team=design"]) })).toBe("");
    // An admin can still clear it, and allow for everyone what the page asks now.
    const admin = items({ ...stale, granted: own([]), canGrantEveryone: true });
    expect(admin).not.toContain("menu-note");
    expect(admin).toContain("Stop allowing this page to list artifacts for everyone");
    expect(admin).toContain("Allow this page for everyone");
  });

  test("an admin holding only their own grant may allow the page for everyone from More", () => {
    const html = items({
      declared: ["team=design"],
      granted: own(["team=design"]),
      canGrantEveryone: true,
    });
    expect(html).toContain(`<form class="menu-form" method="post" action="${listingAllowPath}">`);
    expect(html).toContain(
      `<input type="hidden" name="scope" value="${'["team=design"]'.replaceAll('"', "&quot;")}"><input type="hidden" name="everyone" value="1">`,
    );
    expect(items({ declared: ["team=design"], granted: own(["team=design"]) })).not.toContain(
      "Allow this page for everyone",
    );
    // Once the host-wide grant answers, there is nothing more to allow.
    expect(
      items({
        declared: ["team=design"],
        granted: own(["team=design"]),
        hostWide: { scope: ["team=design"] },
        canGrantEveryone: true,
      }),
    ).not.toContain("Allow this page for everyone");
  });
});

describe("the artifact page", () => {
  const sam = ActorId.parse(`act_${"a".repeat(26)}`);
  const page = (listing: ListingBar | undefined): string =>
    renderArtifactPage({
      id: artifact,
      path: "/",
      artifactUrl: `https://host.example/a/${artifact}`,
      title: "Home",
      revision: 2,
      actor: { id: sam, label: "Sam Rivera" },
      actions: new Set(["artifact.read"]),
      people: undefined,
      appOrigin: "http://art-q.localhost:8795",
      csrfToken: "csrf-token-value",
      assets: undefined,
      mcp: undefined,
      listing,
    } satisfies ArtifactPage);

  test("the band sits in host chrome before the frame, outside every popover", () => {
    const html = page(bar({ declared: ["team"] }));
    const band = html.indexOf('class="listing-ask"');
    expect(band).toBeGreaterThan(html.indexOf('<main id="main-content"'));
    expect(band).toBeLessThan(html.indexOf("<iframe"));
    expect(html).toContain(".listing-ask {");
  });

  test("Stop allowing is a row of More; without a listing nothing changes", () => {
    const html = page(bar({ granted: own([]) }));
    const menu = html.slice(html.indexOf('id="more-actions"'));
    expect(menu.slice(0, menu.indexOf("</ul>"))).toContain("Stop allowing this page");
    const plain = page(undefined);
    expect(plain).not.toContain("listing-ask");
    expect(plain).not.toContain("Stop allowing");
  });
});

describe("Settings", () => {
  const grant: ListingGrantOf = {
    artifact,
    title: `Family ${hostile}`,
    scope: ["team=design"],
    hostWide: false,
    grantedAt: "2026-11-28T10:00:00.000Z",
  };

  test("each row escapes its title and posts Revoke with the CSRF token, returning to Settings", () => {
    const html = renderListingGrants({ grants: [grant], csrf: "csrf-token-value", admin: false });
    expect(html).not.toContain("<script>");
    expect(html).toContain("Family &quot;&gt;&lt;script&gt;");
    expect(html).toContain(
      `<form class="listing-grant-revoke" method="post" action="${listingRevokePath}">`,
    );
    expect(html).toContain('<input type="hidden" name="csrf" value="csrf-token-value">');
    expect(html).toContain("team: design");
    expect(html).toContain('<input type="hidden" name="return" value="settings">');
    expect(html).toContain("Revoking one stops it at once.");
    expect(html).not.toContain('name="everyone"');
  });

  test("a grant on a page the viewer left is unnamed and still revocable", () => {
    const html = renderListingGrants({
      grants: [{ ...grant, title: null }],
      csrf: "c",
      admin: false,
    });
    expect(html).toContain("An artifact you can no longer open");
    expect(html).not.toContain(`href="/a/${artifact}"`);
    expect(html).toContain('<button class="secondary is-small" type="submit">Revoke');
  });

  test("a host-wide row is read-only for a member and revocable by an admin", () => {
    const hostWide = { ...grant, hostWide: true, scope: [] };
    const member = renderListingGrants({ grants: [hostWide], csrf: "c", admin: false });
    expect(member).toContain("Allowed for everyone by an admin");
    expect(member).not.toContain("<form");
    const admin = renderListingGrants({ grants: [hostWide], csrf: "c", admin: true });
    expect(admin).toContain('<input type="hidden" name="everyone" value="1">');
    expect(admin).toContain("Lists <strong>all</strong> the artifacts you can open");
  });

  test("says what will appear, and that a failed read is only this section", () => {
    expect(renderListingGrants({ grants: [], csrf: "c", admin: false })).toContain(
      "No page can list your artifacts.",
    );
    expect(renderListingGrants({ grants: undefined, csrf: "c", admin: false })).toContain(
      "couldn’t be read just now",
    );
  });
});
