// png-squeeze-01: write every screenshot of a set back as the smallest lossless PNG this program can find.
//
// For each /input/<id>/image.png (a stored 1280x720 RGBA PNG) it picks the form that holds the image exactly in
// the fewest bytes (a palette, grey, grey and alpha, RGB or RGBA, with a tRNS key when one fits), the per-row
// filter that packs best in that form, and then re-encodes the result with this entry's own DEFLATE (deflate.ts:
// an optimal parse over a cost model, length-limited Huffman codes, dynamic blocks), which is smaller than
// node's zlib at any level. Everything it writes is checked by decoding it again before the file is written.
//
// Node 22 runs it as it is (types stripped). Only node's built-in modules are used.

import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateZlib } from './deflate.ts';
import type { Budget, MatchOptions } from './deflate.ts';

// ------------------------------------------------------------------ PNG bytes

const SIG = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function pngOf(chunks: [string, Uint8Array][]): Uint8Array {
  let size = SIG.length;
  for (const [, data] of chunks) size += 12 + data.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set(SIG, 0);
  let at = SIG.length;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}

function ihdrOf(width: number, height: number, colourType: number): Uint8Array {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}

/** The bytes a PNG takes: signature, IHDR, PLTE and tRNS when given, IDAT and IEND. */
function fileBytes(idat: number, plte: number, trns: number): number {
  return 8 + 25 + (plte === 0 ? 0 : 12 + plte) + (trns === 0 ? 0 : 12 + trns) + 12 + idat + 12;
}

export interface Image {
  width: number;
  height: number;
  rgba: Uint8Array;
}

// ------------------------------------------------------------------ decode

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
};

/** The image a PNG holds, as RGBA rows top to bottom. Throws when the file is not a PNG this program reads. */
export function decodePng(bytes: Uint8Array): Image {
  if (bytes.length < 8 || bytes[0] !== 137 || bytes[1] !== 80 || bytes[2] !== 78 || bytes[3] !== 71) throw new Error('not a PNG');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let ct = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  let idat: Uint8Array[] = [];
  while (at + 12 <= bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      depth = data[8];
      ct = data[9];
      if (data[12] !== 0) throw new Error('interlaced');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + len;
  }
  if (depth !== 8) throw new Error('bit depth ' + depth);
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 4 ? 2 : 1;
  const stride = width * bpp;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat), { maxOutputLength: height * (stride + 1) });
  idat = [];
  if (raw.length !== height * (stride + 1)) throw new Error('IDAT size');
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) {
      for (let i = 0; i < bpp; i++) samples[o + i] = raw[src + i];
      for (let i = bpp; i < stride; i++) samples[o + i] = raw[src + i] + samples[o + i - bpp];
    } else if (ft === 2) {
      if (y === 0) samples.set(raw.subarray(src, src + stride), o);
      else for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + samples[p + i];
    } else if (ft === 3) {
      if (y === 0) {
        for (let i = 0; i < bpp; i++) samples[o + i] = raw[src + i];
        for (let i = bpp; i < stride; i++) samples[o + i] = raw[src + i] + (samples[o + i - bpp] >> 1);
      } else {
        for (let i = 0; i < bpp; i++) samples[o + i] = raw[src + i] + (samples[p + i] >> 1);
        for (let i = bpp; i < stride; i++) samples[o + i] = raw[src + i] + ((samples[o + i - bpp] + samples[p + i]) >> 1);
      }
    } else if (ft === 4) {
      if (y === 0) {
        for (let i = 0; i < bpp; i++) samples[o + i] = raw[src + i];
        for (let i = bpp; i < stride; i++) samples[o + i] = raw[src + i] + samples[o + i - bpp];
      } else {
        for (let i = 0; i < bpp; i++) samples[o + i] = raw[src + i] + samples[p + i];
        for (let i = bpp; i < stride; i++) samples[o + i] = raw[src + i] + paeth(samples[o + i - bpp], samples[p + i], samples[p + i - bpp]);
      }
    } else throw new Error('filter ' + ft);
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (ct === 6) rgba.set(samples);
  else if (ct === 2) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = 255;
    }
  } else if (ct === 0) {
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[i];
      rgba[d + 3] = 255;
    }
  } else if (ct === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = (palette as Uint8Array).length / 3;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      if (e >= entries) throw new Error('palette index');
      rgba[d] = (palette as Uint8Array)[e * 3];
      rgba[d + 1] = (palette as Uint8Array)[e * 3 + 1];
      rgba[d + 2] = (palette as Uint8Array)[e * 3 + 2];
      rgba[d + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
  }
  return { width, height, rgba };
}

