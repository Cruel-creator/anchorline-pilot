import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchCalendarYear, type CalendarCapableClient } from "@/lib/alpaca/calendarSource";
import { fixedClock, systemClock } from "@/lib/clock";
import { CalendarMarketClock } from "./marketClock";
import { exitBySession } from "./exitBy";
import { FIXTURE_Q1_2026, FIXTURE_Q4_2026, buildFixtureSessions } from "./fixtures";
import { createTradingRuntime } from "./runtime";
import { currentSession, isOpenAt, minutesToClose, nextSessionOnOrAfter, toSession, type Session } from "./sessions";

const PK = "P" + "K" + "FAKETESTKEY0000000000";
const SECRET = "fake" + "-secret-" + "value-0123456789";

const ZONES: ReadonlyArray<[string, number]> = [
  ["Asia/Kolkata", -330],
  ["UTC", 0],
  ["America/New_York", 300],
];

describe.each(ZONES)("calendar logic with process time zone %s", (zone, offset) => {
  const originalTz = process.env.TZ;
  let q1: Session[];
  let q4: Session[];

  beforeAll(() => {
    process.env.TZ = zone;
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(offset);
    q1 = FIXTURE_Q1_2026.map(toSession);
    q4 = FIXTURE_Q4_2026.map(toSession);
  });
  afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it("keeps the ET trading date and DST-correct open instants", () => {
    const find = (list: Session[], d: string) => list.find((s) => s.date === d)!;
    expect(find(q1, "2026-03-06").date).toBe("2026-03-06");
    expect(find(q1, "2026-03-06").openUtc.toISOString()).toBe("2026-03-06T14:30:00.000Z");
    expect(find(q1, "2026-03-09").openUtc.toISOString()).toBe("2026-03-09T13:30:00.000Z");
    expect(find(q4, "2026-11-02").openUtc.toISOString()).toBe("2026-11-02T14:30:00.000Z");
  });

  it("computes exit-by dates with the entry session as day 1", () => {
    expect(exitBySession(q4, "2026-12-23").date).toBe("2026-12-28");
    expect(exitBySession(q4, "2026-12-24").date).toBe("2026-12-29");
    expect(exitBySession(q4, "2026-12-31").date).toBe("2027-01-05");
  });

  it("starts from the next session for an entry on a holiday or weekend", () => {
    expect(exitBySession(q4, "2026-12-25").date).toBe("2026-12-30");
    expect(exitBySession(q4, "2026-12-26").date).toBe("2026-12-30");
  });

  it("throws CALENDAR_WINDOW_TOO_SHORT two sessions before the end of the data", () => {
    const secondLast = q4[q4.length - 2].date;
    expect(() => exitBySession(q4, secondLast)).toThrow("CALENDAR_WINDOW_TOO_SHORT");
    expect(() => exitBySession(q4, "2030-01-02")).toThrow("CALENDAR_WINDOW_TOO_SHORT");
  });

  it("marks the early close and holidays", () => {
    const dec24 = q4.find((s) => s.date === "2026-12-24")!;
    expect(dec24.earlyClose).toBe(true);
    expect(dec24.closeUtc.toISOString()).toBe("2026-12-24T18:00:00.000Z");
    expect(q4.find((s) => s.date === "2026-11-27")!.earlyClose).toBe(true);
    expect(q4.some((s) => s.date === "2026-12-25")).toBe(false);
    expect(q4.some((s) => s.date === "2027-01-01")).toBe(false);
    expect(nextSessionOnOrAfter(q4, "2026-12-25")).toBe(q4.findIndex((s) => s.date === "2026-12-28"));
  });

  it("treats open as inclusive and close as exclusive", () => {
    expect(isOpenAt(q4, new Date("2026-12-24T14:30:00Z"))).toBe(true);
    expect(isOpenAt(q4, new Date("2026-12-24T17:59:00Z"))).toBe(true);
    expect(isOpenAt(q4, new Date("2026-12-24T18:00:00Z"))).toBe(false);
    expect(isOpenAt(q4, new Date("2026-12-25T15:00:00Z"))).toBe(false);
  });

  it("reports minutes to close and null when closed", () => {
    expect(minutesToClose(q4, new Date("2026-12-24T17:30:00Z"))).toBe(30);
    expect(minutesToClose(q4, new Date("2026-12-24T18:00:00Z"))).toBeNull();
    expect(currentSession(q4, new Date("2026-12-24T03:00:00Z"))?.date).toBe("2026-12-23");
  });

  it("answers CalendarMarketClock from sessions and a fixed clock", async () => {
    const open = new CalendarMarketClock(q4, fixedClock("2026-12-24T17:59:00Z"));
    expect(await open.isOpen()).toBe(true);
    expect((await open.nextClose())?.toISOString()).toBe("2026-12-24T18:00:00.000Z");
    const closed = new CalendarMarketClock(q4, fixedClock("2026-12-24T18:00:00Z"));
    expect(await closed.isOpen()).toBe(false);
  });
});

describe("clock", () => {
  it("fixedClock always returns a new Date of the same instant and rejects bad input", () => {
    const c = fixedClock("2026-12-24T17:59:00Z");
    expect(c.now().toISOString()).toBe("2026-12-24T17:59:00.000Z");
    expect(c.now()).not.toBe(c.now());
    expect(() => fixedClock("not a date")).toThrow();
  });

  it("systemClock returns the current time", () => {
    const before = Date.now();
    const t = systemClock.now().getTime();
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThanOrEqual(Date.now());
  });
});

describe("fixtures", () => {
  it("builds weekdays only with the NYSE exceptions applied", () => {
    const days = buildFixtureSessions("2026-12-21", "2026-12-28");
    expect(days.map((d) => d.date)).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-28"]);
    expect(days.find((d) => d.date === "2026-12-24")!.close).toBe("13:00");
  });
});

