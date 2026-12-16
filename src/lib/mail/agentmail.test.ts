import { describe, expect, it } from "vitest";
import { createAgentMailReportMailer } from "./agentmail";
import { PreSendError, classifySendError } from "./mailer";
import { createReportMailer } from "./select";

const mailEnv = () => ({ PILOT_SENDER_EMAIL: "pilot@school.test", OWNER_CC_EMAIL: "owner@home.test" });
const amEnv = () => ({ AGENTMAIL_API_KEY: "test-key", AGENTMAIL_INBOX: "bot@agentmail.test" });
const msg = { subject: "Daily\nreport", text: "t", html: "<p>h</p>" };

function fakeFetch(res: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return res();
  }) as unknown as typeof fetch;
  return { f, calls };
}
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

describe("createAgentMailReportMailer", () => {
  it("sends the expected request", async () => {
    const { f, calls } = fakeFetch(() => json(200, { message_id: "m1", thread_id: "t1" }));
    const m = createAgentMailReportMailer({ fetch: f, mailEnv, agentMailEnv: amEnv });
    expect(await m.send(msg)).toEqual({ messageId: "m1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.agentmail.to/v0/inboxes/bot%40agentmail.test/messages/send");
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      to: "pilot@school.test",
      cc: "owner@home.test",
      subject: "Daily report",
      text: "t",
      html: "<p>h</p>",
    });
  });
  it("is not configured when either var is missing", () => {
    for (const env of [{ AGENTMAIL_API_KEY: "k" }, { AGENTMAIL_INBOX: "a@b.test" }, {}]) {
      const m = createAgentMailReportMailer({ mailEnv, agentMailEnv: () => env });
      const c = m.check();
      expect(c.ok).toBe(false);
      if (!c.ok) expect(c.reason).not.toContain("test-key");
    }
  });
  it("check ok reports from/to/cc", () => {
    expect(createAgentMailReportMailer({ mailEnv, agentMailEnv: amEnv }).check()).toEqual({
      ok: true,
      from: "bot@agentmail.test",
      to: "pilot@school.test",
      cc: "owner@home.test",
    });
  });
  it("send when not configured throws PreSendError without fetching", async () => {
    const { f, calls } = fakeFetch(() => json(200));
    const m = createAgentMailReportMailer({ fetch: f, mailEnv, agentMailEnv: () => ({}) });
    await expect(m.send(msg)).rejects.toBeInstanceOf(PreSendError);
    expect(calls).toHaveLength(0);
  });
  it("400 is definite; 500 and network error are ambiguous", async () => {
    const run = async (res: () => Response | Promise<Response>) => {
      const m = createAgentMailReportMailer({ fetch: fakeFetch(res).f, mailEnv, agentMailEnv: amEnv });
      return m.send(msg).then(
        () => null,
        (e) => classifySendError(e),
      );
    };
    expect(await run(() => json(400))).toBe("definite");
    expect(await run(() => json(500))).toBe("ambiguous");
    expect(await run(() => json(408))).toBe("ambiguous");
    expect(await run(() => Promise.reject(new TypeError("fetch failed")))).toBe("ambiguous");
  });
  it("a timeout is ambiguous", async () => {
    const f = ((_u: string, init: RequestInit) =>
      new Promise((_r, rej) => init.signal?.addEventListener("abort", () => rej(init.signal?.reason)))) as unknown as typeof fetch;
    const m = createAgentMailReportMailer({ fetch: f, mailEnv, agentMailEnv: amEnv, timeoutMs: 10 });
    const err = await m.send(msg).catch((e) => e);
    expect(classifySendError(err)).toBe("ambiguous");
  });
});

describe("createReportMailer", () => {
  it("picks AgentMail only when both vars are set", () => {
    const agent = createReportMailer(() => ({ AGENTMAIL_API_KEY: "k", AGENTMAIL_INBOX: "a@b.test" }));
    // The AgentMail mailer reports its own variable names when env is absent in tests.
    const c = agent.check();
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.reason).toContain("AGENTMAIL");
    for (const env of [{}, { AGENTMAIL_API_KEY: "k" }, { AGENTMAIL_INBOX: "a@b.test" }]) {
      const gmail = createReportMailer(() => env);
      const g = gmail.check();
      if (!g.ok) expect(g.reason).not.toContain("AGENTMAIL");
    }
  });
});