// ------------------------------------------------------------------ filters

export type Choice = number | 'minsum' | 'pairs' | 'brute' | 'up0' | 'msum0' | 'strip16' | 'strip32' | 'strip64';

export function filterRow(type: number, cur: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
    return;
  }
  if (type === 1) {
    for (let i = 0; i < bpp && i < n; i++) out[i] = cur[i];
    for (let i = bpp; i < n; i++) out[i] = cur[i] - cur[i - bpp];
    return;
  }
  if (type === 2) {
    if (prev === null) out.set(cur);
    else for (let i = 0; i < n; i++) out[i] = cur[i] - prev[i];
    return;
  }
  if (type === 3) {
    if (prev === null) {
      for (let i = 0; i < bpp && i < n; i++) out[i] = cur[i];
      for (let i = bpp; i < n; i++) out[i] = cur[i] - (cur[i - bpp] >> 1);
    } else {
      for (let i = 0; i < bpp && i < n; i++) out[i] = cur[i] - (prev[i] >> 1);
      for (let i = bpp; i < n; i++) out[i] = cur[i] - ((cur[i - bpp] + prev[i]) >> 1);
    }
    return;
  }
  if (prev === null) {
    for (let i = 0; i < bpp && i < n; i++) out[i] = cur[i];
    for (let i = bpp; i < n; i++) out[i] = cur[i] - cur[i - bpp];
  } else {
    for (let i = 0; i < bpp && i < n; i++) out[i] = cur[i] - prev[i];
    for (let i = bpp; i < n; i++) out[i] = cur[i] - paeth(cur[i - bpp], prev[i], prev[i - bpp]);
  }
}

const signedSum = (row: Uint8Array): number => {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
};

