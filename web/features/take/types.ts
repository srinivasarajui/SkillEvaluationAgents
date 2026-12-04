import type { InferResponseType } from "hono/client";
import type { api } from "@/lib/api";

type S = (typeof api.session)[":token"];
export type TakeInfo = InferResponseType<S["$get"], 200>;
export type TakeState = InferResponseType<S["current"]["$get"], 200>;
export type TakeItem = NonNullable<TakeState["item"]>;

/** What the person has entered for the current item; which field is used depends on the item type. */
export interface Answer {
  selected?: number | number[] | null;
  matches?: (number | null)[];
  order?: number[];
  text?: string;
  code?: string;
}

export const optionsOf = (item: TakeItem) => (Array.isArray(item.options) ? (item.options as string[]) : []);
export const leftOf = (item: TakeItem) => (Array.isArray(item.left) ? (item.left as string[]) : []);
export const rightOf = (item: TakeItem) => (Array.isArray(item.right) ? (item.right as string[]) : []);
export const itemsOf = (item: TakeItem) => (Array.isArray(item.items) ? (item.items as string[]) : []);

/** The starting answer for a freshly shown item. */
export function initialAnswer(item: TakeItem): Answer {
  switch (item.type) {
    case "mcq_single":
      return { selected: null };
    case "mcq_multi":
      return { selected: [] };
    case "matching":
      return { matches: leftOf(item).map(() => null) };
    case "ordering":
      return { order: itemsOf(item).map((_, i) => i) };
    case "coding":
      return { code: typeof item.starter_code === "string" ? item.starter_code : "" };
    default:
      return { text: "" };
  }
}

/** True when nothing meaningful was entered (the page asks before submitting an empty answer). */
export function isEmptyAnswer(item: TakeItem, a: Answer): boolean {
  switch (item.type) {
    case "mcq_single":
      return a.selected === null || a.selected === undefined;
    case "mcq_multi":
      return !Array.isArray(a.selected) || a.selected.length === 0;
    case "matching":
      return !a.matches || a.matches.every((m) => m === null);
    case "ordering":
      return false;
    case "coding": {
      const code = (a.code ?? "").trim();
      return !code || code === String(item.starter_code ?? "").trim();
    }
    default:
      return !(a.text ?? "").trim();
  }
}

/** The request body for POST /answer. */
export function answerPayload(item: TakeItem, a: Answer) {
  switch (item.type) {
    case "mcq_single":
    case "mcq_multi":
      return { item_id: item.id, selected: a.selected ?? null };
    case "matching":
      return { item_id: item.id, matches: a.matches ?? [] };
    case "ordering":
      return { item_id: item.id, order: a.order ?? [] };
    case "coding":
      return { item_id: item.id, code: a.code ?? "" };
    default:
      return { item_id: item.id, text: a.text ?? "" };
  }
}

/** Remaining-time thresholds (seconds) that are announced to screen readers, once each. */
export function announcementFor(prev: number, next: number, total: number): string | null {
  const marks = [600, 300, 60].filter((m) => m < total);
  for (const m of marks) if (prev > m && next <= m) return `${m / 60} minute${m === 60 ? "" : "s"} left.`;
  if (prev > 0 && next <= 0) return "Time is up. Your answers are being submitted.";
  return null;
}

/** The calm "nearly done" state (turmeric, never red): the last 2 minutes, or the last fifth of a very short test. */
export const isNearEnd = (remaining: number, total: number) => remaining > 0 && remaining <= Math.min(120, Math.max(60, total * 0.2));
