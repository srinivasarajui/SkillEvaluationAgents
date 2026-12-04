/**
 * Seeded random numbers for a session (architecture §4.10). Each purpose ("first", "select", "surprise",
 * "surprise-kind", "exposure", "present") has its own stream, derived as sfc32(hash(seed|purpose|seq)),
 * so one draw never shifts another and a session's path can be replayed from its seed.
 */
export type Rng = () => number;

/** A fresh 128-bit seed as 32 hex characters. */
export function newSeed(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** cyrb128: four 32-bit hashes of a string. */
function cyrb128(str: string): [number, number, number, number] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

function sfc32(a: number, b: number, c: number, d: number): Rng {
  return () => {
    a |= 0; b |= 0; c |= 0; d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

/** The stream for one purpose at one step of a session. */
export function rngFor(seed: string, purpose: string, seq: number): Rng {
  const [a, b, c, d] = cyrb128(`${seed}|${purpose}|${seq}`);
  const r = sfc32(a, b, c, d);
  for (let i = 0; i < 12; i++) r(); // warm up
  return r;
}

/** One draw from a stream (the first value). */
export const draw = (seed: string, purpose: string, seq: number) => rngFor(seed, purpose, seq)();
