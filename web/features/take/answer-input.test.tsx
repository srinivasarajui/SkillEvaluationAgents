import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { AnswerInput } from "./answer-input";
import { type Answer, initialAnswer, type TakeItem } from "./types";

const item = (type: string, extra: Record<string, unknown> = {}) => ({ id: "it_1", type, prompt: "Q?", ...extra }) as unknown as TakeItem;

/** Renders the input with real state and exposes the latest answer. */
function Harness({ q, onAnswer }: { q: TakeItem; onAnswer: (a: Answer) => void }) {
  const [value, setValue] = useState<Answer>(() => initialAnswer(q));
  return (
    <>
      <h2 id="prompt">Question</h2>
      <AnswerInput
        item={q}
        value={value}
        labelledBy="prompt"
        onChange={(a) => {
          setValue(a);
          onAnswer(a);
        }}
      />
    </>
  );
}

describe("AnswerInput", () => {
  it("ordering: items move with the keyboard and the move is announced", async () => {
    const user = userEvent.setup();
    let last: Answer = {};
    render(<Harness q={item("ordering", { items: ["One", "Two", "Three"] })} onAnswer={(a) => (last = a)} />);

    const down = screen.getByRole("button", { name: 'Move "One" down' });
    expect(screen.getByRole("button", { name: 'Move "One" up' })).toHaveProperty("disabled", true);
    down.focus();
    await user.keyboard("{Enter}");
    expect(last.order).toEqual([1, 0, 2]);
    expect(screen.getByRole("status").textContent).toBe('"One" moved to position 2 of 3.');
    const rows = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(rows[1]!.textContent).toContain("One");
  });

  it("matching: each left item has a labelled select", async () => {
    const user = userEvent.setup();
    let last: Answer = {};
    render(<Harness q={item("matching", { left: ["Alpha", "Beta"], right: ["First", "Second", "Extra"] })} onAnswer={(a) => (last = a)} />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Beta" }), "First");
    expect(last.matches).toEqual([null, 0]);
    expect(screen.getByText(/Some answers are not used/)).toBeTruthy();
  });

  it("single choice: options form a labelled radio group", async () => {
    const user = userEvent.setup();
    let last: Answer = {};
    render(<Harness q={item("mcq_single", { options: ["Wrong", "Right answer"] })} onAnswer={(a) => (last = a)} />);
    expect(screen.getByRole("radiogroup", { name: "Question" })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "Right answer" }));
    expect(last.selected).toBe(1);
  });

  it("code: Tab indents, and Esc then Tab leaves the editor", () => {
    let last: Answer = {};
    render(<Harness q={item("coding", { language: "python", starter_code: "" })} onAnswer={(a) => (last = a)} />);
    const editor = screen.getByRole("textbox", { name: "Your solution (python)" });
    expect(fireEvent.keyDown(editor, { key: "Tab" })).toBe(false); // default prevented: indent instead of moving focus
    expect(last.code).toBe("    ");
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(fireEvent.keyDown(editor, { key: "Tab" })).toBe(true); // browser default: focus moves on
  });
});
