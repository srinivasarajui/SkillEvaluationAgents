/**
 * Near-duplicate detection (ARCHITECTURE §7, §8.3): Jaccard similarity on 5-word shingles, with a MinHash
 * signature stored per question for quick comparison. Pure code, no vector database.
 */

export const SHINGLE = 5;
export const MINHASH_SIZE = 64;
/** Similarity at or above this counts as a near-duplicate. */
export const DUPLICATE_THRESHOLD = 0.8;

/** Lower-case words, punctuation dropped. Markdown code and prose are treated alike. */
export function words(text: string): string[] {
  return text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(/\s+/).filter(Boolean);
}

/** Word shingles; texts shorter than the shingle size become one shingle. */
export function shingles(text: string, k = SHINGLE): Set<string> {
  const w = words(text);
  const out = new Set<string>();
  if (!w.length) return out;
  if (w.length <= k) {
    out.add(w.join(" "));
    return out;
  }
  for (let i = 0; i + k <= w.length; i++) out.add(w.slice(i, i + k).join(" "));
  return out;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** 32-bit FNV-1a. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Fixed per-position hash parameters (deterministic, odd multipliers). */
const PARAMS = Array.from({ length: MINHASH_SIZE }, (_, i) => ({
  a: (Math.imul(i + 1, 0x9e3779b1) | 1) >>> 0,
  b: Math.imul(i + 7, 0x85ebca6b) >>> 0,
}));

export function minhash(set: Set<string>): number[] {
  const sig = new Array<number>(MINHASH_SIZE).fill(0xffffffff);
  for (const s of set) {
    const h = fnv1a(s);
    for (let i = 0; i < MINHASH_SIZE; i++) {
      const v = (Math.imul(PARAMS[i]!.a, h) + PARAMS[i]!.b) >>> 0;
      if (v < sig[i]!) sig[i] = v;
    }
  }
  return sig;
}

/** Estimated Jaccard similarity from two signatures. */
export function minhashSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let same = 0;
  for (let i = 0; i < n; i++) if (a[i] === b[i]) same++;
  return same / n;
}

/** Text a question is compared on: its prompt (code included). */
export const dedupText = (prompt: string) => prompt;

export interface DedupCandidate {
  id: string;
  prompt: string;
}

export interface NearestMatch {
  id: string;
  similarity: number;
}

/** Most similar candidate (exact Jaccard on shingles), or null when there are none. */
export function nearest(prompt: string, pool: Iterable<DedupCandidate>): NearestMatch | null {
  const mine = shingles(dedupText(prompt));
  let best: NearestMatch | null = null;
  for (const c of pool) {
    const sim = jaccard(mine, shingles(dedupText(c.prompt)));
    if (!best || sim > best.similarity) best = { id: c.id, similarity: Math.round(sim * 1000) / 1000 };
  }
  return best;
}
