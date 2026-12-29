import { describe, expect, test } from "bun:test";
import {
  ceilings,
  defaultLimits,
  derived,
  fixed,
  inlineByteCost,
  formatBytes,
  formatDuration,
  formatLimit,
  manifestEntryBytes,
  policy,
  resolveLimits,
  rpcEnvelopeBytes,
  type PolicyLimit,
} from "./limits";
import { limits as manifestLimits } from "./manifest";
import { ToolRegistry } from "./tools";

const refused = (overrides: unknown) => {
  const resolved = resolveLimits(overrides);
  if (resolved.ok) throw new Error("expected issues");
  return resolved.issues;
};

const accepted = (overrides: unknown) => {
  const resolved = resolveLimits(overrides);
  if (!resolved.ok) throw new Error(JSON.stringify(resolved.issues));
  return resolved.limits;
};

describe("defaults", () => {
  test("no overrides, or an empty block, resolve to every default", () => {
    expect(accepted(undefined)).toEqual(defaultLimits);
    expect(accepted({})).toEqual(defaultLimits);
    expect(accepted({ publish: {} })).toEqual(defaultLimits);
    expect(defaultLimits.publish.fileBytes).toBe(policy.publish.fileBytes.default);
  });

  test("the defaults and every resolved set are frozen, so no caller can change another's", () => {
    expect(() => {
      (defaultLimits.publish as { fileBytes: number }).fileBytes = 1;
    }).toThrow();
    expect(Object.isFrozen(accepted({ publish: { fileBytes: 1 } }).publish)).toBe(true);
    expect(defaultLimits.publish.fileBytes).toBe(policy.publish.fileBytes.default);
  });

  test("passing every default back explicitly is accepted unchanged", () => {
    expect(accepted(structuredClone(defaultLimits))).toEqual(defaultLimits);
  });

  test("the publish defaults equal today's compiled limits, and the statement ceiling too", () => {
    expect(defaultLimits.publish).toEqual({
      fileBytes: manifestLimits.fileBytes,
      largeFileBytes: 0,
      filesPerRevision: manifestLimits.filesPerRevision,
      revisionBytes: manifestLimits.revisionBytes,
      artifactBytes: manifestLimits.artifactBytes,
      inlineBytes: manifestLimits.inlineBytes,
    });
    expect(ceilings.doStatementBytes.value).toBe(manifestLimits.statementBytes);
  });

  test("every max names a ceiling, a derived or fixed bound or another policy key, in the same unit", () => {
    for (const [group, keys] of Object.entries(policy))
      for (const [key, limit] of Object.entries(keys as Record<string, PolicyLimit>)) {
        if (limit.max === undefined) continue;
        const [scope, name] = limit.max.split(".") as [string, string];
        const target =
          scope === "ceilings"
            ? ceilings[name as keyof typeof ceilings]
            : scope === "derived"
              ? derived[name as keyof typeof derived]
              : scope === "fixed"
                ? fixed[name as keyof typeof fixed]
                : (policy as Record<string, Record<string, PolicyLimit>>)[scope]?.[name];
        expect(target, `${group}.${key} → ${limit.max}`).toBeDefined();
        expect(target!.unit, `${group}.${key} → ${limit.max}`).toBe(limit.unit);
      }
  });

  test("every ceiling says where it is known from and when that was read", () => {
    for (const ceiling of Object.values(ceilings)) {
      expect(ceiling.source).toStartWith("https://");
      expect(ceiling.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isSafeInteger(ceiling.value)).toBe(true);
    }
  });
});

describe("keys and values", () => {
  test("an unknown group or key is refused by path", () => {
    expect(refused({ storage: {} })).toEqual([
      { path: ["storage"], message: expect.stringContaining("is not a limit group") },
    ]);
    expect(refused({ publish: { fileSize: 1 } })).toEqual([
      { path: ["publish", "fileSize"], message: expect.stringContaining("is not a publish limit") },
    ]);
    expect(refused({ publish: { toString: 1 } })[0]!.path).toEqual(["publish", "toString"]);
    expect(refused({ constructor: {} })[0]!.path).toEqual(["constructor"]);
  });

  test("the local-development session is not an installation's to set", () => {
    expect(refused({ lifetimes: { devSessionSeconds: 3600 } })).toEqual([
      {
        path: ["lifetimes", "devSessionSeconds"],
        message: expect.stringContaining("is not a lifetimes limit"),
      },
    ]);
  });

  test("a value that is not a whole number at or above its minimum is refused", () => {
    for (const value of [1.5, "25", null, Number.NaN, 2 ** 53, 0, -1])
      expect(refused({ lifetimes: { sessionSeconds: value } })).toEqual([
        {
          path: ["lifetimes", "sessionSeconds"],
          message: "must be a whole number of seconds, at least 1",
        },
      ]);
    expect(refused({ publish: { filesPerRevision: 1.5 } })[0]!.message).toBe(
      "must be a whole number, at least 1",
    );
    expect(
      accepted({ throttles: { passwordFreeFailures: 0 } }).throttles.passwordFreeFailures,
    ).toBe(0);
  });

  test("a block or group that is not an object is refused", () => {
    expect(refused(null)[0]!.path).toEqual([]);
    expect(refused([])[0]!.path).toEqual([]);
    expect(refused({ publish: 5 })[0]!.path).toEqual(["publish"]);
  });

  test("an override changes only its key", () => {
    const limits = accepted({ retention: { logEntries: 50 } });
    expect(limits.retention.logEntries).toBe(50);
    expect({ ...limits, retention: { ...limits.retention, logEntries: 1000 } }).toEqual(
      defaultLimits,
    );
  });
});

