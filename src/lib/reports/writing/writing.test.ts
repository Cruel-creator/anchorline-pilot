import { describe, expect, it } from "vitest";
import { ReportFactsSchema } from "@/lib/reports/facts";
import { buildAckModel, oneLine, renderAckEmail } from "./ackEmail";
import { buildDailyModel, cleanReason, dailyAllowedNumbers, dailySubject, renderDailyEmail } from "./dailyEmail";
import { checkModel } from "./emailModel";
import { BASE, busyFacts, line, quietFacts } from "./fixtures";
import { lintText, sanitiseQuoted, splitSentences } from "./lint";
import { allowedNumbers, canon, unknownNumbers } from "./numbers";
import { PhraseSchema, validatePhrase, writeDailyEmail, type WriterLlm } from "./writer";

describe("lintText", () => {
  it.each([
    ["The stock moved up \u2014 sharply.", "char:em-dash"],
    ["Bought ZZA!", "char:exclamation"],
    ["Bought ZZA \uD83D\uDE80 today.", "char:emoji"],
    ["We delve into the filing.", "banned:delve"],
    ["We leverage the signal.", "banned:leverage"],
    ["A robust result.", "banned:robust"],
    ["A seamless exit.", "banned:seamless"],
    ["An exciting day.", "banned:exciting"],
    ["I hope this finds you well.", "banned:hope-finds-well"],
    ["In conclusion, we held.", "banned:in-conclusion"],
    ["It's worth noting that we held.", "banned:worth-noting"],
    ["We navigate the market.", "banned:navigate"],
    ["The landscape changed.", "banned:landscape"],
    ["A tapestry of news.", "banned:tapestry"],
    ["A game-changer for the stock.", "banned:game-changer"],
    ["This could unlock value.", "banned:unlock"],
    ["This will elevate returns.", "banned:elevate"],
    ["We held. Moreover, we sold.", "banned:connector-start"],
    ["Furthermore the stock rose.", "banned:connector-start"],
    ["Additionally the stock rose.", "banned:connector-start"],
    ["The price may potentially rise.", "banned:hedge-stack"],
  ])("flags %s", (text, code) => {
    expect(lintText(text)).toContain(code);
  });

  it("accepts a plain analyst sentence", () => {
    expect(lintText("Bought 42 ZZA at $131.20 after guidance was raised.")).toEqual([]);
    expect(lintText("The moreover list is long.")).toEqual([]);
  });

  it("flags a sentence over 30 words and a long average", () => {
    const long = Array.from({ length: 31 }, () => "word").join(" ") + ".";
    expect(lintText(long)).toContain("sentence:too-long");
    const avg = Array.from({ length: 3 }, () => Array.from({ length: 22 }, () => "word").join(" ") + ".").join(" ");
    expect(lintText(avg)).toContain("sentence:average-long");
    expect(lintText("Short one. Another short one.")).toEqual([]);
  });

  it("does not split on decimals or abbreviations", () => {
    expect(splitSentences("Gain was $1,234.50 today. Mr. Anand agreed.")).toHaveLength(2);
  });

  it("sanitiseQuoted rewrites the hard characters only", () => {
    expect(sanitiseQuoted("Up \u2014 big! \uD83D\uDE80")).toBe("Up - big");
  });
});

describe("number check", () => {
  const facts = busyFacts();
  const allowed = dailyAllowedNumbers(facts);
  it("accepts numbers that are in the pack in several formats", () => {
    expect(unknownNumbers("Equity is $100,812.40, up $812.40 (+0.81%) or 0.8% or $100,812 or 100,812.", allowed)).toEqual([]);
    expect(unknownNumbers("Day 2 of 3 with 2 buys and 1 exit, 120 articles.", allowed)).toEqual([]);
    expect(unknownNumbers("On 3 Nov 2026 the P&L was +$20.00 (+4.00%).", allowed)).toEqual([]);
  });
  it("rejects a number that is not in the pack", () => {
    expect(unknownNumbers("The stock rose 12% to $77.77.", allowed)).toEqual(["12%", "$77.77"]);
  });
  it("canon strips decoration", () => {
    expect(canon("+$1,234.50")).toBe("1234.5");
    expect(canon("4.00%")).toBe("4");
    expect(canon("abc")).toBeNull();
  });
  it("allowedNumbers includes derived extras", () => {
    expect(allowedNumbers({}, [7]).has("7")).toBe(true);
  });
});