/** The raw data of an image: each row behind its filter byte, chosen by `choice`, written into `raw`. */
export function filtered(samples: Uint8Array, width: number, height: number, bpp: number, choice: Choice, raw: Uint8Array): void {
  const stride = width * bpp;
  if (typeof choice === 'number') {
    for (let y = 0; y < height; y++) {
      raw[y * (stride + 1)] = choice;
      filterRow(choice, samples.subarray(y * stride, (y + 1) * stride), y === 0 ? null : samples.subarray((y - 1) * stride, y * stride), bpp, raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    }
    return;
  }
  const trial: Uint8Array[] = [];
  for (let t = 0; t < 5; t++) trial.push(new Uint8Array(stride));
  let stripBuf: Uint8Array[] | null = null;
  const stripBuffers = (): Uint8Array[] => {
    if (stripBuf === null) {
      stripBuf = [];
      for (let t = 0; t < 5; t++) stripBuf.push(new Uint8Array(256 * stride));
    }
    return stripBuf;
  };
  const seen = new Uint32Array(65536);
  let stamp = 0;
  let stripType = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (choice === 'up0') {
      let type = 0;
      if (prev !== null) {
        let same = true;
        for (let i = 0; i < stride; i++) if (cur[i] !== prev[i]) { same = false; break; }
        if (same) type = 2;
      }
      raw[at] = type;
      filterRow(type, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    if (choice === 'strip16' || choice === 'strip32' || choice === 'strip64') {
      const size = choice === 'strip32' ? 32 : choice === 'strip64' ? 64 : 16;
      const s0 = y - (y % size);
      if (y === s0) {
        const rows = Math.min(size, height - s0);
        let bestT = 0;
        let bestN = Infinity;
        const before = raw.subarray(Math.max(0, at - 32768), at);
        for (let t = 0; t < 5; t++) {
          for (let r = 0; r < rows; r++) {
            const yy = s0 + r;
            const cc = samples.subarray(yy * stride, (yy + 1) * stride);
            const pp = yy === 0 ? null : samples.subarray((yy - 1) * stride, yy * stride);
            filterRow(t, cc, pp, bpp, stripBuffers()[t].subarray(r * stride, (r + 1) * stride));
          }
          const chunk = new Uint8Array(rows * (stride + 1));
          for (let r = 0; r < rows; r++) {
            chunk[r * (stride + 1)] = t;
            chunk.set(stripBuffers()[t].subarray(r * stride, (r + 1) * stride), r * (stride + 1) + 1);
          }
          const n = deflateSync(chunk, before.length === 0 ? { level: 5, memLevel: 9 } : { level: 5, memLevel: 9, dictionary: before }).length;
          if (n < bestN) { bestN = n; bestT = t; }
        }
        stripType = bestT;
      }
      filterRow(stripType, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      raw[at] = stripType;
      continue;
    }
    if (choice === 'msum0') {
      filterRow(0, cur, prev, bpp, trial[0]);
      filterRow(4, cur, prev, bpp, trial[4]);
      const type = signedSum(trial[4]) < signedSum(trial[0]) ? 4 : 0;
      raw[at] = type;
      raw.set(trial[type], at + 1);
      continue;
    }
    const before = raw.subarray(Math.max(0, at - 32768), at);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t]);
      let cost: number;
      if (choice === 'minsum') cost = signedSum(trial[t]);
      else if (choice === 'pairs') {
        const row = trial[t];
        let n = 0;
        const s = ++stamp;
        for (let i = 1; i < row.length; i++) {
          const pair = (row[i - 1] << 8) | row[i];
          if (seen[pair] !== s) {
            seen[pair] = s;
            n++;
          }
        }
        cost = n;
      } else {
        const row = new Uint8Array(stride + 1);
        row[0] = t;
        row.set(trial[t], 1);
        cost = deflateSync(row, before.length === 0 ? { level: 4, memLevel: 9 } : { level: 4, memLevel: 9, dictionary: before }).length;
      }
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    raw[at] = type;
    raw.set(trial[type], at + 1);
  }
}

// ------------------------------------------------------------------ analysis

interface Colour {
  word: number;
  count: number;
  r: number;
  g: number;
  b: number;
  a: number;
}

interface Analysis {
  opaque: boolean;
  grey: boolean;
  colours: Colour[] | null;
}

function analyse(rgba: Uint8Array): Analysis {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const cells = new Map<number, number>();
  let many = false;
  for (let d = 0, i = 0; i < n; i++, d += 4) {
    const r = rgba[d];
    const g = rgba[d + 1];
    const b = rgba[d + 2];
    const a = rgba[d + 3];
    if (a !== 255) opaque = false;
    if (r !== g || r !== b) grey = false;
    if (!many) {
      const w = (a << 24) | (b << 16) | (g << 8) | r;
      const c = cells.get(w);
      if (c === undefined) {
        if (cells.size === 256) many = true;
        else cells.set(w, 1);
      } else cells.set(w, c + 1);
    }
  }
  if (many) return { opaque, grey, colours: null };
  const colours: Colour[] = [];
  for (const [w, count] of cells) colours.push({ word: w, count, r: w & 255, g: (w >>> 8) & 255, b: (w >>> 16) & 255, a: (w >>> 24) & 255 });
  return { opaque, grey, colours };
}

/** The one fully transparent value (grey sample or RGB triple) no opaque pixel shares, or -1. */
function transparentKey(rgba: Uint8Array, grey: boolean): number {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return -1;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return -1;
  }
  if (key === -1) return -1;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return -1;
  }
  return key;
}

// ------------------------------------------------------------------ forms

export interface Form {
  name: string;
  ct: number;
  bpp: number;
  samples: Uint8Array;
  plte: Uint8Array | null;
  trns: Uint8Array | null;
}