describe("bounds", () => {
  const rpc = ceilings.rpcMessageBytes.value;
  const payload = derived.rpcPayloadBytes.value;
  const storage = ceilings.doStorageBytes.value;

  test("revisionBytes may equal artifactBytes, not exceed it, which is checked after overrides", () => {
    const artifactBytes = defaultLimits.publish.artifactBytes;
    expect(accepted({ publish: { revisionBytes: artifactBytes } }).publish.revisionBytes).toBe(
      artifactBytes,
    );
    expect(refused({ publish: { revisionBytes: artifactBytes + 1 } })).toEqual([
      {
        path: ["publish", "revisionBytes"],
        message: "is 1,073,741,825 bytes, more than publish.artifactBytes, 1 GiB",
      },
    ]);
    expect(refused({ publish: { artifactBytes: 1000, revisionBytes: 1001 } })[0]!.path).toEqual([
      "publish",
      "revisionBytes",
    ]);
  });

  test("artifactBytes may reach a Durable Object's storage, not pass it", () => {
    expect(
      accepted({ publish: { artifactBytes: storage, revisionBytes: 1 } }).publish.artifactBytes,
    ).toBe(storage);
    expect(refused({ publish: { artifactBytes: storage + 1 } })).toEqual([
      {
        path: ["publish", "artifactBytes"],
        message: "is 10,000,000,001 bytes, more than ceilings.doStorageBytes, 10 GB",
      },
    ]);
  });

  test("fileBytes may fill one RPC message less its envelope, not pass it", () => {
    expect(payload).toBe(rpc - rpcEnvelopeBytes);
    expect(payload).toBeLessThan(rpc);
    expect(accepted({ publish: { fileBytes: payload } }).publish.fileBytes).toBe(payload);
    expect(refused({ publish: { fileBytes: payload + 1 } })).toEqual([
      {
        path: ["publish", "fileBytes"],
        message: "is 33,488,897 bytes, more than derived.rpcPayloadBytes, 32,704 KiB",
      },
    ]);
    expect(refused({ publish: { fileBytes: rpc } })[0]!.path).toEqual(["publish", "fileBytes"]);
  });

  test("a publish request's entries and inline text as UTF-16 fit one RPC payload together", () => {
    const inline = inlineByteCost * defaultLimits.publish.inlineBytes;
    const room = Math.floor((payload - inline) / manifestEntryBytes);
    expect(accepted({ publish: { filesPerRevision: room } }).publish.filesPerRevision).toBe(room);
    const issues = refused({ publish: { filesPerRevision: room + 1 } });
    expect(issues).toEqual([
      {
        path: ["publish"],
        message: expect.stringContaining(
          "more than one RPC message's payload, derived.rpcPayloadBytes",
        ),
      },
    ]);
    expect(issues[0]!.message).toStartWith(
      "filesPerRevision × 2 KiB per manifest entry plus inlineBytes × 2, inline text serialized as UTF-16, is ",
    );

    // At the exact boundary: inline text, two bytes each, fills what the entries leave.
    const files = 1000;
    const exact = (payload - files * manifestEntryBytes) / inlineByteCost;
    expect(Number.isInteger(exact)).toBe(true);
    expect(
      accepted({ publish: { filesPerRevision: files, inlineBytes: exact } }).publish.inlineBytes,
    ).toBe(exact);
    expect(refused({ publish: { filesPerRevision: files, inlineBytes: exact + 1 } })).toHaveLength(
      1,
    );
  });

  test("the row and CPU ceilings bound their keys too", () => {
    expect(
      accepted({ retention: { logEntries: 1, logMessageBytes: 8_000_000 } }).retention
        .logMessageBytes,
    ).toBe(8_000_000);
    expect(refused({ retention: { logEntries: 1, logMessageBytes: 8_000_001 } })[0]!.message).toBe(
      "is 8,000,001 bytes, more than ceilings.doRowBytes, 8 MB",
    );
    expect(accepted({ throttles: { probeCpuMs: 30_000 } }).throttles.probeCpuMs).toBe(30_000);
    expect(refused({ throttles: { probeCpuMs: 30_001 } })[0]!.message).toBe(
      "is 30,001 ms, more than ceilings.loaderCpuDefaultMs, 30 seconds",
    );
  });

  test("a facet's held log entries must cross in one RPC message", () => {
    // 1,000 entries of 2 × 17,000 bytes plus 1 KiB each: 35,024,000 bytes, past 32,704 KiB.
    expect(refused({ retention: { logMessageBytes: 17_000 } })).toEqual([
      {
        path: ["retention"],
        message: expect.stringContaining("more than one RPC message's payload"),
      },
    ]);
    expect(accepted({ retention: { logMessageBytes: 17_000, logEntries: 500 } })).toBeDefined();
    expect(accepted({ retention: { logMessageBytes: 15_000 } })).toBeDefined();
  });

  test("a lifetime the host cannot honour is refused: an OAuth token under a minute, a link under a day, a log message under its marker", () => {
    for (const key of ["oauthAccessSeconds", "oauthRefreshIdleSeconds"])
      expect(refused({ lifetimes: { [key]: 59 } })[0]!.message).toBe(
        "must be a whole number of seconds, at least 60",
      );
    expect(accepted({ lifetimes: { oauthAccessSeconds: 60 } }).lifetimes.oauthAccessSeconds).toBe(
      60,
    );
    expect(refused({ lifetimes: { maxLinkSeconds: 86_399 } })).toHaveLength(1);
    expect(refused({ retention: { logMessageBytes: 63 } })).toHaveLength(1);
  });

  test("a wait past the throttle's hour, a probe past the registry and a lifetime past Date's range are refused", () => {
    expect(refused({ throttles: { passwordLongestWaitSeconds: 3601 } })[0]!.message).toBe(
      "is 3,601 seconds, more than fixed.passwordWindowSeconds, 1 hour",
    );
    expect(refused({ throttles: { passwordFirstWaitSeconds: 3601 } })).toHaveLength(1);
    expect(accepted({ throttles: { passwordLongestWaitSeconds: 3600 } })).toBeDefined();
    expect(refused({ throttles: { probeTools: 101 } })[0]!.message).toBe(
      "is 101, more than fixed.registryTools, 100",
    );
    expect(ToolRegistry.safeParse(Array.from({ length: 101 }, () => ({}))).success).toBe(false);
    const longest = derived.durationSeconds.value;
    expect(new Date(Date.now() + longest * 1000).getTime()).not.toBeNaN();
    expect(new Date(Date.now() - longest * 1000).getTime()).not.toBeNaN();
    expect(accepted({ retention: { logAgeSeconds: longest } })).toBeDefined();
    for (const [group, key] of [
      ["retention", "logAgeSeconds"],
      ["lifetimes", "visitSeconds"],
      ["throttles", "codeExpirySeconds"],
    ] as const)
      expect(refused({ [group]: { [key]: 10_000_000_000_000 } })[0]!.message).toContain(
        "more than derived.durationSeconds",
      );
    // Every lifetime or age in seconds has a bound.
    for (const keys of Object.values(policy))
      for (const limit of Object.values(keys as Record<string, PolicyLimit>))
        if (limit.unit === "seconds") expect(limit.max).toBeDefined();
  });

  test("every bound broken is reported at once", () => {
    expect(
      refused({ publish: { fileBytes: rpc + 1, artifactBytes: storage + 1 } }).map((issue) =>
        issue.path.join("."),
      ),
    ).toEqual(["publish.fileBytes", "publish.artifactBytes"]);
  });
});

