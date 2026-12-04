import { describe, expect, it } from "vitest";
import {
  AwayTracker, BLUR_MIN_MS, cameraErrorKind, EventQueue, FaceTracker, HIDDEN_MIN_MS, lightingHint, MAX_PENDING, nextSampleDelay,
  nextSnapshotDelay, NO_FACE_MIN_MS, type ProctorEvent,
} from "./signals";

const collect = () => {
  const out: ProctorEvent[] = [];
  return { out, emit: (e: ProctorEvent) => out.push(e) };
};

describe("AwayTracker", () => {
  it("ignores a hidden tab under 1 s and a blur under 2 s", () => {
    const { out, emit } = collect();
    const t = new AwayTracker(emit);
    t.hidden(0);
    t.visible(HIDDEN_MIN_MS - 1);
    t.blur(10_000);
    t.focus(10_000 + BLUR_MIN_MS - 1);
    expect(out).toEqual([]);
  });

  it("records longer periods with their duration", () => {
    const { out, emit } = collect();
    const t = new AwayTracker(emit);
    t.hidden(1_000);
    t.visible(4_000);
    t.blur(20_000);
    t.focus(25_000);
    expect(out.map((e) => [e.type, e.duration_ms])).toEqual([["tab_hidden", 3_000], ["window_blur", 5_000]]);
    expect(out[0]!.at).toBe(new Date(1_000).toISOString());
  });

  it("counts a tab switch (blur, then hidden) once", () => {
    const { out, emit } = collect();
    const t = new AwayTracker(emit);
    t.blur(0);
    t.hidden(5);
    t.visible(8_000);
    t.focus(8_010);
    expect(out.map((e) => e.type)).toEqual(["tab_hidden"]);
  });
});

describe("FaceTracker", () => {
  it("records a no-face period of 10 s or more, once, with its length", () => {
    const { out, emit } = collect();
    const flags: string[] = [];
    const f = new FaceTracker(emit, (t) => flags.push(t));
    f.sample(0, 0);
    f.sample(0, 5_000);
    f.sample(0, NO_FACE_MIN_MS);
    f.sample(0, 14_000);
    f.sample(1, 16_000);
    expect(out.map((e) => [e.type, e.duration_ms])).toEqual([["no_face", 16_000]]);
    expect(flags).toEqual(["no_face"]);
  });

  it("ignores short no-face moments", () => {
    const { out, emit } = collect();
    const f = new FaceTracker(emit);
    f.sample(0, 0);
    f.sample(1, 6_000);
    f.end(7_000);
    expect(out).toEqual([]);
  });

  it("records more than one face once per episode", () => {
    const { out, emit } = collect();
    const flags: string[] = [];
    const f = new FaceTracker(emit, (t) => flags.push(t));
    f.sample(2, 0);
    f.sample(3, 3_000);
    f.sample(1, 6_000);
    f.sample(2, 9_000);
    expect(out.map((e) => [e.type, e.detail?.faces])).toEqual([["multiple_faces", 2], ["multiple_faces", 2]]);
    expect(flags).toEqual(["multiple_faces", "multiple_faces"]);
  });

  it("closes an open no-face period when monitoring stops", () => {
    const { out, emit } = collect();
    const f = new FaceTracker(emit);
    f.sample(0, 0);
    f.end(30_000);
    expect(out.map((e) => e.duration_ms)).toEqual([30_000]);
  });
});

describe("EventQueue", () => {
  it("batches, restores failed batches in order, and caps what is pending", () => {
    const q = new EventQueue();
    for (let i = 0; i < MAX_PENDING + 20; i++) q.push({ type: "copy", at: String(i) });
    expect(q.size).toBe(MAX_PENDING);
    const batch = q.take(50);
    expect(batch[0]!.at).toBe("0");
    q.restore(batch);
    expect(q.take(1)[0]!.at).toBe("0");
  });
});

describe("helpers", () => {
  it("explains camera errors by kind", () => {
    expect(cameraErrorKind({ name: "NotAllowedError" })).toBe("denied");
    expect(cameraErrorKind({ name: "NotFoundError" })).toBe("not_found");
    expect(cameraErrorKind({ name: "NotReadableError" })).toBe("in_use");
    expect(cameraErrorKind(new Error("x"))).toBe("other");
  });

  it("gives a lighting hint only when the picture is too dark or too bright", () => {
    expect(lightingHint(30)).toMatch(/dark/);
    expect(lightingHint(240)).toMatch(/bright/);
    expect(lightingHint(128)).toBeNull();
  });

  it("samples faces every 2–5 s and takes snapshots every 1–5 min", () => {
    expect(nextSampleDelay(() => 0)).toBe(2_000);
    expect(nextSampleDelay(() => 0.999)).toBeLessThan(5_000);
    expect(nextSnapshotDelay(() => 0)).toBe(60_000);
    expect(nextSnapshotDelay(() => 0.999)).toBeLessThan(300_000);
  });
});