describe("fetchCalendarYear", () => {
  const sdkDay = (date: string, close = "16:00") => ({ date: new Date(`${date}T00:00:00Z`), open: "09:30", close });

  it("uses the SDK result and slices the UTC date without time-zone drift", async () => {
    const alpaca: CalendarCapableClient = {
      trading: { calendar: { legacyCalendar: async () => [sdkDay("2026-12-24", "13:00"), sdkDay("2026-12-28")] } },
    };
    let path = "";
    const days = await fetchCalendarYear(alpaca, 2026, { onPath: (p) => (path = p) });
    expect(days).toEqual([
      { date: "2026-12-24", open: "09:30", close: "13:00" },
      { date: "2026-12-28", open: "09:30", close: "16:00" },
    ]);
    expect(path).toBe("sdk");
  });

  it("falls back to a guarded raw GET on the paper host when the SDK throws", async () => {
    const alpaca: CalendarCapableClient = {
      trading: {
        calendar: {
          legacyCalendar: async () => {
            throw new Error("bad request");
          },
        },
      },
    };
    const calls: { url: string; method: string | undefined }[] = [];
    const fetchApi = (async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method });
      return new Response(JSON.stringify([{ date: "2026-12-24", open: "09:30", close: "13:00", session_open: "0930" }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    let path = "";
    const days = await fetchCalendarYear(alpaca, 2026, {
      fetchApi,
      env: { ALPACA_BASE_URL: "https://paper-api.alpaca.markets", ALPACA_KEY_ID: PK, ALPACA_SECRET_KEY: SECRET },
      onPath: (p) => (path = p),
    });
    expect(days).toEqual([{ date: "2026-12-24", open: "09:30", close: "13:00" }]);
    expect(path).toBe("raw");
    expect(calls).toHaveLength(1);
    const u = new URL(calls[0].url);
    expect(u.hostname).toBe("paper-api.alpaca.markets");
    expect(u.searchParams.get("start")).toBe("2026-01-01");
    expect(u.searchParams.get("end")).toBe("2026-12-31");
    expect(calls[0].method).toBe("GET");
  });

  it("refuses the raw fallback for a non-paper key before any network call", async () => {
    const alpaca: CalendarCapableClient = { trading: { calendar: { legacyCalendar: async () => [] } } };
    let called = 0;
    const fetchApi = (async () => {
      called += 1;
      return new Response("[]");
    }) as typeof fetch;
    await expect(
      fetchCalendarYear(alpaca, 2026, {
        fetchApi,
        env: { ALPACA_BASE_URL: "https://paper-api.alpaca.markets", ALPACA_KEY_ID: "AK" + "LIVEKEY00000000000000", ALPACA_SECRET_KEY: SECRET },
      }),
    ).rejects.toThrow(/PAPER_GUARD/);
    expect(called).toBe(0);
  });

  it("rejects a malformed row rather than caching it", async () => {
    const alpaca: CalendarCapableClient = {
      trading: { calendar: { legacyCalendar: async () => [{ date: new Date("2026-12-24T00:00:00Z"), open: "9:30", close: "13:00" }] } },
    };
    await expect(fetchCalendarYear(alpaca, 2026)).rejects.toThrow(/CALENDAR_BAD_ROW/);
  });
});

describe("createTradingRuntime", () => {
  function stub() {
    const calls: { url: string; method: string }[] = [];
    const fetchApi = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: (init?.method ?? "GET").toUpperCase() });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    return { calls, fetchApi };
  }

  it("defaults ordersEnabled to false and blocks orders before the network", async () => {
    const { calls, fetchApi } = stub();
    const rt = createTradingRuntime({ alpacaOptions: { keyId: PK, secret: SECRET, fetchApi } });
    expect(rt.ordersEnabled).toBe(false);
    await expect(rt.alpaca.trading.orders.market({ symbol: "SPY", side: "buy", qty: 1 })).rejects.toThrow(/ORDERS_DISABLED/);
    expect(calls).toHaveLength(0);
  });

  it("lets the tightening-only configuration PATCH through but blocks a loosening one", async () => {
    const { calls, fetchApi } = stub();
    const rt = createTradingRuntime({ alpacaOptions: { keyId: PK, secret: SECRET, fetchApi } });
    await rt.alpaca.trading.accountConfigurations.patchAccountConfig({
      accountConfigurations: { maxMarginMultiplier: "1", noShorting: true },
    });
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
    const before = calls.length;
    await expect(
      rt.alpaca.trading.accountConfigurations.patchAccountConfig({
        accountConfigurations: { maxMarginMultiplier: "4" },
      }),
    ).rejects.toThrow(/ORDERS_DISABLED/);
    expect(calls).toHaveLength(before);
  });

  it("builds a client whose middleware allows the POST when orders are enabled", async () => {
    const { calls, fetchApi } = stub();
    const rt = createTradingRuntime({ ordersEnabled: true, alpacaOptions: { keyId: PK, secret: SECRET, fetchApi } });
    expect(rt.ordersEnabled).toBe(true);
    await rt.alpaca.trading.orders.market({ symbol: "SPY", side: "buy", qty: 1 }).catch(() => undefined);
    expect(calls.some((c) => c.method === "POST")).toBe(true);
  });

  it("carries the injected clock", () => {
    const { fetchApi } = stub();
    const clock = fixedClock("2026-12-24T17:59:00Z");
    const rt = createTradingRuntime({ clock, alpacaOptions: { keyId: PK, secret: SECRET, fetchApi } });
    expect(rt.clock).toBe(clock);
  });
});
