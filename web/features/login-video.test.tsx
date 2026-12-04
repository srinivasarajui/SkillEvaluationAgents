import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { LoginVideo } from "./login-video";

describe("LoginVideo", () => {
  it("loads a YouTube player only after a click", async () => {
    const { container } = render(<LoginVideo video={{ kind: "youtube", id: "abcdefghijk" }} />);
    expect(container.querySelector("iframe")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /play the clip/i }));
    const frame = container.querySelector("iframe");
    expect(frame?.getAttribute("src")).toContain("youtube-nocookie.com/embed/abcdefghijk");
    expect(frame?.getAttribute("title")).toBe("Ardhamaindha? clip");
  });
  it("shows a file video with controls and no autoplay, plus the caption", () => {
    const { container } = render(<LoginVideo video={{ kind: "file", src: "/media/a.mp4" }} caption="Neeku ardham avuthundaa?" />);
    const v = container.querySelector("video");
    expect(v?.hasAttribute("controls")).toBe(true);
    expect(v?.hasAttribute("autoplay")).toBe(false);
    expect(screen.getByText("Neeku ardham avuthundaa?")).toBeTruthy();
  });
});
