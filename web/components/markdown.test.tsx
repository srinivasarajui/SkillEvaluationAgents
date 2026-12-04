import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown } from "./markdown";

describe("Markdown", () => {
  it("renders paragraphs, inline code and fenced code", () => {
    const { container } = render(<Markdown text={"Use `map` here.\n\n```js\nconst a = 1;\n```\nAfter."} />);
    expect(container.querySelectorAll("p")).toHaveLength(2);
    expect(container.querySelector("p code")?.textContent).toBe("map");
    expect(container.querySelector("pre code")?.textContent).toBe("const a = 1;");
  });

  it("never turns content into HTML", () => {
    const { container } = render(<Markdown text={'<img src=x onerror="alert(1)"> <script>alert(1)</script>'} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toContain("<img src=x");
  });
});