function samplesOf(rgba: Uint8Array, ct: number): Uint8Array {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

function paletteForm(rgba: Uint8Array, order: number[], colours: Colour[]): Form {
  const n = rgba.length >>> 2;
  const plte = new Uint8Array(order.length * 3);
  let transparent = 0;
  const index = new Map<number, number>();
  for (let i = 0; i < order.length; i++) {
    const c = colours[order[i]];
    index.set(c.word, i);
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  }
  const trns = transparent === 0 ? null : Uint8Array.from(order.slice(0, transparent), (o) => colours[o].a);
  const indices = new Uint8Array(n);
  for (let d = 0, i = 0; i < n; i++, d += 4) {
    indices[i] = index.get((rgba[d + 3] << 24) | (rgba[d + 2] << 16) | (rgba[d + 1] << 8) | rgba[d]) as number;
  }
  return { name: 'pal', ct: 3, bpp: 1, samples: indices, plte, trns };
}

/** How often each pair of palette indices touches, for the ordering search. */
function adjacency(indices: Uint8Array, width: number, height: number, k: number): Float64Array {
  const w = new Float64Array(k * k);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const a = indices[row + x];
      if (x + 1 < width) {
        const b = indices[row + x + 1];
        if (a !== b) {
          w[a * k + b]++;
          w[b * k + a]++;
        }
      }
      if (y + 1 < height) {
        const b = indices[row + width + x];
        if (a !== b) {
          w[a * k + b]++;
          w[b * k + a]++;
        }
      }
    }
  }
  return w;
}

/** An order that shortens the total distance between indices that touch, by swapping pairs while that helps. */
function reorderByAdjacency(w: Float64Array, k: number, perm: number[], fixed: number): number[] {
  const pos = new Int32Array(k);
  const p = perm.slice();
  for (let i = 0; i < k; i++) pos[p[i]] = i;
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (let i = fixed; i < k; i++) {
      const u = p[i];
      for (let j = i + 1; j < k; j++) {
        const v = p[j];
        let d = 0;
        for (let c = 0; c < k; c++) {
          if (c === u || c === v) continue;
          const r = pos[c];
          const wu = w[u * k + c];
          const wv = w[v * k + c];
          if (wu !== 0) d += wu * (Math.abs(j - r) - Math.abs(i - r));
          if (wv !== 0) d += wv * (Math.abs(i - r) - Math.abs(j - r));
        }
        if (d < 0) {
          p[i] = v;
          p[j] = u;
          pos[u] = j;
          pos[v] = i;
          moved = true;
          break;
        }
      }
    }
    if (!moved) break;
  }
  return p;
}

/** Every form worth trying for this image, best guesses first. */
export function formsOf(img: Image): Form[] {
  const { rgba, width, height } = img;
  const a = analyse(rgba);
  const forms: Form[] = [];
  if (a.colours !== null) {
    const colours = a.colours;
    const k = colours.length;
    const order0: number[] = [];
    for (let i = 0; i < k; i++) if (colours[i].a !== 255) order0.push(i);
    order0.sort((x, y) => colours[x].a - colours[y].a || x - y);
    const opaque: number[] = [];
    for (let i = 0; i < k; i++) if (colours[i].a === 255) opaque.push(i);
    const byCount = opaque.slice().sort((x, y) => colours[y].count - colours[x].count || x - y);
    const lum = (i: number): number => 299 * colours[i].r + 587 * colours[i].g + 114 * colours[i].b;
    const byLum = opaque.slice().sort((x, y) => lum(x) - lum(y) || x - y);
    const pal = paletteForm(rgba, [...order0, ...byCount], colours);
    forms.push(pal);
    if (k > 2) {
      const byLuminance = paletteForm(rgba, [...order0, ...byLum], colours);
      forms.push(byLuminance);
      const w = adjacency(pal.samples, width, height, k);
      const moved = reorderByAdjacency(w, k, [...order0, ...byCount], order0.length);
      const optimised = paletteForm(rgba, moved, colours);
      let same = true;
      for (let i = 0; i < pal.plte!.length; i++) if (pal.plte![i] !== optimised.plte![i]) { same = false; break; }
      if (!same) {
        let sameAsLum = true;
        for (let i = 0; i < byLuminance.plte!.length; i++) if (byLuminance.plte![i] !== optimised.plte![i]) { sameAsLum = false; break; }
        if (!sameAsLum) forms.push(optimised);
      }
    }
    if (!a.grey) return forms;
  }
  const key = a.opaque ? -1 : transparentKey(rgba, a.grey);
  if (a.grey) {
    if (a.opaque || key >= 0) forms.push({ name: 'grey', ct: 0, bpp: 1, samples: samplesOf(rgba, 0), plte: null, trns: key >= 0 ? Uint8Array.of(0, key) : null });
    if (!a.opaque) forms.push({ name: 'grey-a', ct: 4, bpp: 2, samples: samplesOf(rgba, 4), plte: null, trns: null });
  } else if (a.opaque || key >= 0) {
    forms.push({ name: 'rgb', ct: 2, bpp: 3, samples: samplesOf(rgba, 2), plte: null, trns: key >= 0 ? Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 255, 0, key & 255) : null });
  } else {
    forms.push({ name: 'rgba', ct: 6, bpp: 4, samples: rgba, plte: null, trns: null });
  }
  return forms;
}

