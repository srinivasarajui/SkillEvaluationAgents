import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LoginIllustration } from "./login-illustration";

describe("LoginIllustration", () => {
  it("is an image with a text alternative that includes the Telugu question", () => {
    render(<LoginIllustration />);
    const img = screen.getByRole("img", { name: /ardham avuthundaa/i });
    expect(img.tagName.toLowerCase()).toBe("svg");
    expect(img.querySelector("desc")?.textContent).toContain("అర్థమవుతుందా?");
    expect(img.querySelector("script")).toBeNull();
  });
});
