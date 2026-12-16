import { describe, expect, it } from "vitest";
import { blotterHref, distinctValues, filterTrades, parseBlotterQuery, wasStopped } from "@/lib/dash/blotter";
import { splitAroundQuote } from "@/lib/dash/highlight";
import { isTradeId, parseGateChecks, statusLabel } from "./trades";

describe("isTradeId", () => {
  it("accepts canonical uuids in either case and rejects everything else", () => {
    expect(isTradeId("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(isTradeId("ABCDEF12-1111-4111-8111-111111111111")).toBe(true);
    expect(isTradeId("")).toBe(false);
    expect(isTradeId("not-a-uuid")).toBe(false);
    expect(isTradeId("11111111-1111-4111-8111-11111111111")).toBe(false);
    expect(isTradeId("11111111-1111-4111-8111-1111111111111")).toBe(false);
    expect(isTradeId("11111111-1111-4111-8111-111111111111\n")).toBe(false);
    expect(isTradeId("../../etc/passwd")).toBe(false);
  });
});

describe("parseGateChecks", () => {
  it("maps a checks object and a bare array, reading pass and passed", () => {
    const a = parseGateChecks({ checks: [{ name: "cap", pass: true, value: "0.05", limit: "0.10" }, { name: "cash", passed: false, value: 1, limit: true, note: "short" }], sizing: { qty: 3 } });
    expect(a).toEqual([
      { name: "cap", passed: true, value: "0.05", limit: "0.10", note: "" },
      { name: "cash", passed: false, value: "1", limit: "true", note: "short" },
    ]);
    expect(parseGateChecks([{ name: "x", pass: true }])).toHaveLength(1);
  });
  it("truncates long strings, drops nested objects, and returns [] for other shapes", () => {
    const [g] = parseGateChecks([{ name: "n".repeat(200), pass: true, value: { nested: 1 }, limit: ["a"], note: "z".repeat(500) }]);
    expect(g.name).toHaveLength(80);
    expect(g.value).toBe("");
    expect(g.limit).toBe("");
    expect(g.note).toHaveLength(160);
    for (const bad of [null, undefined, "x", 5, {}, { checks: "no" }]) expect(parseGateChecks(bad)).toEqual([]);
    expect(parseGateChecks([null, 4, "s", [1]])).toEqual([]);
  });
});

describe("statusLabel", () => {
  it("labels the five statuses in plain English", () => {
    expect(["pending_entry", "open", "pending_exit", "closed", "failed_entry", "weird"].map(statusLabel)).toEqual(["Order working", "Open", "Closing", "Closed", "Not filled", "Unknown"]);
  });
});

describe("blotter filters", () => {
  const rows = [
    { status: "open", catalyst: "guidance", source: "benzinga", exitReason: null },
    { status: "closed", catalyst: "guidance", source: "benzinga", exitReason: "stop" },
    { status: "closed", catalyst: null, source: null, exitReason: "time" },
    { status: "pending_exit", catalyst: "m&a", source: "benzinga", exitReason: "time" },
  ];
  it("parses untrusted params and ignores junk", () => {
    expect(parseBlotterQuery({ status: "nope", catalyst: ["a", "b"], source: " " })).toEqual({ status: "all", catalyst: "a", source: null });
    expect(parseBlotterQuery({ status: "stopped" }).status).toBe("stopped");
    expect(parseBlotterQuery({ catalyst: "x".repeat(200) }).catalyst).toHaveLength(60);
  });
  it("filters by status, catalyst and source", () => {
    const q = (o: object) => ({ status: "all" as const, catalyst: null, source: null, ...o });
    expect(filterTrades(rows, q({ status: "open" }))).toHaveLength(2);
    expect(filterTrades(rows, q({ status: "closed" }))).toHaveLength(2);
    expect(filterTrades(rows, q({ status: "stopped" }))).toHaveLength(1);
    expect(filterTrades(rows, q({ catalyst: "unlabelled" }))).toHaveLength(1);
    expect(filterTrades(rows, q({ source: "benzinga", catalyst: "guidance" }))).toHaveLength(2);
    expect(wasStopped({ exitReason: "trail" })).toBe(true);
    expect(wasStopped({ exitReason: null })).toBe(false);
    expect(distinctValues(rows, "catalyst")).toEqual(["guidance", "m&a", "unlabelled"]);
  });
  it("builds filter links that keep the other filters and encode values", () => {
    expect(blotterHref("/trades", { status: "open", catalyst: "m&a", source: null }, { source: "x y" })).toBe("/trades?status=open&catalyst=m%26a&source=x+y");
    expect(blotterHref("/trades", { status: "open", catalyst: null, source: null }, { status: "all" })).toBe("/trades");
  });
});

describe("splitAroundQuote", () => {
  it("finds the verbatim quote case-insensitively and splits around it", () => {
    expect(splitAroundQuote("Acme Raises Full-Year Guidance sharply.", "raises full-year guidance")).toEqual({ before: "Acme ", match: "Raises Full-Year Guidance", after: " sharply." });
  });
  it("returns null for missing, short or absent quotes", () => {
    expect(splitAroundQuote("text", null)).toBeNull();
    expect(splitAroundQuote("text here", "here")).toBeNull();
    expect(splitAroundQuote("something else entirely", "not present anywhere")).toBeNull();
    expect(splitAroundQuote(null, "a long enough quote")).toBeNull();
  });
});
