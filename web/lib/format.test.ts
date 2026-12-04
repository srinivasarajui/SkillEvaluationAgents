import { describe, expect, it } from "vitest";
import { formatClock, formatPercent, formatRelative, formatScore, spokenDuration, statusInfo, surpriseLabel } from "./format";
import { safeRedirect } from "./guards";

describe("formatting", () => {
  it("formats the clock as m:ss or h:mm:ss, never negative", () => {
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(3725)).toBe("1:02:05");
    expect(formatClock(-3)).toBe("0:00");
  });

  it("speaks durations in words", () => {
    expect(spokenDuration(245)).toBe("4 minutes 5 seconds");
    expect(spokenDuration(60)).toBe("1 minute");
    expect(spokenDuration(1)).toBe("1 second");
    expect(spokenDuration(0)).toBe("0 seconds");
  });

  it("formats scores and percentages, with a dash when missing", () => {
    expect(formatScore(7.26)).toBe("7.3");
    expect(formatScore(null)).toBe("–");
    expect(formatPercent(0.456)).toBe("46%");
    expect(formatPercent(undefined)).toBe("–");
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-01-10T12:00:00Z");
    expect(formatRelative("2026-01-10T11:57:00Z", now)).toMatch(/3 minutes ago/);
    expect(formatRelative(null, now)).toBe("–");
  });

  it("labels unknown statuses readably", () => {
    expect(statusInfo("some_new_status").label).toBe("some new status");
  });
});

describe("safeRedirect", () => {
  it("only allows same-site paths", () => {
    expect(safeRedirect("/admin/tests")).toBe("/admin/tests");
    expect(safeRedirect("//evil.example")).toBeUndefined();
    expect(safeRedirect("/\\evil.example")).toBeUndefined();
    expect(safeRedirect("https://evil.example")).toBeUndefined();
    expect(safeRedirect(42)).toBeUndefined();
  });
});

describe("surpriseLabel", () => {
  it("shows the rate as a share of questions, and None when off", () => {
    expect(surpriseLabel(0.15)).toBe("Up to 15% of questions");
    expect(surpriseLabel(0.2)).toBe("Up to 20% of questions");
    expect(surpriseLabel(0)).toBe("None");
    expect(surpriseLabel(null)).toBe("Up to 15% of questions");
  });
});
