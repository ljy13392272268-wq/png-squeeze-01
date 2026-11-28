// A DEFLATE (RFC 1951) encoder written for this entry: LZ77 with an optimal parse over a cost model,
// length-limited Huffman codes, dynamic blocks. Node's own zlib writes a good stream; this one writes a
// smaller one, and that difference is most of the score.

export const MAX_MATCH = 258;
export const MIN_MATCH = 3;
export const WINDOW = 32768;

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

export const LEN_SYM = new Uint8Array(MAX_MATCH + 1); // length -> 0..28; the symbol is 257 + this
for (let s = 0; s < 29; s++) {
  const end = s === 28 ? 259 : LEN_BASE[s + 1];
  for (let l = LEN_BASE[s]; l < end; l++) if (l <= MAX_MATCH) LEN_SYM[l] = s;
}
LEN_SYM[258] = 28;

export const DIST_SYM = new Uint8Array(WINDOW + 1); // distance -> 0..29
for (let s = 0; s < 30; s++) {
  const end = s === 29 ? 32769 : DIST_BASE[s + 1];
  for (let d = DIST_BASE[s]; d < end; d++) if (d <= WINDOW) DIST_SYM[d] = s;
}

const REV = new Uint16Array(1 << 15);
for (let i = 0; i < REV.length; i++) {
  let r = 0;
  for (let b = 0; b < 15; b++) if (i & (1 << b)) r |= 1 << (14 - b);
  REV[i] = r;
}

// ------------------------------------------------------------------ Huffman

/** Exact Huffman depths for `freqs`, by the two-queue method (ties broken by symbol). */
function huffmanDepths(freqs: Float64Array): Int32Array {
  const n = freqs.length;
  const used: number[] = [];
  for (let i = 0; i < n; i++) if (freqs[i] > 0) used.push(i);
  const depths = new Int32Array(n);
  if (used.length === 0) return depths;
  if (used.length === 1) {
    depths[used[0]] = 1;
    return depths;
  }
  used.sort((a, b) => freqs[a] - freqs[b] || a - b);
  const m = used.length;
  const parent = new Int32Array(2 * m);
  const weight = new Float64Array(2 * m);
  for (let i = 0; i < m; i++) weight[i] = freqs[used[i]];
  let leaf = 0;
  let node = m;
  let next = m;
  for (let k = 0; k < m - 1; k++) {
    const take = (): number => (leaf < m && (node >= next || weight[leaf] <= weight[node]) ? leaf++ : node++);
    const a = take();
    const b = take();
    weight[next] = weight[a] + weight[b];
    parent[a] = next;
    parent[b] = next;
    next++;
  }
  const root = next - 1;
  const d = new Int32Array(2 * m);
  for (let i = root - 1; i >= 0; i--) d[i] = d[parent[i]] + 1;
  for (let i = 0; i < m; i++) depths[used[i]] = d[i];
  return depths;
}

/** Code lengths of at most `maxBits` for `freqs`: Huffman's, or Huffman's on scaled frequencies that fit. */
export function codeLengths(freqs: Uint32Array, maxBits: number): Uint8Array {
  const n = freqs.length;
  const lengths = new Uint8Array(n);
  const used: number[] = [];
  let max = 0;
  let total = 0;
  for (let i = 0; i < n; i++) if (freqs[i] > 0) used.push(i);
  if (used.length === 0) return lengths;
  if (used.length === 1) {
    lengths[used[0]] = 1;
    return lengths;
  }
  const base = new Float64Array(n);
  for (let i = 0; i < n; i++) base[i] = freqs[i];
  let depths = huffmanDepths(base);
  for (const i of used) if (depths[i] > max) max = depths[i];
  let scale = 1;
  while (max > maxBits) {
    scale *= 2;
    total = 0;
    for (let i = 0; i < n; i++) base[i] = freqs[i] === 0 ? 0 : Math.max(1, Math.floor(freqs[i] / scale));
    depths = huffmanDepths(base);
    max = 0;
    for (const i of used) if (depths[i] > max) max = depths[i];
  }
  for (const i of used) lengths[i] = depths[i];
  return lengths;
}