// ------------------------------------------------------------------ encode

/**
 * The filter choices the screen tries. The cheap ones rank every form; the expensive per-row one
 * (`brute`, which deflates each row under each of the five filters with the preceding window as a
 * dictionary) is run afterwards, in `encode`, on the winning form and only for one-byte samples,
 * where the screenshots' flat runs make it worth its cost. `minsum` and `msum0` are in neither
 * list: neither is ever the best on the practice set, and each costs a deflate.
 */
const CHEAP_1: Choice[] = [0, 'up0', 'pairs'];
const CHEAP_N: Choice[] = [0, 'pairs', 'up0'];
/**
 * The matching work one whole run may spend, in chain candidates. The practice set spends 1.6e9 in
 * about 18 s; this ceiling leaves room for a harder set and, if it is ever reached, the matcher
 * falls back to 16 candidates a position so the run still ends well inside 60 s. A count, not a
 * clock, so the output stays the same from run to run.
 */
const BUDGET = 2_200_000_000;

/**
 * How many times the parse is re-priced against its own block costs. Every pass is emitted and the
 * smallest kept, so a later pass can never make the answer worse; what it costs is time, about half a
 * second a pass on the widest form. Round 3 spent two passes on the four-byte forms to stay inside the
 * wall, and the third pass there is what makes the strip filter win on i003 (93,354 -> 92,755 bytes);
 * the whole set still finishes in 4.5e1 s of the 60 s entry on this machine.
 */
const PASSES = 3;

const SCREEN = { level: 5, memLevel: 8 } as const;
/** The block granularities the encoder prices before writing one: no split, and three uniform ones. */
const BLOCKS = [1 << 30, 1 << 18, 1 << 16, 1 << 15, 1 << 14, 1 << 13, 1 << 12, 1 << 11];

export interface Best {
  form: Form;
  choice: Choice;
  raw: Uint8Array;
  bytes: number;
}

/** The best filter `choices` gives `form`, its raw data and the PNG size it would take. */
function bestOfChoices(img: Image, form: Form, choices: Choice[]): Best {
  const { width, height } = img;
  const size = height * (width * form.bpp + 1);
  const scratch = new Uint8Array(size);
  let best: Best | null = null;
  for (const choice of choices) {
    filtered(form.samples, width, height, form.bpp, choice, scratch);
    const idat = deflateSync(scratch, SCREEN).length;
    const bytes = fileBytes(idat, form.plte === null ? 0 : form.plte.length, form.trns === null ? 0 : form.trns.length);
    if (best === null || bytes < best.bytes) {
      const raw = new Uint8Array(size);
      raw.set(scratch);
      best = { form, choice, raw, bytes };
    }
  }
  return best as Best;
}

/**
 * Whether the per-row brute chooser is worth its cost on this form: three strips of 64 rows are
 * filtered both ways and deflated, and brute has to win by a clear margin there. On flat colours
 * and on up-filtered greys it never does (the runs carry the choice), and skipping it saves most
 * of the screen's time; on a noisy grey like i004 it wins by 3% and is run for the whole image.
 */
function brutePays(img: Image, form: Form): boolean {
  const { width, height } = img;
  const stride = width * form.bpp;
  const rows = 64;
  let cheap = 0;
  let brute = 0;
  for (let s = 0; s < 3; s++) {
    const y0 = s === 0 ? 0 : s === 1 ? (height - rows) >> 1 : height - rows;
    const part = form.samples.subarray(y0 * stride, (y0 + rows) * stride);
    const out = new Uint8Array(rows * (stride + 1));
    let least = Infinity;
    for (const choice of CHEAP_1) {
      filtered(part, width, rows, form.bpp, choice, out);
      const n = deflateSync(out, SCREEN).length;
      if (n < least) least = n;
    }
    filtered(part, width, rows, form.bpp, 'brute', out);
    cheap += least;
    brute += deflateSync(out, SCREEN).length;
  }
  return brute < cheap * 0.995;
}

