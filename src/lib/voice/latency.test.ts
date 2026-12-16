import { describe, expect, it } from "vitest";
import { isPlausibleLatency, percentile, summariseTurnLatency } from "./latency";

describe("turn latency", () => {
  it("has no percentile for no turns", () => {
    expect(percentile([], 50)).toBeNull();
    expect(summariseTurnLatency([])).toEqual({ count: 0, p50: null, p90: null });
  });
  it("takes nearest-rank p50 and p90", () => {
    const xs = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    expect(percentile(xs, 50)).toBe(500);
    expect(percentile(xs, 90)).toBe(900);
  });
  it("does not depend on input order and a single value is every percentile", () => {
    expect(percentile([900, 100, 500], 50)).toBe(500);
    expect(summariseTurnLatency([1200])).toEqual({ count: 1, p50: 1200, p90: 1200 });
  });
  it("rejects negative and absurd latencies", () => {
    expect(isPlausibleLatency(-1)).toBe(false);
    expect(isPlausibleLatency(90_000)).toBe(false);
    expect(isPlausibleLatency(1500)).toBe(true);
  });
});
