import { describe, expect, it } from "vitest";
import { announcementFor, answerPayload, initialAnswer, isEmptyAnswer, isNearEnd, type TakeItem } from "./types";

const item = (type: string, extra: Record<string, unknown> = {}) => ({ id: "it_1", type, prompt: "Q?", ...extra }) as unknown as TakeItem;

describe("initialAnswer / isEmptyAnswer / answerPayload", () => {
  it("single choice starts unselected and sends the chosen index", () => {
    const q = item("mcq_single", { options: ["a", "b"] });
    const a = initialAnswer(q);
    expect(isEmptyAnswer(q, a)).toBe(true);
    expect(isEmptyAnswer(q, { selected: 0 })).toBe(false);
    expect(answerPayload(q, { selected: 1 })).toEqual({ item_id: "it_1", selected: 1 });
  });

  it("multiple choice starts with an empty list", () => {
    const q = item("mcq_multi", { options: ["a", "b", "c"] });
    expect(initialAnswer(q)).toEqual({ selected: [] });
    expect(isEmptyAnswer(q, { selected: [] })).toBe(true);
    expect(answerPayload(q, { selected: [0, 2] })).toEqual({ item_id: "it_1", selected: [0, 2] });
  });

  it("matching has one empty slot per left item", () => {
    const q = item("matching", { left: ["x", "y", "z"], right: ["1", "2", "3", "4"] });
    expect(initialAnswer(q)).toEqual({ matches: [null, null, null] });
    expect(isEmptyAnswer(q, { matches: [null, 2, null] })).toBe(false);
    expect(answerPayload(q, { matches: [1, 0, null] })).toEqual({ item_id: "it_1", matches: [1, 0, null] });
  });

  it("ordering starts in the shown order and is never empty", () => {
    const q = item("ordering", { items: ["a", "b", "c"] });
    expect(initialAnswer(q)).toEqual({ order: [0, 1, 2] });
    expect(isEmptyAnswer(q, initialAnswer(q))).toBe(false);
    expect(answerPayload(q, { order: [2, 0, 1] })).toEqual({ item_id: "it_1", order: [2, 0, 1] });
  });

  it("code starts from the starter code, and unchanged starter code counts as empty", () => {
    const q = item("coding", { language: "python", starter_code: "def f():\n    pass" });
    const a = initialAnswer(q);
    expect(a.code).toBe("def f():\n    pass");
    expect(isEmptyAnswer(q, a)).toBe(true);
    expect(isEmptyAnswer(q, { code: "def f():\n    return 1" })).toBe(false);
    expect(answerPayload(q, { code: "x" })).toEqual({ item_id: "it_1", code: "x" });
  });

  it("written answers and follow-ups send text; whitespace is empty", () => {
    for (const type of ["text", "followup"]) {
      const q = item(type);
      expect(initialAnswer(q)).toEqual({ text: "" });
      expect(isEmptyAnswer(q, { text: "   " })).toBe(true);
      expect(answerPayload(q, { text: "Because" })).toEqual({ item_id: "it_1", text: "Because" });
    }
  });
});

describe("timer announcements", () => {
  it("announces 10, 5 and 1 minutes left once each, then time up", () => {
    const total = 30 * 60;
    expect(announcementFor(601, 600, total)).toBe("10 minutes left.");
    expect(announcementFor(600, 599, total)).toBeNull();
    expect(announcementFor(301, 300, total)).toBe("5 minutes left.");
    expect(announcementFor(61, 60, total)).toBe("1 minute left.");
    expect(announcementFor(1, 0, total)).toBe("Time is up. Your answers are being submitted.");
    expect(announcementFor(0, 0, total)).toBeNull();
  });

  it("skips thresholds that are not below the test length", () => {
    expect(announcementFor(601, 600, 600)).toBeNull();
    expect(announcementFor(301, 300, 600)).toBe("5 minutes left.");
  });

  it("is nearly done in the last 5 minutes, or the last fifth of a short test", () => {
    expect(isNearEnd(121, 3600)).toBe(false);
    expect(isNearEnd(120, 3600)).toBe(true);
    expect(isNearEnd(0, 3600)).toBe(false);
    expect(isNearEnd(60, 300)).toBe(true);
    expect(isNearEnd(61, 300)).toBe(false);
  });
});