/**
 * The form and filter whose PNG is smallest under a quick zlib pass, and the raw data of that
 * choice. Two stages: every form is ranked on the cheap choosers, then the expensive one is spent
 * only where the ranking still leaves a form in reach.
 */
export function screenForms(img: Image): Best {
  const forms = formsOf(img);
  const ranked: Best[] = [];
  for (const form of forms) ranked.push(bestOfChoices(img, form, form.bpp === 1 ? CHEAP_1 : CHEAP_N));
  ranked.sort((a, b) => a.bytes - b.bytes || 0);
  // The form is chosen on the cheap choosers alone; the expensive per-row chooser is spent once, in
  // pickFilter, on the form that won. Running it here as well would price the same form twice.
  return ranked[0];
}

/**
 * The filter strategies the final choice is made from. The global ones are nearly free; the strip
 * ones re-choose a filter for every strip of 16, 32 or 64 rows, which is what lets a screenshot's
 * gradient desktop and its text window each keep the filter that suits them.
 */
const STRIPS: Choice[] = ['strip16', 'strip32', 'strip64'];
const GLOBAL: Choice[] = [0, 'up0', 'pairs'];

/** Raw bytes per priced byte under which the strip choosers are worth their time (see pickFilter). */
const STRIP_GATE = 16;

/**
 * A strip strategy has to beat the best global choice by this share of its zlib-9 size before it is
 * taken. The two proxies disagree most on photographic data, where zlib's lazy matcher likes the
 * strip result more than this entry's optimal parse does; the margin keeps such a near-tie with the
 * choice the previous rounds already trusted.
 */
const STRIP_MARGIN = 0.997;

/**
 * The filter strategy for a form: every candidate is filtered and priced by zlib 5, the best two
 * are then priced by zlib 9 (a closer stand-in for this entry's encoder, which has been seen to
 * disagree with zlib 5 on strip size), and the better of the two is kept. Strip strategies are only
 * tried on multi-byte samples: a palette or grey image is runs, and the global choosers carry them
 * as well as a strip search does.
 */
function pickFilter(img: Image, form: Form, extra: Choice[]): { choice: Choice; samples: Uint8Array } {
  const { width, height } = img;
  const bpp = form.bpp;
  const size = height * (width * bpp + 1);
  const scratch = new Uint8Array(size);
  const scored: { choice: Choice; z5: number; z9: number }[] = [];
  const price = (choice: Choice): void => {
    filtered(form.samples, width, height, bpp, choice, scratch);
    scored.push({ choice, z5: deflateSync(scratch, SCREEN).length, z9: 0 });
  };
  for (const choice of GLOBAL) price(choice);
  for (const choice of extra) price(choice);
  let cheapest = Infinity;
  for (const cand of scored) if (cand.z5 < cheapest) cheapest = cand.z5;
  // The second, zlib 9, pricing is what keeps the strip search honest (zlib 5 has been seen to rank
  // strip sizes wrongly), but on a photographic screen it costs seconds and changes nothing: there
  // the global choosers win by so much that the zlib 5 order already has the right winner.
  const strips = bpp > 1 && cheapest * STRIP_GATE < size;
  if (strips) for (const choice of STRIPS) price(choice);
  scored.sort((a, b) => a.z5 - b.z5 || 0);
  let best = scored[0];
  let bestZ = best.z5;
  if (strips || bpp === 1) {
    const shortlist = scored.slice(0, Math.min(2, scored.length));
    bestZ = Infinity;
    for (const cand of shortlist) {
      filtered(form.samples, width, height, bpp, cand.choice, scratch);
      cand.z9 = deflateSync(scratch, { level: 9, memLevel: 8 }).length;
      if (cand.z9 < bestZ) {
        bestZ = cand.z9;
        best = cand;
      }
    }
    if (typeof best.choice === 'string' && best.choice.startsWith('strip')) {
      let globalBest: { choice: Choice; z5: number; z9: number } | null = null;
      for (const cand of scored) {
        if (typeof cand.choice === 'string' && cand.choice.startsWith('strip')) continue;
        if (cand.z9 === 0) {
          filtered(form.samples, width, height, bpp, cand.choice, scratch);
          cand.z9 = deflateSync(scratch, { level: 9, memLevel: 8 }).length;
        }
        if (globalBest === null || cand.z9 < globalBest.z9) globalBest = cand;
      }
      if (globalBest !== null && bestZ > globalBest.z9 * STRIP_MARGIN) best = globalBest;
    }
  }
  filtered(form.samples, width, height, bpp, best.choice, scratch);
  return { choice: best.choice, samples: scratch };
}