describe("daily subject", () => {
  it("is numeric and factual", () => {
    expect(dailySubject(busyFacts())).toBe("Anchorline pre-open, Tue 3 Nov: +0.8% ($100,812), 2 buys, 1 exit, all rules green");
  });
  it("marks a delayed send, a breach and a missing account", () => {
    const f = busyFacts({ account: null, degraded: ["account"], sold: [line(3, { status: "closed", breach: true, exitReason: "overdue" })] });
    expect(dailySubject(f, { delayed: true })).toBe("[Delayed] Anchorline pre-open, Tue 3 Nov: account read failed, 2 buys, 1 exit, 1 breach flagged");
  });
  it("says no trades on a quiet day", () => {
    expect(dailySubject(quietFacts())).toContain("no trades, all rules green");
  });
});

describe("plain template", () => {
  const busy = renderDailyEmail(busyFacts(), { baseUrl: BASE });
  const quiet = renderDailyEmail(quietFacts(), { baseUrl: BASE });

  it("puts the bottom line first and keeps the section order", () => {
    const t = busy.text;
    expect(t.startsWith("Hi Karthik,\n\nThe portfolio is worth $100,812.40, up $812.40 (+0.81%) on the $100,000.00 start")).toBe(true);
    const order = ["What we did yesterday", "What happened to earlier trades", "Open positions", "Rule changes"].map((h) => t.indexOf(h));
    expect(order.every((n) => n > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(t.trimEnd().split("\n").slice(-3).join("\n")).toContain("Online copy");
  });
  it("describes a buy with headline, source link and reason on one line", () => {
    expect(busy.text).toContain('Bought 42 ZZB at $131.20 on "ZZB raises full-year outlook" (Benzinga <https://news.example.test/a2>). Why: Guidance was raised');
  });
  it("describes an exit in plain words with P&L in dollars and percent", () => {
    expect(busy.text).toContain("Sold 10 ZZC at $52.00, bought at $50.00: P&L +$20.00 (+4.00%), held to the 3 day limit.");
  });
  it("shows an open positions table and a last line with the next action", () => {
    expect(busy.text).toMatch(/Symbol\s+Day\s+Unrealised P&L\s+Planned exit\s+Hard deadline/);
    expect(busy.text).toContain("ZZA");
    expect(busy.text).toContain("Next exit deadline: ZZA by the close on Thu 5 Nov.");
    expect(busy.html).toContain("<table");
  });
  it("passes its own lint and number check, busy and quiet", () => {
    for (const f of [busyFacts(), quietFacts()]) {
      expect(checkModel(buildDailyModel(f, { baseUrl: BASE }), dailyAllowedNumbers(f))).toEqual([]);
    }
  });
  it("has no em dash, exclamation mark or emoji anywhere", () => {
    for (const e of [busy, quiet]) {
      expect(lintText(e.text.replace(/<[^>]*>/g, ""))).not.toContain("char:em-dash");
      expect(e.text).not.toMatch(/!|\u2014/u);
      expect(e.subject).not.toMatch(/!|\u2014/u);
    }
  });
  it("stays under 250 words on a normal day", () => {
    const words = busy.text.replace(/<[^>]*>/g, "").split(/\s+/).filter(Boolean).length;
    expect(words).toBeLessThan(250);
  });
  it("explains a quiet day honestly with the funnel", () => {
    expect(quiet.text).toContain("Quiet day");
    expect(quiet.text).toContain("because none of the 9 judgements was a buy");
    expect(quiet.text).toContain("Funnel: 87 articles stored, 9 judged, 0 buy, 0 signals queued, 0 traded.");
    expect(quiet.text).toContain("Next report: the pre-open email on the next trading day.");
  });
  it("labels a delayed send and says the account is missing when it is", () => {
    const f = busyFacts({ account: null, degraded: ["account"] });
    const e = renderDailyEmail(f, { baseUrl: BASE, delayed: true });
    expect(e.subject.startsWith("[Delayed] ")).toBe(true);
    expect(e.text).toContain("This report is late");
    expect(e.text).toContain("The portfolio value could not be read");
    expect(e.text).toContain("The account read failed");
  });
  it("escapes headlines in HTML and never prints an address", () => {
    const f = busyFacts({ bought: [line(1, { headline: '<script>alert(1)</script> "x" & y' })] });
    const e = renderDailyEmail(f, { baseUrl: BASE });
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;script&gt;");
    expect(e.text + e.html).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z]{2,}/);
  });
  it("sanitises a headline that carries banned characters", () => {
    const f = busyFacts({ bought: [line(1, { headline: "ZZA soars \u2014 unlock! \uD83D\uDE80" })] });
    const e = renderDailyEmail(f, { baseUrl: BASE });
    expect(e.text).not.toMatch(/\u2014|!|\p{Extended_Pictographic}/u);
    expect(checkModel(buildDailyModel(f, { baseUrl: BASE }), dailyAllowedNumbers(f))).toEqual([]);
  });
  it("only emits http and https links", () => {
    const f = busyFacts({ bought: [line(1, { newsUrl: "javascript:alert(1)" })] });
    expect(renderDailyEmail(f, { baseUrl: BASE }).html).not.toContain("javascript:");
  });
});

