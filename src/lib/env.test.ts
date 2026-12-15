import { describe, expect, it } from "vitest";
import {
  EnvError,
  checkEnvSection,
  getAlpacaEnv,
  getCronEnv,
  getDbEnv,
  getGeminiEnv,
  getMailEnv,
  getPublicEnv,
} from "./env";

const GOOD_CRON = "a".repeat(32);

describe("env sections", () => {
  it("lists missing variable names in an EnvError", () => {
    try {
      getAlpacaEnv({});
      throw new Error("expected EnvError");
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      const e = err as EnvError;
      expect(e.missing.sort()).toEqual(["ALPACA_BASE_URL", "ALPACA_KEY_ID", "ALPACA_SECRET_KEY"]);
      expect(e.message).toContain("ALPACA_KEY_ID");
    }
  });

  it("rejects a too-short CRON_SECRET without echoing the value", () => {
    const supplied = "short-secret";
    expect(() => getCronEnv({ CRON_SECRET: supplied })).toThrow(EnvError);
    try {
      getCronEnv({ CRON_SECRET: supplied });
    } catch (err) {
      expect((err as Error).message).toContain("CRON_SECRET");
      expect((err as Error).message).not.toContain(supplied);
    }
  });

  it("rejects a valid CRON_SECRET with a trailing newline and does not echo it", () => {
    const supplied = GOOD_CRON + "\n";
    try {
      getCronEnv({ CRON_SECRET: supplied });
      throw new Error("expected EnvError");
    } catch (err) {
      expect(err).toBeInstanceOf(EnvError);
      expect((err as Error).message).toContain("CRON_SECRET");
      expect((err as Error).message).not.toContain(GOOD_CRON);
    }
    expect(getCronEnv({ CRON_SECRET: GOOD_CRON }).CRON_SECRET).toBe(GOOD_CRON);
  });

  it("rejects the vercel env pull [SENSITIVE] placeholder", () => {
    const alpaca = { ALPACA_KEY_ID: "[SENSITIVE]", ALPACA_SECRET_KEY: "real-looking", ALPACA_BASE_URL: "https://paper-api.alpaca.markets" };
    expect(() => getAlpacaEnv(alpaca)).toThrow(EnvError);
    try {
      getAlpacaEnv(alpaca);
    } catch (err) {
      expect((err as EnvError).missing).toEqual(["ALPACA_KEY_ID"]);
    }
    expect(() => getCronEnv({ CRON_SECRET: "[SENSITIVE]" })).toThrow(EnvError);
    expect(
      checkEnvSection("core", { ALPACA_KEY_ID: "[SENSITIVE]" }).find((r) => r.name === "ALPACA_KEY_ID")?.state,
    ).toBe("invalid");
  });

  it("applies model defaults", () => {
    const env = getGeminiEnv({ GEMINI_API_KEY: "x" });
    expect(env.CLASSIFIER_MODEL).toBe("gemini-3.5-flash-lite");
    expect(env.WRITER_MODEL).toBe("gemini-4-hydrogen");
    const over = getGeminiEnv({ GEMINI_API_KEY: "x", CLASSIFIER_MODEL: "m1" });
    expect(over.CLASSIFIER_MODEL).toBe("m1");
  });

  it("treats DATABASE_URL_UNPOOLED as optional", () => {
    expect(getDbEnv({ DATABASE_URL: "x" }).DATABASE_URL_UNPOOLED).toBeUndefined();
    expect(() => getDbEnv({})).toThrow(EnvError);
  });

  it("validates mail addresses and the public URL shape", () => {
    expect(() => getMailEnv({ OWNER_CC_EMAIL: "nope", PILOT_SENDER_EMAIL: "a@b.co" })).toThrow(EnvError);
    expect(getMailEnv({ OWNER_CC_EMAIL: "a@b.co", PILOT_SENDER_EMAIL: "c@d.co" }).OWNER_CC_EMAIL).toBe("a@b.co");
    expect(getPublicEnv({ PUBLIC_BASE_URL: "https://anchorline-pilot.vercel.app" }).PUBLIC_BASE_URL).toBeTruthy();
    expect(getPublicEnv({ PUBLIC_BASE_URL: "https://anchorline-pilot.vercel.app/" }).PUBLIC_BASE_URL).toBeTruthy();
    expect(() => getPublicEnv({ PUBLIC_BASE_URL: "http://anchorline-pilot.vercel.app" })).toThrow(EnvError);
    expect(() => getPublicEnv({ PUBLIC_BASE_URL: "https://x.vercel.app/some/path" })).toThrow(EnvError);
  });
});

describe("checkEnvSection", () => {
  it("reports present, missing and invalid states by name only", () => {
    const report = checkEnvSection("core", {
      DATABASE_URL: "postgres-placeholder",
      CRON_SECRET: GOOD_CRON + "\n",
      ALPACA_KEY_ID: "id",
      // ALPACA_SECRET_KEY missing
      ALPACA_BASE_URL: "https://paper-api.alpaca.markets",
      GEMINI_API_KEY: "g",
      OWNER_CC_EMAIL: "a@b.co",
      PILOT_SENDER_EMAIL: "not-an-email",
      PUBLIC_BASE_URL: "https://anchorline-pilot.vercel.app",
    });
    const byName = Object.fromEntries(report.map((r) => [r.name, r.state]));
    expect(byName.DATABASE_URL).toBe("present");
    expect(byName.DATABASE_URL_UNPOOLED).toBe("present"); // optional
    expect(byName.CRON_SECRET).toBe("invalid");
    expect(byName.ALPACA_SECRET_KEY).toBe("missing");
    expect(byName.PILOT_SENDER_EMAIL).toBe("invalid");
    expect(byName.CLASSIFIER_MODEL).toBe("present"); // defaulted
    expect(JSON.stringify(report)).not.toContain(GOOD_CRON);
  });

  it("expands the core alias and rejects unknown sections", () => {
    const names = checkEnvSection("core", {}).map((r) => r.name);
    expect(names).toContain("CRON_SECRET");
    expect(names).toContain("PUBLIC_BASE_URL");
    expect(names).not.toContain("GMAIL_REFRESH_TOKEN");
    expect(checkEnvSection("all", {}).map((r) => r.name)).toContain("GMAIL_REFRESH_TOKEN");
    expect(() => checkEnvSection("bogus", {})).toThrow();
  });
});
