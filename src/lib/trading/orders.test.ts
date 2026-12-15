import { describe, expect, it } from "vitest";
import { FakeApiError } from "../../../tests/fakeBroker";
import { classifyBrokerError } from "./orders";

describe("classifyBrokerError", () => {
  it("duplicate client order id", () => {
    expect(classifyBrokerError(new FakeApiError("client_order_id must be unique", 422))).toBe("duplicate");
    expect(classifyBrokerError(new FakeApiError("order with client_order_id already exists", 409))).toBe("duplicate");
  });
  it("a definite 4xx is a rejection", () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(classifyBrokerError(new FakeApiError("insufficient qty available for order", status))).toBe("rejected");
    }
  });
  it("timeouts, network failures, 5xx, 408 and 429 are ambiguous", () => {
    expect(classifyBrokerError(new FakeApiError("request timed out"))).toBe("ambiguous");
    expect(classifyBrokerError(new FakeApiError("bad gateway", 502))).toBe("ambiguous");
    expect(classifyBrokerError(new FakeApiError("rate limited", 429))).toBe("ambiguous");
    expect(classifyBrokerError(new FakeApiError("timeout", 408))).toBe("ambiguous");
    expect(classifyBrokerError("weird")).toBe("ambiguous");
    expect(classifyBrokerError(new Error("fetch failed"))).toBe("ambiguous");
    expect(classifyBrokerError({ response: { status: 503 } })).toBe("ambiguous");
    expect(classifyBrokerError({ response: { status: 403 } })).toBe("rejected");
  });
});