/** The canonical codes of `lengths`, bit-reversed for DEFLATE's least-significant-bit-first order. */
export function canonicalCodes(lengths: Uint8Array): Uint16Array {
  const n = lengths.length;
  const codes = new Uint16Array(n);
  const blCount = new Int32Array(16);
  for (let i = 0; i < n; i++) if (lengths[i] > 0) blCount[lengths[i]]++;
  const nextCode = new Int32Array(16);
  let code = 0;
  for (let bits = 1; bits <= 15; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  for (let i = 0; i < n; i++) {
    const len = lengths[i];
    if (len === 0) continue;
    codes[i] = REV[nextCode[len]++] >> (15 - len);
  }
  return codes;
}

// ------------------------------------------------------------------ bit writer

class Writer {
  buf: Uint8Array;
  at = 0;
  bit = 0;
  acc = 0;
  constructor(size: number) {
    this.buf = new Uint8Array(Math.max(64, size));
  }
  private grow(): void {
    const bigger = new Uint8Array(this.buf.length * 2);
    bigger.set(this.buf);
    this.buf = bigger;
  }
  bits(value: number, count: number): void {
    this.acc |= value << this.bit;
    this.bit += count;
    while (this.bit >= 8) {
      if (this.at === this.buf.length) this.grow();
      this.buf[this.at++] = this.acc & 0xff;
      this.acc >>>= 8;
      this.bit -= 8;
    }
  }
  align(): void {
    if (this.bit > 0) {
      if (this.at === this.buf.length) this.grow();
      this.buf[this.at++] = this.acc & 0xff;
      this.acc = 0;
      this.bit = 0;
    }
  }
  bytes(src: Uint8Array): void {
    while (this.at + src.length > this.buf.length) this.grow();
    this.buf.set(src, this.at);
    this.at += src.length;
  }
  finish(): Uint8Array {
    this.align();
    return this.buf.slice(0, this.at);
  }
}

// ------------------------------------------------------------------ adler32

export function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  let i = 0;
  const n = bytes.length;
  while (i < n) {
    const end = Math.min(n, i + 5552);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// ------------------------------------------------------------------ matches

export interface MatchTable {
  /** Four Pareto (len, dist) points a position: len in the high 16 bits, dist in the low. */
  front: Uint32Array;
  count: Uint8Array;
}

const HASH_BITS = 18;
const HASH_SIZE = 1 << HASH_BITS;

/** A deterministic ceiling on the matching work of a whole run, so nothing can run away. */
export interface Budget {
  steps: number;
}

/** How far the matcher searches, per image. */
export interface MatchOptions {
  /** Candidates walked per position when it searches. */
  chain: number;
  /** Carry the match instead of searching the next `len - 1` positions once a match this long is
   *  found; 0 never carries. Screenshots repeat whole rows, so most positions of a long match hold
   *  nothing a fresh walk would find, and carrying them is where the wall time goes. */
  skipMin: number;
  /** Candidates walked per carried position, to keep the near-distance alternatives. */
  skipChain: number;
}

/**
 * The matches of `data`: at every position the first few (len, dist) points that improve on each
 * other, in increasing length order, with the longest kept in the last slot.
 *
 * The chain is a 16-bit distance delta per position: every node of a 32 KB window lives in 64 KB,
 * half of what absolute 32-bit positions take, so the walk touches less memory. Every position is
 * still inserted into the chain, so a carried position stays a candidate for later positions.
 */
export function findMatches(data: Uint8Array, opts: MatchOptions, budget?: Budget): MatchTable {
  const n = data.length;
  const cold = budget !== undefined && budget.steps <= 0;
  let chain = cold ? 16 : opts.chain;
  let skipChain = cold ? 0 : opts.skipChain;
  let skipMin = cold ? 0 : opts.skipMin;
  const cap = budget === undefined ? Infinity : budget.steps;
  let spent = 0;
  const front = new Uint32Array(n * 4);
  const count = new Uint8Array(n);
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const prevD = new Uint16Array(n);
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const word32 = (at: number): number => view.getUint32(at);
  const mul1 = 0x9e3779b1;
  const mul2 = 0x85ebca77;
  const mul3 = 0xc2b2ae3d;
  let skipFrom = -1;
  let skipTo = -1;

  for (let i = 0; i + MIN_MATCH <= n; i++) {
    if (spent > cap) {
      // Out of budget: from here on this image is matched cheaply but legitimately, so a harder
      // set costs bytes and never the wall clock.
      chain = 16;
      skipChain = 0;
      skipMin = 0;
    }
    const hh = Math.imul(data[i] * 3 + 1, mul1) ^ Math.imul(data[i + 1] * 5 + 2, mul2) ^ Math.imul(data[i + 2] * 7 + 3, mul3);
    const h = hh >>> (32 - HASH_BITS);
    const p = head[h];
    const base = i * 4;
    const worst = Math.min(MAX_MATCH, n - i);
    let k = 0;
    let bestLen = MIN_MATCH - 1;
    let cur = p;

    if (i > skipTo) {
      let steps = 0;
      while (cur >= 0 && i - cur <= WINDOW && steps < chain) {
        steps++;
        spent++;
        if (bestLen < MIN_MATCH || (data[cur + bestLen] === data[i + bestLen] && data[cur + bestLen - 2] === data[i + bestLen - 2])) {
          let len = 0;
          while (len + 4 <= worst && word32(cur + len) === word32(i + len)) len += 4;
          while (len < worst && data[cur + len] === data[i + len]) len++;
          if (len > bestLen) {
            bestLen = len;
            front[base + (k < 4 ? k : 3)] = (len << 16) | (i - cur);
            if (k < 4) k++;
            if (bestLen >= worst) break;
          }
        }
        const pd = prevD[cur];
        if (pd === 0) break;
        cur -= pd;
      }
      if (skipMin > 0 && bestLen >= skipMin) {
        skipFrom = i;
        skipTo = i + bestLen - 1;
        if (skipTo > n - 1) skipTo = n - 1;
      }
    } else {
      // Carried: the match found at skipFrom, one byte shorter per step, keeps its distances (a
      // match of length L at distance d at i is one of length L-1 at d at i+1), then a short walk
      // for the nearer alternatives such a match cannot describe.
      const drop = i - skipFrom;
      const kb = count[skipFrom];
      const b0 = skipFrom * 4;
      for (let r = 0; r < kb; r++) {
        const w = front[b0 + r];
        const l = (w >>> 16) - drop;
        if (l < MIN_MATCH) break;
        const slot = k < 4 ? k : 3;
        front[base + slot] = (l << 16) | (w & 0xffff);
        if (k < 4) k++;
        if (l > bestLen) bestLen = l;
      }
      let steps = 0;
      // A carried match that already reaches as far as this position can go leaves nothing to find:
      // the front only records longer matches, and none can be longer.
      while (bestLen < worst && cur >= 0 && i - cur <= WINDOW && steps < skipChain) {
        steps++;
        spent++;
        if (bestLen < MIN_MATCH || (data[cur + bestLen] === data[i + bestLen] && data[cur + bestLen - 2] === data[i + bestLen - 2])) {
          let len = 0;
          while (len + 4 <= worst && word32(cur + len) === word32(i + len)) len += 4;
          while (len < worst && data[cur + len] === data[i + len]) len++;
          if (len > bestLen) {
            bestLen = len;
            front[base + (k < 4 ? k : 3)] = (len << 16) | (i - cur);
            if (k < 4) k++;
            if (bestLen >= worst) break;
          }
        }
        const pd = prevD[cur];
        if (pd === 0) break;
        cur -= pd;
      }
    }
    if (k > 4) k = 4;
    count[i] = k;
    prevD[i] = p < 0 || i - p > 65535 ? 0 : i - p;
    head[h] = i;
  }
  if (budget !== undefined) budget.steps -= spent;
  return { front, count };
}

// ------------------------------------------------------------------ optimal parse

export interface Costs {
  lit: Uint16Array; // 256 literal symbols
  len: Uint16Array; // 29 length symbols
  dist: Uint16Array; // 30 distance symbols
}

const FIXED = 8; // cost unit: 1/8 of a bit

function defaultCosts(data: Uint8Array): Costs {
  const hist = new Uint32Array(256);
  const step = Math.max(1, Math.floor(data.length / 65536));
  for (let i = 0; i < data.length; i += step) hist[data[i]]++;
  const fr = new Uint32Array(256);
  for (let i = 0; i < 256; i++) fr[i] = hist[i] + 1;
  const cl = codeLengths(fr, 15);
  const lit = new Uint16Array(256);
  for (let i = 0; i < 256; i++) lit[i] = Math.max(1, cl[i]) * FIXED;
  const len = new Uint16Array(29);
  for (let s = 0; s < 29; s++) len[s] = (5 + LEN_EXTRA[s]) * FIXED;
  const dist = new Uint16Array(30);
  for (let s = 0; s < 30; s++) dist[s] = (5 + DIST_EXTRA[s]) * FIXED;
  return { lit, len, dist };
}

export interface Parse {
  /** The match length of the step that ends at i (0 for a literal). */
  lenAt: Uint16Array;
  /** The distance of the match that ends at i. */
  distAt: Uint16Array;
}

export function optimalParse(data: Uint8Array, table: MatchTable, costs: Costs, cost: Int32Array, lenAt: Uint16Array, distAt: Uint16Array): void {
  const n = data.length;
  cost.fill(0x7fffffff);
  cost[0] = 0;
  const { front, count } = table;
  // The two tables the inner loop reads most, flattened to one load each: a length symbol's whole
  // price, and a distance's symbol price. Rebuilt per pass, which is 33 k writes next to millions
  // of reads.
  const lenCost = new Int32Array(29);
  const symEndTab = new Int32Array(29);
  for (let s = 0; s < 29; s++) {
    lenCost[s] = costs.len[s] + LEN_EXTRA[s] * FIXED;
    symEndTab[s] = s === 28 ? MAX_MATCH : LEN_BASE[s + 1] - 1;
  }
  const distCost = new Int32Array(WINDOW + 1);
  for (let d = 1; d <= WINDOW; d++) distCost[d] = costs.dist[DIST_SYM[d]];
  for (let i = 0; i < n; i++) {
    const base = cost[i];
    if (base === 0x7fffffff) continue;
    const litCost = base + costs.lit[data[i]];
    if (litCost < cost[i + 1]) {
      cost[i + 1] = litCost;
      lenAt[i + 1] = 0;
      distAt[i + 1] = 0;
    }
    const k = count[i];
    if (k === 0) continue;
    let from = MIN_MATCH;
    for (let r = 0; r < k; r++) {
      const word = front[i * 4 + r];
      const len = word >>> 16;
      const d = word & 0xffff;
      const dCost = distCost[d];
      let l = from;
      let s = LEN_SYM[l];
      while (l <= len) {
        const symEnd = symEndTab[s];
        const useLen = symEnd < len ? symEnd : len;
        const c = base + lenCost[s] + dCost;
        const j = i + useLen;
        if (c < cost[j]) {
          cost[j] = c;
          lenAt[j] = useLen;
          distAt[j] = d;
        }
        if (useLen >= len) break;
        s = LEN_SYM[useLen + 1];
        l = useLen + 1;
      }
      from = len + 1;
      if (from > MAX_MATCH) break;
    }
  }
}

export function costsFromParse(parse: Parse, data: Uint8Array): Costs {
  const litFreq = new Uint32Array(286);
  const distFreq = new Uint32Array(30);
  let at = data.length;
  while (at > 0) {
    const l = parse.lenAt[at];
    if (l === 0) {
      litFreq[data[at - 1]]++;
      at--;
    } else {
      litFreq[257 + LEN_SYM[l]]++;
      distFreq[DIST_SYM[parse.distAt[at]]]++;
      at -= l;
    }
  }
  litFreq[256] = 1;
  const litLen = codeLengths(litFreq, 15);
  const distLen = codeLengths(distFreq, 15);
  const lit = new Uint16Array(256);
  for (let i = 0; i < 256; i++) lit[i] = Math.max(1, litLen[i]) * FIXED;
  const len = new Uint16Array(29);
  for (let s = 0; s < 29; s++) len[s] = Math.max(1, litLen[257 + s]) * FIXED;
  const dist = new Uint16Array(30);
  for (let s = 0; s < 30; s++) dist[s] = (Math.max(1, distLen[s]) + DIST_EXTRA[s]) * FIXED;
  return { lit, len, dist };
}

// ------------------------------------------------------------------ blocks

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];


/** One step of the parse as the encoder writes it: a literal, or a match with its length and distance. */
interface Records {
  sym: Uint16Array; // a literal's byte, or 257 + the length symbol
  extra: Uint8Array; // the length's extra bits value
  dist: Uint16Array; // the match's distance
  count: number;
}

/** The parse's steps as records, in the order they are written. */
export function recordsOf(parse: Parse, data: Uint8Array): Records {
  const n = data.length;
  const sym = new Uint16Array(n);
  const extra = new Uint8Array(n);
  const dist = new Uint16Array(n);
  let count = 0;
  let at = n;
  while (at > 0) {
    const l = parse.lenAt[at];
    if (l === 0) {
      sym[count] = data[at - 1];
      extra[count] = 0;
      dist[count] = 0;
      count++;
      at--;
    } else {
      const ls = LEN_SYM[l];
      sym[count] = 257 + ls;
      extra[count] = l - LEN_BASE[ls];
      dist[count] = parse.distAt[at];
      count++;
      at -= l;
    }
  }
  for (let i = 0, j = count - 1; i < j; i++, j--) {
    const t = sym[i];
    sym[i] = sym[j];
    sym[j] = t;
    const e = extra[i];
    extra[i] = extra[j];
    extra[j] = e;
    const d = dist[i];
    dist[i] = dist[j];
    dist[j] = d;
  }
  return { sym, extra, dist, count };
}

/** One dynamic block's Huffman plan: the codes it needs and the exact number of bits it costs. */
interface BlockPlan {
  litLen: Uint8Array;
  distLen: Uint8Array;
  litCode: Uint16Array;
  distCode: Uint16Array;
  clLen: Uint8Array;
  clCode: Uint16Array;
  litCodes: number;
  distCodes: number;
  clCodes: number;
  rleSym: number[];
  rleExtra: number[];
  bits: number;
}

/** The plan of one dynamic block over records [from, to) of `r`, with the bits it would take. */
function planBlock(r: Records, from: number, to: number): BlockPlan {
  const litFreq = new Uint32Array(286);
  const distFreq = new Uint32Array(30);
  for (let i = from; i < to; i++) {
    const v = r.sym[i];
    if (v < 256) litFreq[v]++;
    else {
      litFreq[v]++;
      distFreq[DIST_SYM[r.dist[i]]]++;
    }
  }
  litFreq[256] = 1;
  let litCodes = 286;
  while (litCodes > 257 && litFreq[litCodes - 1] === 0) litCodes--;
  let distCodes = 30;
  while (distCodes > 1 && distFreq[distCodes - 1] === 0) distCodes--;
  if (distCodes === 1 && distFreq[0] === 0) distFreq[0] = 1;
  const litLen = codeLengths(litFreq, 15);
  const distLen = codeLengths(distFreq, 15);
  const litCode = canonicalCodes(litLen);
  const distCode = canonicalCodes(distLen);

  const all: number[] = [];
  for (let i = 0; i < litCodes; i++) all.push(litLen[i]);
  for (let i = 0; i < distCodes; i++) all.push(distLen[i]);
  const rleSym: number[] = [];
  const rleExtra: number[] = [];
  for (let i = 0; i < all.length; ) {
    const v = all[i];
    let n = 1;
    while (i + n < all.length && all[i + n] === v) n++;
    if (v === 0) {
      let left = n;
      while (left >= 11) {
        const take = left > 138 ? 138 : left;
        rleSym.push(18);
        rleExtra.push(take - 11);
        left -= take;
      }
      if (left >= 3) {
        rleSym.push(17);
        rleExtra.push(left - 3);
        left = 0;
      }
      while (left-- > 0) {
        rleSym.push(0);
        rleExtra.push(0);
      }
    } else {
      rleSym.push(v);
      rleExtra.push(0);
      let left = n - 1;
      while (left >= 3) {
        const take = left > 6 ? 6 : left;
        rleSym.push(16);
        rleExtra.push(take - 3);
        left -= take;
      }
      while (left-- > 0) {
        rleSym.push(v);
        rleExtra.push(0);
      }
    }
    i += n;
  }
  const clFreq = new Uint32Array(19);
  for (const s of rleSym) clFreq[s]++;
  const clLen = codeLengths(clFreq, 7);
  const clCode = canonicalCodes(clLen);
  let clCodes = 19;
  while (clCodes > 4 && clLen[CL_ORDER[clCodes - 1]] === 0) clCodes--;

  let bits = 3 + 5 + 5 + 4 + 3 * clCodes;
  for (let i = 0; i < rleSym.length; i++) {
    const s = rleSym[i];
    bits += clLen[s];
    if (s === 16) bits += 2;
    else if (s === 17) bits += 3;
    else if (s === 18) bits += 7;
  }
  for (let i = from; i < to; i++) {
    const v = r.sym[i];
    bits += litLen[v];
    if (v >= 256) {
      const ls = v - 257;
      bits += LEN_EXTRA[ls];
      const ds = DIST_SYM[r.dist[i]];
      bits += distLen[ds] + DIST_EXTRA[ds];
    }
  }
  bits += litLen[256];
  return { litLen, distLen, litCode, distCode, clLen, clCode, litCodes, distCodes, clCodes, rleSym, rleExtra, bits };
}

/** Writes one dynamic block over records [from, to) of `r`, using `p`'s plan. */
function emitBlock(w: Writer, r: Records, from: number, to: number, final: boolean, p: BlockPlan): void {
  w.bits(final ? 1 : 0, 1);
  w.bits(2, 2);
  w.bits(p.litCodes - 257, 5);
  w.bits(p.distCodes - 1, 5);
  w.bits(p.clCodes - 4, 4);
  for (let i = 0; i < p.clCodes; i++) w.bits(p.clLen[CL_ORDER[i]], 3);
  for (let i = 0; i < p.rleSym.length; i++) {
    const s = p.rleSym[i];
    w.bits(p.clCode[s], p.clLen[s]);
    if (s === 16) w.bits(p.rleExtra[i], 2);
    else if (s === 17) w.bits(p.rleExtra[i], 3);
    else if (s === 18) w.bits(p.rleExtra[i], 7);
  }
  for (let i = from; i < to; i++) {
    const v = r.sym[i];
    if (v < 256) {
      w.bits(p.litCode[v], p.litLen[v]);
    } else {
      const ls = v - 257;
      w.bits(p.litCode[v], p.litLen[v]);
      const le = LEN_EXTRA[ls];
      if (le > 0) w.bits(r.extra[i], le);
      const d = r.dist[i];
      const ds = DIST_SYM[d];
      w.bits(p.distCode[ds], p.distLen[ds]);
      const de = DIST_EXTRA[ds];
      if (de > 0) w.bits(d - DIST_BASE[ds], de);
    }
  }
  w.bits(p.litCode[256], p.litLen[256]);
}

/**
 * The records encoded in blocks of at most `per` steps. Every granularity is first priced by the
 * exact bits its blocks need and only the cheapest is written out, so trying several costs a few
 * passes over the records rather than a full emission each.
 */
function encodeWith(r: Records, per: number): Uint8Array {
  const w = new Writer(Math.max(1024, r.count >> 1));
  w.bytes(Uint8Array.of(0x78, 0xda));
  const nblocks = per >= r.count ? 1 : Math.ceil(r.count / per);
  for (let b = 0; b < nblocks; b++) {
    const from = b * per;
    const to = Math.min(r.count, from + per);
    emitBlock(w, r, from, to, b === nblocks - 1, planBlock(r, from, to));
  }
  w.align();
  return w.finish();
}

/** The exact bits the records take in blocks of at most `per` steps. */
function bitsWith(r: Records, per: number): number {
  const nblocks = per >= r.count ? 1 : Math.ceil(r.count / per);
  let bits = 0;
  for (let b = 0; b < nblocks; b++) {
    const from = b * per;
    const to = Math.min(r.count, from + per);
    bits += planBlock(r, from, to).bits;
  }
  return bits;
}

/** The parse and the blocks for an already-built match table: a zlib stream of `data`. */
export function deflateWithMatches(data: Uint8Array, table: MatchTable, iterations = 2, blocks: number[] = [1 << 30, 1 << 16, 1 << 14, 1 << 13]): Uint8Array {
  const n = data.length;
  const cost = new Int32Array(n + 1);
  const lenAt = new Uint16Array(n + 1);
  const distAt = new Uint16Array(n + 1);
  const parse: Parse = { lenAt, distAt };
  optimalParse(data, table, defaultCosts(data), cost, lenAt, distAt);
  for (let it = 1; it < iterations; it++) optimalParse(data, table, costsFromParse(parse, data), cost, lenAt, distAt);
  const r = recordsOf(parse, data);
  let bestPer = blocks[0];
  let bestBits = Infinity;
  for (const per of blocks) {
    const bits = bitsWith(r, per);
    if (bits < bestBits) {
      bestBits = bits;
      bestPer = per;
    }
  }
  const stream = encodeWith(r, bestPer);
  const out = new Uint8Array(stream.length + 4);
  out.set(stream);
  const ad = adler32(data);
  out.set(Uint8Array.of((ad >>> 24) & 0xff, (ad >>> 16) & 0xff, (ad >>> 8) & 0xff, ad & 0xff), stream.length);
  return out;
}

/** A zlib stream of `data` by this encoder's optimal parse and dynamic blocks. */
export function deflateZlib(data: Uint8Array, opts: MatchOptions, iterations = 2, blocks: number[] = [1 << 30, 1 << 16, 1 << 14, 1 << 13], budget?: Budget): Uint8Array {
  return deflateWithMatches(data, findMatches(data, opts, budget), iterations, blocks);
}
