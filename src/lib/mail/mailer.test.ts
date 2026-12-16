import { describe, expect, it } from "vitest";
import { EnvError } from "@/lib/env";
import {
  PreSendError,
  assertReportRecipients,
  classifySendError,
  createGmailReportMailer,
  isSingleAddress,
  scrubAddresses,
} from "./mailer";

const ok = { pilotSender: "pilot@school.test", ownerCc: "owner@home.test", botEmail: "bot@school.test" };

describe("assertReportRecipients", () => {
  it("returns To = pilot sender, CC = owner, From = bot unchanged", () => {
    expect(assertReportRecipients(ok)).toEqual({ from: "bot@school.test", to: "pilot@school.test", cc: "owner@home.test" });
  });
  it("drops CC when it equals To (any case)", () => {
    expect(assertReportRecipients({ ...ok, ownerCc: "PILOT@school.test" }).cc).toBeNull();
  });
  it.each([
    "",
    "a b@x.test",
    "a,b@x.test",
    "a@x.test,b@y.test",
    "a@x.test;b@y.test",
    "a@x.test\nBcc: evil@y.test",
    "<a@x.test>",
    '"a"@x.test',
    "no-at-sign",
    "a@@x.test",
    "a@b@x.test",
    `${"a".repeat(250)}@x.test`,
    "a@x",
  ])("rejects %j as the pilot sender, the owner and the bot", (bad) => {
    expect(() => assertReportRecipients({ ...ok, pilotSender: bad })).toThrow("RECIPIENTS_INVALID");
    expect(() => assertReportRecipients({ ...ok, ownerCc: bad })).toThrow("RECIPIENTS_INVALID");
    expect(() => assertReportRecipients({ ...ok, botEmail: bad })).toThrow("RECIPIENTS_INVALID");
  });
  it("the error message carries no address", () => {
    try {
      assertReportRecipients({ ...ok, ownerCc: "bad owner@x.test" });
    } catch (e) {
      expect(String(e)).not.toContain("x.test");
    }
  });
  it("isSingleAddress accepts plus addressing", () => {
    expect(isSingleAddress("a+b@x.test")).toBe(true);
  });
});

describe("classifySendError", () => {
  it.each([400, 401, 403, 404, 429])("status %i is definite", (status) => {
    expect(classifySendError({ status })).toBe("definite");
    expect(classifySendError({ code: status })).toBe("definite");
    expect(classifySendError({ response: { status } })).toBe("definite");
  });
  it.each([408, 500, 502, 503, 504])("status %i is ambiguous", (status) => {
    expect(classifySendError({ status })).toBe("ambiguous");
  });
  it("timeouts, aborts, network codes and unknown values are ambiguous", () => {
    expect(classifySendError(Object.assign(new Error("request timeout"), { code: "ETIMEDOUT" }))).toBe("ambiguous");
    expect(classifySendError({ code: "ECONNRESET" })).toBe("ambiguous");
    expect(classifySendError({ code: "ENOTFOUND" })).toBe("ambiguous");
    expect(classifySendError({ code: "EAI_AGAIN" })).toBe("ambiguous");
    expect(classifySendError(Object.assign(new Error("x"), { name: "AbortError" }))).toBe("ambiguous");
    expect(classifySendError("boom")).toBe("ambiguous");
    expect(classifySendError(new Error("no status"))).toBe("ambiguous");
  });
  it("a PreSendError is definite", () => {
    expect(classifySendError(new PreSendError("x"))).toBe("definite");
  });
  it("reads a numeric string code", () => {
    expect(classifySendError({ code: "403" })).toBe("definite");
  });
});

describe("scrubAddresses", () => {
  it("removes addresses from stored text", () => {
    expect(scrubAddresses("rejected for pilot@school.test and owner@home.test")).toBe("rejected for [address] and [address]");
  });
});

describe("createGmailReportMailer", () => {
  const mailEnv = () => ({ PILOT_SENDER_EMAIL: ok.pilotSender, OWNER_CC_EMAIL: ok.ownerCc });
  const gmailEnv = () => ({ BOT_EMAIL: ok.botEmail });

  it("check reports names only when env is missing", () => {
    const m = createGmailReportMailer({
      mailEnv: () => {
        throw new EnvError(["PILOT_SENDER_EMAIL"]);
      },
      gmailEnv,
    });
    expect(m.check()).toEqual({ ok: false, reason: "PILOT_SENDER_EMAIL" });
  });
  it("check fails for an invalid recipient configuration without echoing it", () => {
    const m = createGmailReportMailer({ mailEnv: () => ({ PILOT_SENDER_EMAIL: "a b@x.test", OWNER_CC_EMAIL: ok.ownerCc }), gmailEnv });
    const c = m.check();
    expect(c).toEqual({ ok: false, reason: "recipient configuration invalid" });
  });
  it("sends To the pilot sender and CC the owner, with CR and LF stripped from the subject", async () => {
    let built: { to: string; cc?: string; from: string; subject: string } | null = null;
    const m = createGmailReportMailer({
      mailEnv,
      gmailEnv,
      loadBuilder: async () => ({
        build: async (i) => {
          built = i;
          return "raw";
        },
      }),
      loadSender: async () => ({ send: async (raw) => (raw === "raw" ? "gmail-id-1" : "wrong") }),
    });
    const r = await m.send({ subject: "Hello\r\nBcc: evil@x.test", text: "t", html: "<p>h</p>" });
    expect(r.messageId).toBe("gmail-id-1");
    expect(built).toMatchObject({ to: ok.pilotSender, cc: ok.ownerCc, from: ok.botEmail });
    expect((built as unknown as { subject: string }).subject).not.toMatch(/[\r\n]/);
  });
  it("a configuration problem at send time is a definite pre-send failure", async () => {
    const m = createGmailReportMailer({
      mailEnv: () => {
        throw new EnvError(["OWNER_CC_EMAIL"]);
      },
      gmailEnv,
    });
    await expect(m.send({ subject: "s", text: "t", html: "h" })).rejects.toBeInstanceOf(PreSendError);
  });
  it("a failure while building the message is definite; a failure inside send is passed through", async () => {
    const bad = createGmailReportMailer({
      mailEnv,
      gmailEnv,
      loadBuilder: async () => ({
        build: async () => {
          throw new Error("compose failed");
        },
      }),
      loadSender: async () => ({ send: async () => "x" }),
    });
    const e = await bad.send({ subject: "s", text: "t", html: "h" }).catch((x) => x);
    expect(classifySendError(e)).toBe("definite");
    const api = createGmailReportMailer({
      mailEnv,
      gmailEnv,
      loadBuilder: async () => ({ build: async () => "raw" }),
      loadSender: async () => ({
        send: async () => {
          throw Object.assign(new Error("Service Unavailable"), { status: 503 });
        },
      }),
    });
    const e2 = await api.send({ subject: "s", text: "t", html: "h" }).catch((x) => x);
    expect(classifySendError(e2)).toBe("ambiguous");
  });
});
