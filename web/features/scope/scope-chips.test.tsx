import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { Chip, ScopeTerm } from "./model";
import { ScopeBadge } from "./scope-badge";
import { ScopeChipEditor } from "./scope-chips";

const term = (id: string, name: string, kind: ScopeTerm["kind"], extra: Partial<ScopeTerm> = {}): ScopeTerm => ({
  id, name, kind, aliases: [], versions: [], parent_id: null, parent_name: null, relation: null, status: "active", builtins: [], ...extra,
});
const TERMS = [
  term("v_react", "React", "framework", { versions: ["18", "19"], builtins: ["useState", "useReducer"] }),
  term("v_redux", "Redux", "library", { parent_id: "v_react", parent_name: "React", relation: "ecosystem" }),
  term("v_usereducer", "useReducer", "concept", { parent_id: "v_react", parent_name: "React", relation: "builtin" }),
];

function Harness({ initial = [], onChange, onCreateTerm }: { initial?: Chip[]; onChange?: (c: Chip[]) => void; onCreateTerm?: (t: { name: string; kind: ScopeTerm["kind"] }) => Promise<ScopeTerm> }) {
  const [chips, setChips] = useState<Chip[]>(initial);
  return (
    <ScopeChipEditor
      label="Scope chips"
      chips={chips}
      terms={TERMS}
      onCreateTerm={onCreateTerm}
      onChange={(c) => {
        setChips(c);
        onChange?.(c);
      }}
    />
  );
}

describe("ScopeChipEditor inside a dialog", () => {
  it("Escape closes the suggestions only; the dialog and the unsaved chips stay", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Scope</DialogTitle>
          <DialogDescription>Edit the scope.</DialogDescription>
          <Harness />
        </DialogContent>
      </Dialog>,
    );
    const input = screen.getByRole("combobox", { name: "Add a chip" });
    await user.type(input, "Rea");
    await user.keyboard("{Enter}");
    await user.type(input, "Re");
    expect(screen.getByRole("listbox", { name: "Suggestions" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input).toHaveProperty("value", "");
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("React")).toBeTruthy();
    // With the list closed and nothing typed, Escape closes the dialog as usual.
    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("ScopeChipEditor", () => {
  it("adds a chip from the suggestions with the keyboard, then picks a version", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: "Add a chip" });
    await user.type(input, "Rea");
    const list = screen.getByRole("listbox", { name: "Suggestions" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("React")]);
    await user.keyboard("{Enter}");
    expect(input).toHaveProperty("value", "");
    const chip = screen.getByText("React").closest("li")!;
    expect(chip.getAttribute("title")).toBe("Built in: useState, useReducer");
    await user.selectOptions(screen.getByRole("combobox", { name: "Version of React" }), "19");
    expect(screen.getByText("React 19")).toBeTruthy();
    expect(onChange.mock.lastCall![0]).toEqual([expect.objectContaining({ term_id: "v_react", version: "19", mode: "include" })]);
  });

  it("adds a leave-out chip and removes chips by name", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.selectOptions(screen.getByRole("combobox", { name: "Chip type" }), "exclude");
    await user.type(screen.getByRole("combobox", { name: "Add a chip" }), "redux");
    await user.click(screen.getByRole("option", { name: /Redux/ }));
    expect(screen.getByText("Leave out:")).toBeTruthy();
    expect(screen.getByText("Libraries")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove Redux" }));
    expect(onChange.mock.lastCall![0]).toEqual([]);
    expect(screen.getByText("No chips yet.")).toBeTruthy();
  });

  it("offers to add a name that is not in the vocabulary", async () => {
    const user = userEvent.setup();
    const onCreateTerm = vi.fn(async (t: { name: string; kind: ScopeTerm["kind"] }) => term("term_x", t.name, t.kind, { status: "draft" }));
    const onChange = vi.fn();
    render(<Harness onCreateTerm={onCreateTerm} onChange={onChange} />);
    await user.type(screen.getByRole("combobox", { name: "Add a chip" }), "Valtio");
    await user.click(screen.getByRole("button", { name: "Add “Valtio” as a new term" }));
    expect(onCreateTerm).toHaveBeenCalledWith({ name: "Valtio", kind: "library" });
    expect(onChange.mock.lastCall![0]).toEqual([expect.objectContaining({ term_id: "term_x", name: "Valtio" })]);
  });
});

describe("ScopeBadge", () => {
  it("shows a plain label for each check state", () => {
    render(
      <>
        <ScopeBadge status="pass" />
        <ScopeBadge status="fail" />
        <ScopeBadge status="pending" />
        <ScopeBadge status="overridden" />
      </>,
    );
    for (const label of ["In scope", "Out of scope", "Not checked", "Allowed by staff"]) expect(screen.getByText(label)).toBeTruthy();
  });
});