describe("formatters", () => {
  test("bytes are stated in the largest whole unit, binary or decimal, never rounded", () => {
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MiB");
    expect(formatBytes(1024 ** 3)).toBe("1 GiB");
    expect(formatBytes(2048)).toBe("2 KiB");
    expect(formatBytes(100_000)).toBe("100 KB");
    expect(formatBytes(10_000_000_000)).toBe("10 GB");
    expect(formatBytes(1500)).toBe("1,500 bytes");
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(0)).toBe("0 bytes");
  });

  test("durations are stated in the largest whole unit", () => {
    expect(formatDuration(7 * 86_400)).toBe("7 days");
    expect(formatDuration(86_400)).toBe("1 day");
    expect(formatDuration(43_200)).toBe("12 hours");
    expect(formatDuration(900)).toBe("15 minutes");
    expect(formatDuration(90)).toBe("90 seconds");
    expect(formatDuration(1)).toBe("1 second");
  });

  test("each unit formats", () => {
    expect(formatLimit(2000, "milliseconds")).toBe("2 seconds");
    expect(formatLimit(1500, "milliseconds")).toBe("1,500 ms");
    expect(formatLimit(5000, "count")).toBe("5,000");
    expect(formatLimit(255, "characters")).toBe("255 characters");
  });
});
