import { expect, test } from "bun:test";
import { ActorId } from "@bricole/protocol";
import {
  toActor,
  toActorListing,
  toConnectionListing,
  toListedArtifact,
  toNamedActor,
} from "./decode";

const id = "act_abcdefghijklmnopqrstuvwxyz";

test("a stored actor row decodes its host role, and whether that role may create", () => {
  expect(toActor({ id, label: "Sam", host_role: "creator" })).toEqual({
    id: ActorId.parse(id),
    label: "Sam",
    canCreate: true,
    hostRole: "creator",
  });
  expect(toActor({ id, label: "Sam", host_role: "admin" })?.canCreate).toBe(true);
  expect(toActor({ id, label: "Sam", host_role: "member" })?.canCreate).toBe(false);
  expect(toActor(undefined)).toBeUndefined();
});

test.each([
  { id, label: "Sam", host_role: "owner" },
  { id, label: "Sam", host_role: null },
  { id, label: "Sam", host_role: 1 },
  { id, label: null, host_role: "member" },
  { id: "act_short", label: "Sam", host_role: "member" },
  { id, label: "Sam" },
])("a corrupt row %p throws instead of becoming an actor", (row) => {
  expect(() => toActor(row)).toThrow();
});

const listed = {
  id,
  label: "Sam",
  host_role: "member",
  created_at: "2026-11-20T12:00:00.000Z",
  disabled_at: null,
};

test("a listed actor row decodes with access_linked as a boolean, its created time and whether it is disabled", () => {
  expect(toActorListing({ ...listed, access_linked: 1 })).toEqual({
    id: ActorId.parse(id),
    label: "Sam",
    canCreate: false,
    hostRole: "member",
    accessLinked: true,
    createdAt: "2026-11-20T12:00:00.000Z",
    disabledAt: null,
  });
  expect(toActorListing({ ...listed, access_linked: 0 }).accessLinked).toBe(false);
  expect(
    toActorListing({ ...listed, access_linked: 0, disabled_at: "2026-11-25T08:00:00.000Z" })
      .disabledAt,
  ).toBe("2026-11-25T08:00:00.000Z");
});

test.each([
  { ...listed, access_linked: 2 },
  { ...listed, access_linked: null },
  { ...listed, access_linked: 1, created_at: null },
  { ...listed, access_linked: 1, created_at: "yesterday" },
  { ...listed, access_linked: 1, created_at: "November 20, 2026" },
  { ...listed, access_linked: 1, created_at: "2026-11-20T07:00:00.000-05:00" },
  { ...listed, access_linked: 1, label: null },
  { ...listed, access_linked: 1, disabled_at: "yesterday" },
])("a corrupt listed row %p throws instead of being listed", (row) => {
  expect(() => toActorListing(row)).toThrow();
});

test.each([
  { access_linked: 0, has_token: 1, kind: "agent" },
  { access_linked: 1, has_token: 1, kind: "person" },
  { access_linked: 1, has_token: 0, kind: "person" },
  // An operator-made actor without a token, such as one a local /auth/dev sign-in uses.
  { access_linked: 0, has_token: 0, kind: "person" },
])(
  "an actor with access_linked $access_linked and has_token $has_token reads as $kind",
  ({ kind, ...flags }) => {
    expect(toNamedActor({ id, label: "Sam", ...flags })).toEqual({
      id: ActorId.parse(id),
      label: "Sam",
      kind,
    });
  },
);

test("a named actor row with an unreadable flag throws", () => {
  expect(() => toNamedActor({ id, label: "Sam", access_linked: 0 })).toThrow();
});

const connection = {
  id: "con_aaaaaaaaaaaaaaaaaaaaaaaaaa",
  client_id: "https://claude.ai/oauth/claude-code-client-metadata",
  client_domain: "claude.ai",
  client_name: "Claude Code",
  redirect_host: "localhost",
  scopes: "bricole:read bricole:write",
  resource: "https://pew.example.com/mcp",
  created_at: "2026-11-23T09:00:00.000Z",
  last_used_at: null,
  revoked_at: null,
  revoked_by: null,
};

test("a stored connection row decodes with its scopes as a list, and never a token", () => {
  expect(toConnectionListing(connection)).toEqual({
    id: "con_aaaaaaaaaaaaaaaaaaaaaaaaaa",
    clientId: "https://claude.ai/oauth/claude-code-client-metadata",
    clientDomain: "claude.ai",
    clientName: "Claude Code",
    redirectHost: "localhost",
    scopes: ["bricole:read", "bricole:write"],
    resource: "https://pew.example.com/mcp",
    createdAt: "2026-11-23T09:00:00.000Z",
    lastUsedAt: null,
    revokedAt: null,
    revokedBy: null,
  } as unknown as ReturnType<typeof toConnectionListing>);
  expect(toConnectionListing({ ...connection, scopes: "" }).scopes).toEqual([]);
});

test.each([
  { ...connection, scopes: "bricole:read bricole:admin" },
  { ...connection, scopes: null },
  { ...connection, revoked_by: "nobody" },
  { ...connection, created_at: null },
])("a corrupt connection row %p throws instead of being listed", (row) => {
  expect(() => toConnectionListing(row)).toThrow();
});

test("a listing row's preview digest becomes the URL that serves it, and no key without one", () => {
  const row = {
    id: "art_abcdefghijklmnopqrstuvwxyz",
    title: "Fictional garden plan",
    revision: 3,
    role: "owner",
    owners: JSON.stringify([{ id, label: "Sam" }]),
    since: "2026-11-28T08:00:00.000Z",
    updated: "2026-11-29T08:00:00.000Z",
  };
  const digest = `sha256:${"ab".repeat(32)}`;
  expect(toListedArtifact({ ...row, preview: digest }).preview).toBe(
    `/api/artifacts/art_abcdefghijklmnopqrstuvwxyz/preview?v=${digest}`,
  );
  expect("preview" in toListedArtifact({ ...row, preview: null })).toBe(false);
});
