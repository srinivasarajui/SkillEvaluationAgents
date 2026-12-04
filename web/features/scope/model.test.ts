import { describe, expect, it } from "vitest";
import { type Chip, chipLabel, groupByKind, removeChip, sameChips, type ScopeTerm, suggestTerms, toItems, upsertChip } from "./model";
import { recheckSummary } from "./recheck-button";

const term = (id: string, name: string, kind: ScopeTerm["kind"], aliases: string[] = []): ScopeTerm => ({
  id, name, kind, aliases, versions: [], parent_id: null, parent_name: null, relation: null, status: "active", builtins: [],
});
const TERMS = [
  term("v_react", "React", "framework", ["ReactJS"]),
  term("v_redux", "Redux", "library"),
  term("v_react_redux", "React Redux", "library", ["react-redux"]),
  term("v_usereducer", "useReducer", "concept"),
  term("v_zustand", "Zustand", "library"),
];
const chip = (term_id: string, name: string, kind: Chip["kind"], mode: Chip["mode"] = "include"): Chip => ({ term_id, name, kind, mode, version: null, note: "" });

describe("scope chip helpers", () => {
  it("suggests exact, then prefix, then contains matches, skipping chosen terms", () => {
    expect(suggestTerms(TERMS, "redux", new Set()).map((t) => t.id)).toEqual(["v_redux", "v_react_redux"]);
    expect(suggestTerms(TERMS, "react", new Set()).map((t) => t.id)).toEqual(["v_react", "v_react_redux"]);
    expect(suggestTerms(TERMS, "reactjs", new Set()).map((t) => t.id)).toEqual(["v_react"]);
    expect(suggestTerms(TERMS, "react", new Set(["v_react"])).map((t) => t.id)).toEqual(["v_react_redux"]);
    expect(suggestTerms(TERMS, "  ", new Set())).toEqual([]);
  });

  it("groups chips by kind in a fixed order", () => {
    const groups = groupByKind([chip("v_zustand", "Zustand", "library"), chip("v_react", "React", "framework"), chip("v_usereducer", "useReducer", "concept")]);
    expect(groups.map((g) => g.label)).toEqual(["Frameworks", "Libraries", "Topics and concepts"]);
  });

  it("adds, replaces and removes chips, and compares them ignoring order", () => {
    let cs = upsertChip([], chip("v_react", "React", "framework"));
    cs = upsertChip(cs, chip("v_redux", "Redux", "library", "exclude"));
    cs = upsertChip(cs, { ...chip("v_react", "React", "framework"), version: "19" });
    expect(cs.map(chipLabel)).toEqual(["React 19", "Redux"]);
    expect(toItems(cs)).toEqual([
      { term_id: "v_react", mode: "include", version: "19", note: "" },
      { term_id: "v_redux", mode: "exclude", version: null, note: "" },
    ]);
    expect(sameChips(cs, [...cs].reverse())).toBe(true);
    expect(removeChip(cs, "v_react").map((c) => c.term_id)).toEqual(["v_redux"]);
  });

  it("summarises a re-check run in plain words", () => {
    expect(recheckSummary({ checked: 0, passed: 0, failed: 0, pending: 0 })).toMatch(/already checked/);
    expect(recheckSummary({ checked: 5, passed: 3, failed: 1, pending: 1 })).toBe("5 checked, 3 in scope, 1 out of scope, 1 still waiting for a check.");
  });
});