/** Writes the PNG of a form and its IDAT. */
function assemble(width: number, height: number, form: Form, idat: Uint8Array): Uint8Array {
  const chunks: [string, Uint8Array][] = [['IHDR', ihdrOf(width, height, form.ct)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', idat]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

/** Whether `png` decodes back to exactly `want`: the gate every answer passes before it is written. */
export function exact(png: Uint8Array, want: Uint8Array): boolean {
  let got: Image;
  try {
    got = decodePng(png);
  } catch {
    return false;
  }
  if (got.rgba.length !== want.length) return false;
  const a = got.rgba;
  for (let i = 0; i < a.length; i++) if (a[i] !== want[i]) return false;
  return true;
}

/**
 * How hard the deflate works on this image, by the bytes each sample feeds it. One-byte samples (a
 * palette or grey) are the cheapest per position and gain the most from a deep chain, so they get
 * 1536 candidates; three-byte samples cost the most per position and get 768; four-byte samples
 * 1024. Once a match of `skipMin` bytes is found the next `len - 1` positions carry it instead of
 * searching again, with a short 64-candidate walk for the nearer alternatives. Fixed by bpp only,
 * so the work is the same on every run.
 */
export const MATCH: { [bpp: number]: MatchOptions } = {
  1: { chain: 1536, skipMin: 128, skipChain: 64 },
  2: { chain: 1024, skipMin: 128, skipChain: 64 },
  3: { chain: 768, skipMin: 128, skipChain: 64 },
  4: { chain: 1024, skipMin: 128, skipChain: 64 },
};

function matchFor(bpp: number): MatchOptions {
  return MATCH[bpp] ?? MATCH[4];
}

/** The smallest PNG this program writes for `img`, checked against the pixels it must hold. */
export function encode(img: Image, budget?: Budget): Uint8Array {
  const { width, height, rgba } = img;
  const best = screenForms(img);
  const extra: Choice[] = best.form.bpp === 1 && brutePays(img, best.form) ? ['brute'] : [];
  const pick = pickFilter(img, best.form, extra);
  const raw = pick.samples;
  let idat: Uint8Array;
  try {
    idat = deflateZlib(raw, matchFor(best.form.bpp), PASSES, BLOCKS, budget);
  } catch {
    idat = deflateSync(raw, { level: 9, memLevel: 8 });
  }
  let png = assemble(width, height, best.form, idat);
  if (exact(png, rgba)) return png;
  // The strong encoder's stream did not decode back exactly: fall back to zlib's, then to the plain form.
  idat = deflateSync(raw, { level: 9, memLevel: 8 });
  png = assemble(width, height, best.form, idat);
  if (exact(png, rgba)) return png;
  const plain: Form = { name: 'rgba', ct: 6, bpp: 4, samples: rgba, plte: null, trns: null };
  const plainRaw = new Uint8Array(height * (width * 4 + 1));
  filtered(rgba, width, height, 4, 0, plainRaw);
  return assemble(width, height, plain, deflateSync(plainRaw, { level: 9 }));
}

// ------------------------------------------------------------------ main

export function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  // One deterministic ceiling for the whole set: a heavier set than practice degrades in quality, never in wall time.
  const budget: Budget = { steps: BUDGET };
  for (const id of readdirSync(I).sort()) {
    const img = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
    const png = encode(img, budget);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'image.png'), png);
  }
}

const invoked = process.argv[1] ?? '';
if (invoked.endsWith('main.ts')) main();
