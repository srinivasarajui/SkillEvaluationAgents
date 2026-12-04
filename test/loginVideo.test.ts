import { describe, expect, it } from "vitest";
import { parseLoginVideo } from "../src/lib/loginVideo";
import { req } from "./helpers";

describe("parseLoginVideo", () => {
  it("is off when unset or blank", () => {
    expect(parseLoginVideo(undefined)).toBeNull();
    expect(parseLoginVideo("  ")).toBeNull();
  });
  it("reads YouTube links in every common form", () => {
    for (const u of [
      "https://www.youtube.com/watch?v=abcdefghijk&t=10s",
      "https://youtu.be/abcdefghijk",
      "https://youtube.com/shorts/abcdefghijk",
      "https://www.youtube-nocookie.com/embed/abcdefghijk",
      "https://m.youtube.com/watch?v=abcdefghijk",
    ])
      expect(parseLoginVideo(u)).toEqual({ kind: "youtube", id: "abcdefghijk" });
  });
  it("accepts same-origin paths and https files", () => {
    expect(parseLoginVideo("/media/ardhamaindha.mp4")).toEqual({ kind: "file", src: "/media/ardhamaindha.mp4" });
    expect(parseLoginVideo("https://cdn.example.com/a.webm")).toEqual({ kind: "file", src: "https://cdn.example.com/a.webm" });
  });
  it("ignores unsafe or broken values", () => {
    for (const u of ["http://example.com/a.mp4", "javascript:alert(1)", "//evil.example/a.mp4", "https://youtube.com/watch?v=bad", "not a url", "data:video/mp4;base64,AAAA"])
      expect(parseLoginVideo(u)).toBeNull();
  });
});

describe("GET /api/sign-in-options", () => {
  it("has no video by default", async () => {
    const r = await req("/api/sign-in-options");
    expect(r.status).toBe(200);
    expect(r.json.login_video).toBeNull();
  });
});