describe("cleanReason", () => {
  it("cleans or drops stored rationales", () => {
    expect(cleanReason("Guidance was raised \u2014 a lot!")).toBe("Guidance was raised - a lot.");
    expect(cleanReason("See https://x.example.test/a for more")).toBe("See for more.");
    expect(cleanReason("This unlocks value")).toBeNull();
    expect(cleanReason("   ")).toBeNull();
  });
});

describe("phrase validation and the writer", () => {
  const facts = busyFacts();
  const allowed = dailyAllowedNumbers(facts);
  const t1 = facts.bought[0].tradeId;
  const good = { bottomLine: "The portfolio ended at $100,812.40 after two buys and one exit.", reasons: [{ tradeId: t1, reason: "Guidance was raised for the full year." }] };

  it("accepts a clean phrase", () => {
    expect(validatePhrase(good, facts, allowed)).toEqual([]);
  });
  it.each([
    [{ ...good, bottomLine: "Equity hit $999,999.00 today." }, "bottomLine:number-not-in-fact-pack"],
    [{ ...good, bottomLine: "A robust day for the book." }, "bottomLine:banned:robust"],
    [{ ...good, bottomLine: "Up big!" }, "bottomLine:char:exclamation"],
    [{ ...good, bottomLine: "Two things happened. Both were fine." }, "bottomLine:not-one-sentence"],
    [{ ...good, bottomLine: "See https://evil.test now." }, "bottomLine:link-or-address"],
    [{ ...good, reasons: [{ tradeId: "nope", reason: "Fine." }] }, "reason:unknown-trade"],
    [{ ...good, reasons: [{ tradeId: t1, reason: "" }] }, "reason:empty"],
  ])("rejects %#", (phrase, code) => {
    expect(validatePhrase(phrase, facts, allowed)).toContain(code);
  });

  const llmOf = (...phrases: (unknown | Error)[]): WriterLlm & { calls: number } => {
    const o = {
      calls: 0,
      async phrase() {
        const p = phrases[Math.min(o.calls, phrases.length - 1)];
        o.calls += 1;
        if (p instanceof Error) throw p;
        const parsed = PhraseSchema.safeParse(p);
        return { phrase: parsed.success ? parsed.data : null, usageId: "usage-1" };
      },
    };
    return o;
  };

  it("uses valid Gemini phrasing in the lead and the Why line", async () => {
    const w = await writeDailyEmail(facts, { baseUrl: BASE, llm: llmOf(good) });
    expect(w.writer).toBe("gemini");
    expect(w.attempts).toBe(1);
    expect(w.usageId).toBe("usage-1");
    expect(w.text).toContain("The portfolio ended at $100,812.40 after two buys and one exit.");
    expect(w.text).toContain("Why: Guidance was raised for the full year.");
  });
  it("retries once, then succeeds on the second attempt", async () => {
    const llm = llmOf({ ...good, bottomLine: "Exciting day!" }, good);
    const w = await writeDailyEmail(facts, { baseUrl: BASE, llm });
    expect(w.writer).toBe("gemini");
    expect(w.attempts).toBe(2);
    expect(llm.calls).toBe(2);
    expect(w.failures.some((f) => f.includes("banned:exciting"))).toBe(true);
  });
  it("falls back to the plain template after two failures", async () => {
    const llm = llmOf({ ...good, bottomLine: "A robust day." });
    const w = await writeDailyEmail(facts, { baseUrl: BASE, llm });
    expect(w.writer).toBe("template");
    expect(w.attempts).toBe(2);
    expect(llm.calls).toBe(2);
    expect(w.text).not.toContain("robust");
    expect(w.text).toContain("The portfolio is worth $100,812.40");
  });
  it("counts a thrown error and invalid JSON as failures and still returns the template", async () => {
    const w1 = await writeDailyEmail(facts, { baseUrl: BASE, llm: llmOf(new Error("boom")) });
    expect(w1.writer).toBe("template");
    const w2 = await writeDailyEmail(facts, { baseUrl: BASE, llm: llmOf({ nonsense: true }) });
    expect(w2.writer).toBe("template");
    expect(w2.failures).toContain("llm:invalid-output");
  });
  it("uses the template without calling anything when no LLM is configured", async () => {
    const w = await writeDailyEmail(facts, { baseUrl: BASE, llm: null });
    expect(w).toMatchObject({ writer: "template", attempts: 0 });
  });
  it("PhraseSchema parses the expected shape", () => {
    expect(PhraseSchema.safeParse(good).success).toBe(true);
  });
  it("round-trips through the fact pack schema", () => {
    expect(ReportFactsSchema.safeParse(facts).success).toBe(true);
  });
});

