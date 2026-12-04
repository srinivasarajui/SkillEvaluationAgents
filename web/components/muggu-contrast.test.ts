/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** WCAG 1.4.11: the Muggu marks that carry meaning (skipped dot, current question) need 3:1 on the ground. */

type Oklch = [number, number, number];
// Read from disk: the test runner empties imported CSS.
const css = readFileSync(`${process.cwd()}/web/styles/theme.css`, "utf8");
const root = css.slice(css.indexOf(":root"), css.indexOf(".chrome {"));

const OKLCH = /oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/;
function parseColor(value: string, mode: 0 | 1): Oklch {
  const v = value.trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(v);
  if (ref) return token(ref[1]!, mode);
  const ld = /^light-dark\((.*)\)$/.exec(v);
  if (ld) {
    // Split the two arguments at the top-level comma.
    let depth = 0;
    for (let i = 0; i < ld[1]!.length; i++) {
      const ch = ld[1]![i];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === "," && depth === 0) return parseColor(mode === 0 ? ld[1]!.slice(0, i) : ld[1]!.slice(i + 1), mode);
    }
  }
  const m = OKLCH.exec(v);
  if (!m) throw new Error(`can't parse ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function token(name: string, mode: 0 | 1): Oklch {
  const m = new RegExp(`\\n\\s*${name}:\\s*([^;]+);`).exec(root);
  if (!m) throw new Error(`missing ${name}`);
  return parseColor(m[1]!, mode);
}

function luminance([L, C, h]: Oklch) {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  const r = clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
  const g = clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
  const bl = clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}
const contrast = (x: Oklch, y: Oklch) => {
  const [a, b] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (a! + 0.05) / (b! + 0.05);
};

describe("Muggu mark contrast", () => {
  for (const mode of [0, 1] as const) {
    for (const mark of ["--muggu-dot", "--muggu-current"]) {
      for (const ground of ["--background", "--card"]) {
        it(`${mark} on ${ground} (${mode === 0 ? "light" : "dark"}) is at least 3:1`, () => {
          expect(contrast(token(mark, mode), token(ground, mode))).toBeGreaterThanOrEqual(3);
        });
      }
    }
  }
});
