import { afterEach, describe, expect, it, vi } from "vitest";
import { accessChecks } from "@/db/schema/ops";
import { ACCESS_KINDS, recordAccessCheck, sanitizeDetails } from "./record";
import { MAX_P95_LAG_SEC, percentile, scheduleLag } from "./scheduleLag";

afterEach(() => vi.unstubAllEnvs());

describe("sanitizeDetails", () => {
  it.each(["apiKey", "refresh_token", "Authorization", "PASSWORD", "sessionCookie", "clientSecret"])(
    "throws for the secret-shaped key %s",
    (key) => {
      expect(() => sanitizeDetails({ [key]: "x" })).toThrow(`unsafe access detail key: ${key}`);
    },
  );

  it("throws for a nested object value", () => {
    expect(() => sanitizeDetails({ info: { a: 1 } })).toThrow(/not a flat value/);
  });

  it("throws for an object inside an array", () => {
    expect(() => sanitizeDetails({ list: [{ a: 1 }] })).toThrow(/not a flat value/);
  });

  it("throws for an array longer than 50 items and accepts exactly 50", () => {
    expect(() => sanitizeDetails({ list: Array.from({ length: 51 }, (_, i) => i) })).toThrow(/more than 50/);
    expect(sanitizeDetails({ list: Array.from({ length: 50 }, (_, i) => i) }).list).toHaveLength(50);
  });

  it("keeps flat numbers, booleans and null unchanged", () => {
    expect(sanitizeDetails({ a: 1.5, b: true, c: null, d: "ok" })).toEqual({ a: 1.5, b: true, c: null, d: "ok" });
  });

  it("redacts a known secret value inside a string", () => {
    const fake = ["fake", "gemini", "value", "1234567890"].join("-");
    vi.stubEnv("GEMINI_API_KEY", fake);
    const out = sanitizeDetails({ note: `provider said ${fake} was rejected` });
    expect(out.note).toBe("provider said [redacted:GEMINI_API_KEY] was rejected");
    expect(JSON.stringify(out)).not.toContain(fake);
  });

  it("redacts secret-shaped strings inside arrays", () => {
    const shaped = "AIza" + "x".repeat(35);
    const out = sanitizeDetails({ notes: [`key ${shaped}`] });
    expect(JSON.stringify(out)).not.toContain(shaped);
    expect(JSON.stringify(out)).toContain("[redacted:google-api-key]");
  });

  it("truncates a 400-character string to 300 characters", () => {
    const out = sanitizeDetails({ note: "a".repeat(400) });
    expect((out.note as string).length).toBe(300);
  });
});

describe("recordAccessCheck", () => {
  it("inserts exactly the sanitised object into access_checks and returns the id", async () => {
    const calls: { table: unknown; values: unknown }[] = [];
    const fake = {
      insert(table: unknown) {
        return {
          values(values: unknown) {
            calls.push({ table, values });
            return { returning: async () => [{ id: "row-1" }] };
          },
        };
      },
    };
    const id = await recordAccessCheck(fake as never, {
      kind: "schedules",
      verdict: "go",
      details: { scheduledRuns: 3, note: "b".repeat(400) },
    });
    expect(id).toBe("row-1");
    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe(accessChecks);
    expect(calls[0].values).toEqual({
      kind: "schedules",
      verdict: "go",
      details: { scheduledRuns: 3, note: "b".repeat(300) },
    });
  });

  it("does not touch the database when the details are unsafe", async () => {
    let touched = false;
    const fake = {
      insert() {
        touched = true;
        return {};
      },
    };
    await expect(
      recordAccessCheck(fake as never, { kind: "gmail", verdict: "go", details: { accessToken: "x" } }),
    ).rejects.toThrow(/unsafe access detail key/);
    expect(touched).toBe(false);
  });

  it("lists the five kinds in display order", () => {
    expect([...ACCESS_KINDS]).toEqual(["alpaca", "alpaca-news", "gmail", "gemini", "schedules"]);
  });
});

describe("scheduleLag", () => {
  it("uses nearest-rank percentiles", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50)).toBe(5);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeNaN();
  });

  it("is partial with no scheduled rows", () => {
    expect(scheduleLag([])).toEqual({ scheduledRuns: 0, p50LagSec: null, p95LagSec: null, verdict: "partial" });
  });

  it("is go when p95 is within 960 seconds and partial above it", () => {
    expect(scheduleLag([100, 733]).verdict).toBe("go");
    expect(scheduleLag([100, MAX_P95_LAG_SEC]).verdict).toBe("go");
    expect(scheduleLag([100, MAX_P95_LAG_SEC + 1]).verdict).toBe("partial");
  });
});
