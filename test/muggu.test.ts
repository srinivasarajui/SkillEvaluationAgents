import { describe, expect, it } from "vitest";
import { weeklyCounts } from "../src/services/muggu";

describe("weeklyCounts", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const daysAgo = (d: number) => new Date(now - d * 86_400_000).toISOString();
  it("buckets finished sessions into weeks, oldest first, and ignores older or future ones", () => {
    expect(weeklyCounts([daysAgo(1), daysAgo(2), daysAgo(8), daysAgo(55), daysAgo(57), daysAgo(-1)], now)).toEqual([1, 0, 0, 0, 0, 0, 1, 2]);
  });
  it("is all zeros with no sessions", () => {
    expect(weeklyCounts([], now, 4)).toEqual([0, 0, 0, 0]);
  });
});