describe("acknowledgement email", () => {
  const input = {
    request: "Please  lower the per-stock cap\nto 5% and allow 12 positions!",
    items: [
      { label: "per-stock cap", outcome: "applied" as const, detail: "The cap is now 5% of equity." },
      { label: "open positions", outcome: "clamped" as const, detail: "You asked for 12, the limit is 10, so it is now 10." },
      { label: "paper only", outcome: "rejected" as const, detail: "This safety rule cannot be changed." },
    ],
    effective: [{ label: "Per-stock cap", value: "5%" }],
    effectiveFrom: new Date("2026-11-03T14:30:00Z"),
  };
  it("quotes the request on one line and lists applied, clamped and rejected", () => {
    const e = renderAckEmail(input);
    expect(e.issues).toEqual([]);
    expect(e.subject).toBe("Rule change received: 1 applied, 1 clamped, 1 rejected");
    expect(e.text).toContain('You wrote: "Please lower the per-stock cap to 5% and allow 12 positions!"');
    expect(e.text).toContain("Applied: per-stock cap. The cap is now 5% of equity.");
    expect(e.text).toContain("Clamped: open positions.");
    expect(e.text).toContain("Rejected: paper only.");
    expect(e.text).toContain("These rules apply from Tue 3 Nov 2026, 09:30 ET");
    expect(e.text.startsWith("Hi Karthik,")).toBe(true);
    expect(e.text.trimEnd().endsWith("\u2014 Anchorline Pilot")).toBe(true);
  });
  it("the sign-off is the only dash and the request line keeps the sender's own words", () => {
    const e = renderAckEmail(input);
    expect(e.text.match(/\u2014/g)).toHaveLength(1);
    expect(e.html).toContain("Anchorline Pilot");
  });
  it("reports style problems in the supplied detail", () => {
    const e = renderAckEmail({ ...input, items: [{ label: "x", outcome: "applied", detail: "A robust change!" }] });
    expect(e.issues).toContain("banned:robust");
  });
  it("handles a message with no rule change and cuts a long request", () => {
    const e = renderAckEmail({ ...input, items: [], request: "x".repeat(500) });
    expect(e.subject).toBe("Message received: no rule change");
    expect(oneLine("x".repeat(500)).length).toBeLessThanOrEqual(140);
    expect(buildAckModel(input).signoff).toBe("\u2014 Anchorline Pilot");
  });
});
