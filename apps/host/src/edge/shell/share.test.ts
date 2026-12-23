import { ArtifactId } from "@bricole/protocol";
import { defaultLimits } from "@bricole/protocol/limits";
import { expect, test } from "bun:test";
import {
  endOfDay,
  generalAccess,
  readShareForm,
  readWorkspaceForm,
  workspaceAccess,
} from "./share";

const artifact = ArtifactId.parse(`art_${"g".repeat(26)}`);
const secret = "k".repeat(43);
const now = Date.parse("2026-12-01T15:00:00.000Z");
const maxLinkMs = defaultLimits.lifetimes.maxLinkSeconds * 1000;
const off = { enabled: false, url: null, expiresAt: null, password: false, version: 0 };
const on = {
  ...off,
  enabled: true,
  url: `https://host.example/s/${artifact}#${secret}`,
  version: 1,
};

const form = (fields: Record<string, string>) => new Map(Object.entries(fields));
const checked = (html: string) => /value="(\w+)" [^>]*checked/.exec(html)?.[1];

test("an owner sees the three choices with the link's own checked, and the link only while on", () => {
  const closed = generalAccess({ manage: true, artifact, csrf: "c", maxLinkMs, link: off }, now);
  expect(checked(closed)).toBe("private");
  expect(closed).not.toContain("/s/");
  expect(closed).toContain('action="/a/' + artifact + '/link"');
  expect(closed).toContain('name="csrf" value="c"');

  const open = generalAccess({ manage: true, artifact, csrf: "c", maxLinkMs, link: on }, now);
  expect(checked(open)).toBe("link");
  expect(open).toContain(`#${secret}`);
  expect(open).toContain("Reset link");

  const guarded = generalAccess(
    {
      manage: true,
      artifact,
      csrf: "c",
      maxLinkMs,
      link: { ...on, password: true, expiresAt: "2026-12-24T04:59:59.999Z" },
    },
    now,
  );
  expect(checked(guarded)).toBe("password");
  expect(guarded).toContain("A password is set.");
  expect(guarded).toContain("data-has-password");
  expect(guarded).toContain('name="expires" value="on" checked');
  expect(guarded).toContain('min="2026-12-01" max="2027-12-01"');
});

test("a member sees one line, and nothing while only people with access can open it", () => {
  expect(generalAccess({ manage: false, access: "private" })).toBe("");
  expect(generalAccess({ manage: false, access: "link" })).toContain(
    "Anyone with the link can view.",
  );
  const line = generalAccess({ manage: false, access: "password" });
  expect(line).toContain("Anyone with the link and the password can view.");
  expect(line).not.toContain("<form");
});

test("an owner picks what the workspace may do; a member sees one line, and nothing while off", () => {
  for (const [role, value] of [
    [null, "none"],
    ["viewer", "viewer"],
    ["contributor", "contributor"],
  ] as const) {
    const html = workspaceAccess({ manage: true, artifact, csrf: "c", role });
    expect(checked(html)).toBe(value);
    expect(html).toContain('action="/a/' + artifact + '/workspace-access"');
    expect(readWorkspaceForm(form({ role: value }))).toBe(role);
  }
  for (const role of ["owner", "editor", ""])
    expect(readWorkspaceForm(form({ role }))).toBeUndefined();
  expect(readWorkspaceForm(form({}))).toBeUndefined();
  expect(workspaceAccess({ manage: false, role: null })).toBe("");
  const line = workspaceAccess({ manage: false, role: "viewer" });
  expect(line).toContain("Can view.");
  expect(line).not.toContain("<form");
});

test("an expiry is the end of the chosen day where the owner is", () => {
  // getTimezoneOffset() is 300 in Montreal in December: five hours behind UTC.
  expect(new Date(endOfDay("2026-12-23", 300)!).toISOString()).toBe("2026-12-24T04:59:59.999Z");
  expect(new Date(endOfDay("2026-12-23", 0)!).toISOString()).toBe("2026-12-23T23:59:59.999Z");
  expect(endOfDay("23/12/2026", 0)).toBeUndefined();
});

test("the last day the picker offers is one the host accepts, wherever the owner is", () => {
  const max = /max="([\d-]+)"/.exec(
    generalAccess({ manage: true, artifact, csrf: "c", maxLinkMs, link: on }, now),
  )?.[1];
  for (const zone of ["-840", "0", "300", "720"])
    expect(
      readShareForm(form({ access: "link", expires: "on", date: max!, zone }), maxLinkMs, now).ok,
    ).toBe(true);
});

