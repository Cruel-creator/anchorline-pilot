import { describe, expect, it } from "vitest";
import { SECRET_ENV_NAMES, redactSecrets, safeErrorText } from "./redact";

// Fake secrets are assembled at runtime: the hygiene scanner flags key-shaped literals.
const fakeCron = "c0ffee".repeat(6);
const fakeGoogleKey = "AI" + "za" + "B".repeat(35);
const fakeClientSecret = "GOC" + "SPX-" + "x".repeat(24);
const fakeRefresh = "1/" + "/0" + "r".repeat(30);
const fakePgUrl = "post" + "gres://" + "neon_user" + ":" + "p4ssw0rd" + "@" + "host.example.test/db";
const fakeAlpaca = "P" + "K" + "A".repeat(18);

describe("redactSecrets", () => {
  it("replaces secret env values with a named marker", () => {
    const src = { CRON_SECRET: fakeCron, ALPACA_SECRET_KEY: "alpaca-secret-value" };
    const out = redactSecrets(`failed with ${fakeCron} and alpaca-secret-value ok`, src);
    expect(out).toBe("failed with [redacted:CRON_SECRET] and [redacted:ALPACA_SECRET_KEY] ok");
  });

  it("replaces every occurrence", () => {
    const out = redactSecrets(`${fakeCron} ${fakeCron}`, { CRON_SECRET: fakeCron });
    expect(out).toBe("[redacted:CRON_SECRET] [redacted:CRON_SECRET]");
  });

  it("redacts secret-shaped strings that are not in the environment", () => {
    const out = redactSecrets(
      [fakeGoogleKey, fakeClientSecret, fakeRefresh, fakePgUrl, fakeAlpaca].join(" | "),
      {},
    );
    expect(out).toContain("[redacted:google-api-key]");
    expect(out).toContain("[redacted:google-oauth-client-secret]");
    expect(out).toContain("[redacted:google-refresh-token]");
    expect(out).toContain("[redacted:postgres-url-with-password]");
    expect(out).toContain("[redacted:alpaca-key-id]");
    expect(out).not.toContain("p4ssw0rd");
    expect(out).not.toContain(fakeGoogleKey);
  });

  it("ignores env values shorter than 8 characters", () => {
    const out = redactSecrets("token is short12 here", { CRON_SECRET: "short12" });
    expect(out).toBe("token is short12 here");
    expect(redactSecrets("abcdefgh", { CRON_SECRET: "abcdefgh" })).toBe("[redacted:CRON_SECRET]");
  });

  it("covers the documented secret variable names", () => {
    expect(SECRET_ENV_NAMES).toEqual(
      expect.arrayContaining([
        "CRON_SECRET",
        "ALPACA_KEY_ID",
        "ALPACA_SECRET_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_CLIENT_SECRET",
        "GMAIL_REFRESH_TOKEN",
        "DATABASE_URL",
        "DATABASE_URL_UNPOOLED",
        "PGPASSWORD",
      ]),
    );
  });
});

describe("safeErrorText", () => {
  it("prefixes the error name and redacts the message", () => {
    const err = new TypeError(`bad call with ${fakeCron}`);
    expect(safeErrorText(err, { CRON_SECRET: fakeCron })).toBe("TypeError: bad call with [redacted:CRON_SECRET]");
  });

  it("truncates to 500 characters", () => {
    const text = safeErrorText(new Error("x".repeat(2000)), {});
    expect(text.length).toBe(500);
  });

  it("handles non-Error values", () => {
    expect(safeErrorText("plain failure", {})).toBe("Error: plain failure");
  });
});
