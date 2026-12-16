import { describe, expect, spyOn, test } from "bun:test";
import { canSendEmail, signInProvider } from "./provider";

describe("signInProvider", () => {
  test.each(["email", "access", "oidc"] as const)("names %s", (value) => {
    expect(signInProvider({ SIGN_IN_PROVIDER: value })).toBe(value);
  });

  test.each([
    ["unset", undefined],
    ["empty", ""],
    ["unknown", "saml"],
    ["differently cased OIDC", "OIDC"],
    ["differently cased", "Email"],
    ["padded", " access"],
  ])("offers nothing when %s", (_, value) => {
    expect(signInProvider({ SIGN_IN_PROVIDER: value as unknown as string })).toBeUndefined();
  });
});

const withService = (mailEnabled: () => Promise<boolean>) =>
  ({ IDENTITY: { mailEnabled } }) as unknown as Env;

describe("canSendEmail", () => {
  test("is false without the identity Worker", async () => {
    expect(await canSendEmail({} as Env)).toBe(false);
  });

  test.each([true, false])("answers what the identity Worker says: %p", async (enabled) => {
    expect(await canSendEmail(withService(async () => enabled))).toBe(enabled);
  });

  test("is false, and logged, when the call fails", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await canSendEmail(
          withService(async () => {
            throw new Error("service unavailable");
          }),
        ),
      ).toBe(false);
      expect(logged).toHaveBeenCalledTimes(1);
    } finally {
      logged.mockRestore();
    }
  });
});