test("the form reads as the change it asks for, or says what to fix", () => {
  expect(readShareForm(form({ intent: "reset" }), maxLinkMs, now)).toEqual({
    ok: true,
    value: { intent: "reset" },
  });
  expect(
    readShareForm(form({ intent: "save", access: "private", expires: "on" }), maxLinkMs, now),
  ).toEqual({
    ok: true,
    value: { intent: "save", access: "private", expiresAt: null },
  });
  expect(
    readShareForm(
      form({ access: "link", expires: "on", date: "2026-12-23", zone: "300" }),
      maxLinkMs,
      now,
    ),
  ).toEqual({
    ok: true,
    value: { intent: "save", access: "link", expiresAt: "2026-12-24T04:59:59.999Z" },
  });
  // A password field the choice hides is not sent on.
  expect(readShareForm(form({ access: "link", password: "hidden-one" }), maxLinkMs, now)).toEqual({
    ok: true,
    value: { intent: "save", access: "link", expiresAt: null },
  });
  expect(
    readShareForm(form({ access: "password", password: "tomato-basil" }), maxLinkMs, now),
  ).toEqual({
    ok: true,
    value: { intent: "save", access: "password", password: "tomato-basil", expiresAt: null },
  });
  expect(readShareForm(form({ access: "password", password: "" }), maxLinkMs, now)).toEqual({
    ok: true,
    value: { intent: "save", access: "password", expiresAt: null },
  });
  for (const bad of [
    form({ access: "everyone" }),
    form({ access: "password", password: "short" }),
    // The operation's own validator: one line, so no CR or LF reaches it from the form either.
    form({ access: "password", password: "tomato\nbasil-seed" }),
    form({ access: "password", password: "tomato\rbasil-seed" }),
    form({ access: "link", expires: "on", date: "2026-11-30" }),
    form({ access: "link", expires: "on", date: "2028-01-01" }),
    form({ access: "link", expires: "on" }),
  ])
    expect(readShareForm(bad, maxLinkMs, now).ok).toBe(false);
});

test("saving with the expiry's day untouched keeps its instant, not the end of that day", () => {
  const stored = "2026-12-23T18:30:00.000Z";
  const card = generalAccess(
    { manage: true, artifact, csrf: "c", maxLinkMs, link: { ...on, expiresAt: stored } },
    now,
  );
  expect(card).toContain(`name="kept" value="${stored}"`);
  expect(card).toContain('name="kept-day" value="2026-12-23"');
  const kept = { access: "link", expires: "on", kept: stored, "kept-day": "2026-12-23" };
  expect(readShareForm(form({ ...kept, date: "2026-12-23", zone: "300" }), maxLinkMs, now)).toEqual(
    {
      ok: true,
      value: { intent: "save", access: "link", expiresAt: stored },
    },
  );
  // A day the owner changed ends at the end of that day.
  expect(readShareForm(form({ ...kept, date: "2026-12-24", zone: "300" }), maxLinkMs, now)).toEqual(
    {
      ok: true,
      value: { intent: "save", access: "link", expiresAt: "2026-12-25T04:59:59.999Z" },
    },
  );
  // Turning the expiry off still removes it.
  expect(
    readShareForm(form({ access: "link", kept: stored, "kept-day": "2026-12-23" }), maxLinkMs, now),
  ).toEqual({
    ok: true,
    value: { intent: "save", access: "link", expiresAt: null },
  });
});

test("an installation's lifetimes.maxLinkSeconds bounds the picker and the form alike", () => {
  const week = 7 * 24 * 60 * 60 * 1000;
  const html = generalAccess({ manage: true, artifact, csrf: "c", maxLinkMs: week, link: on }, now);
  expect(html).toContain(`data-max-ahead="${week}"`);
  expect(html).toContain('max="2026-12-07"');
  expect(
    readShareForm(form({ access: "link", expires: "on", date: "2026-12-07" }), week, now).ok,
  ).toBe(true);
  expect(
    readShareForm(form({ access: "link", expires: "on", date: "2026-12-09" }), week, now),
  ).toEqual({
    ok: false,
    message: "Choose an expiry date from today to 7 days from now.",
  });
});

test("an unchanged expiry past a lowered maxLinkSeconds is kept, for the operation to keep", () => {
  const day = 24 * 60 * 60 * 1000;
  const stored = "2026-12-24T04:59:59.999Z";
  expect(
    readShareForm(
      form({
        access: "link",
        expires: "on",
        date: "2026-12-23",
        kept: stored,
        "kept-day": "2026-12-23",
      }),
      day,
      now,
    ),
  ).toEqual({ ok: true, value: { intent: "save", access: "link", expiresAt: stored } });
});
