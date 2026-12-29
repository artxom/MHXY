/**
 * Shift- & scale-invariant pixel descriptor template matching for
 * MHXY 低级内丹 (23 orbs) and 法宝精华 (34 icons).
 *
 * Pure RGBA/Float32 math (exact 1:1 port of `mhxy_helper.swift`), running in <150ms
 * in browser Canvas with zero external model downloads.
 */

import {
  CANONICAL_FABAO_SLUGS,
  CANONICAL_NEIDAN_SLUGS,
  resolveItemIconUrl,
} from '@/assets/item-icons';
import type { StallCategoryName } from '@shared/types';

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface NeidanGrid {
  dim: number;
  white: Float32Array;
  luma: Float32Array;
  gx: Float32Array;
  gy: Float32Array;
}

export interface FabaoGrid {
  dim: number;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  gx: Float32Array;
  gy: Float32Array;
  hist: Float32Array; // 64-bin L2-normalized RGB histogram
}

export interface NeidanTemplateEntry {
  itemName: string;
  category: '低级内丹';
  source: 'official' | 'custom';
  scales: NeidanGrid[];
}

export interface FabaoTemplateEntry {
  itemName: string;
  category: '法宝';
  source: 'official' | 'custom';
  scales: FabaoGrid[];
}

export interface TemplateMatchCandidate {
  itemName: string;
  category: StallCategoryName;
  confidence: number;
  source: 'official' | 'custom';
}

export interface CloudCustomTemplateRef {
  id: string;
  category: StallCategoryName;
  itemName: string;
  imageUrl: string;
}

// Precomputed circular glyph mask indices for 32x32 Neidan comparison (r <= 11.5)
const NEIDAN_MASK_INDICES: Int32Array = (() => {
  const out: number[] = [];
  const center = 15.5;
  const maxR2 = 11.5 * 11.5;
  for (let y = 0; y < 32; y += 1) {
    const dy = y - center;
    for (let x = 0; x < 32; x += 1) {
      const dx = x - center;
      if (dx * dx + dy * dy <= maxR2) {
        out.push(y * 32 + x);
      }
    }
  }
  return new Int32Array(out);
})();

// Precomputed interior mask indices for 32x32 Fabao comparison:
// excludes outer 2px border, top-right purple '精华' swirl (x>=21, y<=10), and bottom-right stack badge (x>=17, y>=19)
const FABAO_MASK_INDICES: Int32Array = (() => {
  const out: number[] = [];
  for (let y = 2; y < 30; y += 1) {
    for (let x = 2; x < 30; x += 1) {
      if (x >= 17 && y >= 19) continue;
      if (x >= 21 && y <= 10) continue;
      out.push(y * 32 + x);
    }
  }
  return new Int32Array(out);
})();

export function computeSobel(
  src: Float32Array,
  dim: number,
): { gx: Float32Array; gy: Float32Array } {
  const gx = new Float32Array(dim * dim);
  const gy = new Float32Array(dim * dim);
  if (dim < 3) return { gx, gy };
  for (let y = 1; y < dim - 1; y += 1) {
    const r0 = (y - 1) * dim;
    const r1 = y * dim;
    const r2 = (y + 1) * dim;
    for (let x = 1; x < dim - 1; x += 1) {
      const tl = src[r0 + x - 1];
      const tc = src[r0 + x];
      const tr = src[r0 + x + 1];
      const ml = src[r1 + x - 1];
      const mr = src[r1 + x + 1];
      const bl = src[r2 + x - 1];
      const bc = src[r2 + x];
      const br = src[r2 + x + 1];
      gx[r1 + x] = tr + 2 * mr + br - (tl + 2 * ml + bl);
      gy[r1 + x] = bl + 2 * bc + br - (tl + 2 * tc + tr);
    }
  }
  return { gx, gy };
}

/** Bilinear crop+resize directly from RGBA buffer (works in both Browser and Node/Vitest!). */
export function resampleRgbaCrop(
  src: Uint8Array | Uint8ClampedArray,
  srcW: number,
  srcH: number,
  rect: PixelRect,
  dstW: number,
  dstH: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const rx = Math.max(0, Math.min(srcW - 1, rect.x));
  const ry = Math.max(0, Math.min(srcH - 1, rect.y));
  const rw = Math.max(1, Math.min(srcW - rx, rect.w));
  const rh = Math.max(1, Math.min(srcH - ry, rect.h));

  for (let dy = 0; dy < dstH; dy += 1) {
    const sy = ry + ((dy + 0.5) * rh) / dstH - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));

    for (let dx = 0; dx < dstW; dx += 1) {
      const sx = rx + ((dx + 0.5) * rw) / dstW - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));

      const o00 = (y0 * srcW + x0) * 4;
      const o10 = (y0 * srcW + x1) * 4;
      const o01 = (y1 * srcW + x0) * 4;
      const o11 = (y1 * srcW + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const dstOff = (dy * dstW + dx) * 4;
      out[dstOff] = Math.round(
        src[o00] * w00 + src[o10] * w10 + src[o01] * w01 + src[o11] * w11,
      );
      out[dstOff + 1] = Math.round(
        src[o00 + 1] * w00 +
          src[o10 + 1] * w10 +
          src[o01 + 1] * w01 +
          src[o11 + 1] * w11,
      );
      out[dstOff + 2] = Math.round(
        src[o00 + 2] * w00 +
          src[o10 + 2] * w10 +
          src[o01 + 2] * w01 +
          src[o11 + 2] * w11,
      );
      out[dstOff + 3] = Math.round(
        src[o00 + 3] * w00 +
          src[o10 + 3] * w10 +
          src[o01 + 3] * w01 +
          src[o11 + 3] * w11,
      );
    }
  }

  return out;
}

export function locateTightBlueOrbRect(
  rgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
): PixelRect {
  const probe = 64;
  const fullRect: PixelRect = {
    x: w * 0.08,
    y: h * 0.08,
    w: w * 0.84,
    h: h * 0.84,
  };
  const buf = resampleRgbaCrop(rgba, w, h, { x: 0, y: 0, w, h }, probe, probe);
  const xs: number[] = [];
  const ys: number[] = [];

  for (let y = 0; y < probe; y += 1) {
    const rowOff = y * probe * 4;
    for (let x = 0; x < probe; x += 1) {
      const off = rowOff + x * 4;
      if (buf[off + 3] < 128) continue;
      const r = buf[off];
      const g = buf[off + 1];
      const b = buf[off + 2];
      if (b >= 135 && b - r >= 35 && b >= g - 15) {
        xs.push(x);
        ys.push(y);
      }
    }
  }

  if (xs.length < 120) return fullRect;
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  const trim = Math.max(0, Math.floor(xs.length * 0.015));
  const ox0 = xs[trim];
  const ox1 = xs[xs.length - 1 - trim];
  const oy0 = ys[trim];
  const oy1 = ys[ys.length - 1 - trim];
  const ow = ox1 - ox0 + 1;
  const oh = oy1 - oy0 + 1;
  if (ow < 18 || oh < 18) return fullRect;

  const side = Math.max(ow, oh) / probe;
  const cx = ((ox0 + ox1) * 0.5 + 0.5) / probe;
  const cy = ((oy0 + oy1) * 0.5 + 0.5) / probe;
  const rx = Math.max(0, (cx - side * 0.5) * w);
  const ry = Math.max(0, (cy - side * 0.5) * h);
  const rw = Math.min(w - rx, side * w);
  const rh = Math.min(h - ry, side * h);
  if (rw < 8 || rh < 8) return fullRect;
  return { x: rx, y: ry, w: rw, h: rh };
}

export function locateTightFabaoRect(
  rgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  isOfficialTemplate: boolean,
): PixelRect {
  const defaultCrop: PixelRect = {
    x: w * 0.07,
    y: h * 0.07,
    w: w * 0.86,
    h: h * 0.86,
  };
  if (!isOfficialTemplate) return defaultCrop;

  const probe = 64;
  const buf = resampleRgbaCrop(rgba, w, h, { x: 0, y: 0, w, h }, probe, probe);
  let transparentCount = 0;
  let minX = probe;
  let maxX = -1;
  let minY = probe;
  let maxY = -1;

  for (let y = 0; y < probe; y += 1) {
    const rowOff = y * probe * 4;
    for (let x = 0; x < probe; x += 1) {
      const a = buf[rowOff + x * 4 + 3];
      if (a < 64) {
        transparentCount += 1;
      } else {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (transparentCount <= (probe * probe) / 20 || maxX <= minX + 10 || maxY <= minY + 10) {
    return defaultCrop;
  }

  const ow = (maxX - minX + 1) / probe;
  const oh = (maxY - minY + 1) / probe;
  const side = Math.min(1.0, Math.max(ow, oh) * 1.06);
  const cx = ((minX + maxX) * 0.5 + 0.5) / probe;
  const cy = ((minY + maxY) * 0.5 + 0.5) / probe;
  const rx = Math.max(0, (cx - side * 0.5) * w);
  const ry = Math.max(0, (cy - side * 0.5) * h);
  const rw = Math.min(w - rx, side * w);
  const rh = Math.min(h - ry, side * h);
  return { x: rx, y: ry, w: rw, h: rh };
}

export function scaledRect(
  base: PixelRect,
  scale: number,
  imgW: number,
  imgH: number,
): PixelRect {
  const cx = base.x + base.w * 0.5;
  const cy = base.y + base.h * 0.5;
  const nw = base.w / scale;
  const nh = base.h / scale;
  const rx = Math.max(0, Math.min(imgW - 2, cx - nw * 0.5));
  const ry = Math.max(0, Math.min(imgH - 2, cy - nh * 0.5));
  const rw = Math.max(2, Math.min(imgW - rx, nw));
  const rh = Math.max(2, Math.min(imgH - ry, nh));
  return { x: rx, y: ry, w: rw, h: rh };
}

export function buildNeidanGrid(
  rgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  cropRect: PixelRect,
  dim: number,
): NeidanGrid {
  const buf = resampleRgbaCrop(rgba, w, h, cropRect, dim, dim);
  const n = dim * dim;
  const white = new Float32Array(n);
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const off = i * 4;
    const r = buf[off];
    const g = buf[off + 1];
    const b = buf[off + 2];
    const blueExcess = Math.max(0, b - r);
    white[i] = Math.max(0, r - 0.35 * blueExcess);
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  const { gx, gy } = computeSobel(white, dim);
  return { dim, white, luma, gx, gy };
}

export function buildFabaoGrid(
  rgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  cropRect: PixelRect,
  dim: number,
): FabaoGrid {
  const buf = resampleRgbaCrop(rgba, w, h, cropRect, dim, dim);
  const n = dim * dim;
  const chR = new Float32Array(n);
  const chG = new Float32Array(n);
  const chB = new Float32Array(n);
  const luma = new Float32Array(n);
  const hist = new Float32Array(64);

  for (let y = 0; y < dim; y += 1) {
    for (let x = 0; x < dim; x += 1) {
      const i = y * dim + x;
      const off = i * 4;
      const a = buf[off + 3];
      const r = buf[off];
      const g = buf[off + 1];
      const b = buf[off + 2];
      chR[i] = r;
      chG[i] = g;
      chB[i] = b;
      luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;

      const fx = x / dim;
      const fy = y / dim;
      if (
        a >= 128 &&
        fx >= 0.06 &&
        fx <= 0.94 &&
        fy >= 0.06 &&
        fy <= 0.94 &&
        !(fx >= 0.53 && fy >= 0.59) &&
        !(fx >= 0.65 && fy <= 0.34)
      ) {
        const isBeigeBg =
          r >= 145 &&
          r <= 205 &&
          g >= 115 &&
          g <= 178 &&
          b >= 85 &&
          b <= 145 &&
          r - b >= 30 &&
          r - b <= 75;
        if (!isBeigeBg) {
          const br = Math.min(3, r >> 6);
          const bg = Math.min(3, g >> 6);
          const bb = Math.min(3, b >> 6);
          hist[(br << 4) | (bg << 2) | bb] += 1;
        }
      }
    }
  }

  let hNorm = 0;
  for (let i = 0; i < 64; i += 1) hNorm += hist[i] * hist[i];
  hNorm = Math.sqrt(hNorm);
  if (hNorm > 1e-6) {
    for (let i = 0; i < 64; i += 1) hist[i] /= hNorm;
  }

  const { gx, gy } = computeSobel(luma, dim);
  return { dim, r: chR, g: chG, b: chB, gx, gy, hist };
}

export function scoreNeidanPair(cell: NeidanGrid, tmpl: NeidanGrid): number {
  const mask = NEIDAN_MASK_INDICES;
  const countF = mask.length;

  let tWMean = 0;
  let tLMean = 0;
  for (let k = 0; k < countF; k += 1) {
    const idx = mask[k];
    tWMean += tmpl.white[idx];
    tLMean += tmpl.luma[idx];
  }
  tWMean /= countF;
  tLMean /= countF;

  let tWVar = 0;
  let tLVar = 0;
  let tGNorm = 0;
  for (let k = 0; k < countF; k += 1) {
    const idx = mask[k];
    const dw = tmpl.white[idx] - tWMean;
    const dl = tmpl.luma[idx] - tLMean;
    tWVar += dw * dw;
    tLVar += dl * dl;
    const gx = tmpl.gx[idx];
    const gy = tmpl.gy[idx];
    tGNorm += gx * gx + gy * gy;
  }
  const tWStd = Math.sqrt(Math.max(1e-6, tWVar));
  const tLStd = Math.sqrt(Math.max(1e-6, tLVar));
  const tGStd = Math.sqrt(Math.max(1e-6, tGNorm));

  let bestScore = 0;
  for (let dy = 0; dy <= 4; dy += 1) {
    for (let dx = 0; dx <= 4; dx += 1) {
      let cWMean = 0;
      let cLMean = 0;
      for (let k = 0; k < countF; k += 1) {
        const idx = mask[k];
        const y = idx >> 5;
        const x = idx & 31;
        const cIdx = (y + dy) * 36 + (x + dx);
        cWMean += cell.white[cIdx];
        cLMean += cell.luma[cIdx];
      }
      cWMean /= countF;
      cLMean /= countF;

      let cWVar = 0;
      let covW = 0;
      let cLVar = 0;
      let covL = 0;
      let cGNorm = 0;
      let dotG = 0;

      for (let k = 0; k < countF; k += 1) {
        const idx = mask[k];
        const y = idx >> 5;
        const x = idx & 31;
        const cIdx = (y + dy) * 36 + (x + dx);

        const cw = cell.white[cIdx] - cWMean;
        const tw = tmpl.white[idx] - tWMean;
        cWVar += cw * cw;
        covW += cw * tw;

        const cl = cell.luma[cIdx] - cLMean;
        const tl = tmpl.luma[idx] - tLMean;
        cLVar += cl * cl;
        covL += cl * tl;

        const cgx = cell.gx[cIdx];
        const cgy = cell.gy[cIdx];
        const tgx = tmpl.gx[idx];
        const tgy = tmpl.gy[idx];
        cGNorm += cgx * cgx + cgy * cgy;
        dotG += cgx * tgx + cgy * tgy;
      }

      const nccW = covW / (Math.sqrt(Math.max(1e-6, cWVar)) * tWStd);
      const nccL = covL / (Math.sqrt(Math.max(1e-6, cLVar)) * tLStd);
      const cosG = dotG / (Math.sqrt(Math.max(1e-6, cGNorm)) * tGStd);
      const combined =
        0.45 * Math.max(0, nccW) + 0.40 * Math.max(0, cosG) + 0.15 * Math.max(0, nccL);
      if (combined > bestScore) bestScore = combined;
    }
  }

  return Math.min(1, Math.max(0, bestScore));
}

export function scoreFabaoPair(cell: FabaoGrid, tmpl: FabaoGrid): number {
  let histDot = 0;
  for (let i = 0; i < 64; i += 1) {
    histDot += cell.hist[i] * tmpl.hist[i];
  }
  const histScore = Math.max(0, Math.min(1, histDot));

  const mask = FABAO_MASK_INDICES;
  const countF = mask.length;

  let tRM = 0;
  let tGM = 0;
  let tBM = 0;
  for (let k = 0; k < countF; k += 1) {
    const idx = mask[k];
    tRM += tmpl.r[idx];
    tGM += tmpl.g[idx];
    tBM += tmpl.b[idx];
  }
  tRM /= countF;
  tGM /= countF;
  tBM /= countF;

  let tRV = 0;
  let tGV = 0;
  let tBV = 0;
  let tGN = 0;
  for (let k = 0; k < countF; k += 1) {
    const idx = mask[k];
    const dr = tmpl.r[idx] - tRM;
    const dg = tmpl.g[idx] - tGM;
    const db = tmpl.b[idx] - tBM;
    tRV += dr * dr;
    tGV += dg * dg;
    tBV += db * db;
    tGN += tmpl.gx[idx] * tmpl.gx[idx] + tmpl.gy[idx] * tmpl.gy[idx];
  }
  const tRS = Math.sqrt(Math.max(1e-6, tRV));
  const tGS = Math.sqrt(Math.max(1e-6, tGV));
  const tBS = Math.sqrt(Math.max(1e-6, tBV));
  const tEdgeS = Math.sqrt(Math.max(1e-6, tGN));

  let bestScore = 0;
  for (let dy = 0; dy <= 4; dy += 1) {
    for (let dx = 0; dx <= 4; dx += 1) {
      let cRM = 0;
      let cGM = 0;
      let cBM = 0;
      for (let k = 0; k < countF; k += 1) {
        const idx = mask[k];
        const y = idx >> 5;
        const x = idx & 31;
        const cIdx = (y + dy) * 36 + (x + dx);
        cRM += cell.r[cIdx];
        cGM += cell.g[cIdx];
        cBM += cell.b[cIdx];
      }
      cRM /= countF;
      cGM /= countF;
      cBM /= countF;

      let cRV = 0;
      let covR = 0;
      let cGV = 0;
      let covG = 0;
      let cBV = 0;
      let covB = 0;
      let cGN = 0;
      let dotG = 0;

      for (let k = 0; k < countF; k += 1) {
        const idx = mask[k];
        const y = idx >> 5;
        const x = idx & 31;
        const cIdx = (y + dy) * 36 + (x + dx);

        const cr = cell.r[cIdx] - cRM;
        const tr = tmpl.r[idx] - tRM;
        cRV += cr * cr;
        covR += cr * tr;

        const cg = cell.g[cIdx] - cGM;
        const tg = tmpl.g[idx] - tGM;
        cGV += cg * cg;
        covG += cg * tg;

        const cb = cell.b[cIdx] - cBM;
        const tb = tmpl.b[idx] - tBM;
        cBV += cb * cb;
        covB += cb * tb;

        const cgx = cell.gx[cIdx];
        const cgy = cell.gy[cIdx];
        cGN += cgx * cgx + cgy * cgy;
        dotG += cgx * tmpl.gx[idx] + cgy * tmpl.gy[idx];
      }

      const nccR = covR / (Math.sqrt(Math.max(1e-6, cRV)) * tRS);
      const nccG = covG / (Math.sqrt(Math.max(1e-6, cGV)) * tGS);
      const nccB = covB / (Math.sqrt(Math.max(1e-6, cBV)) * tBS);
      const nccRGB = Math.max(0, (nccR + nccG + nccB) / 3);
      const cosEdge = Math.max(0, dotG / (Math.sqrt(Math.max(1e-6, cGN)) * tEdgeS));
      const combined = 0.40 * nccRGB + 0.35 * cosEdge + 0.25 * histScore;
      if (combined > bestScore) bestScore = combined;
    }
  }

  return Math.min(1, Math.max(0, bestScore));
}

export function buildNeidanTemplateEntryFromRgba(
  itemName: string,
  source: 'official' | 'custom',
  rgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
): NeidanTemplateEntry {
  const baseRect = locateTightBlueOrbRect(rgba, w, h);
  const scales = [0.92, 1.0, 1.08].map((sc) =>
    buildNeidanGrid(rgba, w, h, scaledRect(baseRect, sc, w, h), 32),
  );
  return { itemName, category: '低级内丹', source, scales };
}

export function buildFabaoTemplateEntryFromRgba(
  itemName: string,
  source: 'official' | 'custom',
  rgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
): FabaoTemplateEntry {
  const baseRect = locateTightFabaoRect(rgba, w, h, source === 'official');
  const scales = [0.93, 1.0, 1.07].map((sc) =>
    buildFabaoGrid(rgba, w, h, scaledRect(baseRect, sc, w, h), 32),
  );
  return { itemName, category: '法宝', source, scales };
}

export function matchNeidanCell(
  cellRgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  templates: readonly NeidanTemplateEntry[],
  topK = 5,
): TemplateMatchCandidate[] {
  if (templates.length === 0) return [];
  const orbRect = locateTightBlueOrbRect(cellRgba, w, h);
  // Expand by 36/32 around center so center 32x32 of the 36x36 search grid aligns 1:1 with 32x32 templates
  const searchRect = scaledRect(orbRect, 32 / 36, w, h);
  const cellGrid = buildNeidanGrid(cellRgba, w, h, searchRect, 36);
  const bestByItem = new Map<string, TemplateMatchCandidate>();

  for (const tmpl of templates) {
    let best = 0;
    for (const g of tmpl.scales) {
      const sc = scoreNeidanPair(cellGrid, g);
      if (sc > best) best = sc;
    }
    const eff = Math.min(1, best + (tmpl.source === 'custom' ? 0.02 : 0));
    const prev = bestByItem.get(tmpl.itemName);
    if (!prev || eff > prev.confidence) {
      bestByItem.set(tmpl.itemName, {
        itemName: tmpl.itemName,
        category: '低级内丹',
        confidence: Math.round(eff * 10000) / 10000,
        source: tmpl.source,
      });
    }
  }

  return Array.from(bestByItem.values())
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, topK);
}

export function matchFabaoCell(
  cellRgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  templates: readonly FabaoTemplateEntry[],
  topK = 5,
): TemplateMatchCandidate[] {
  if (templates.length === 0) return [];
  const iconRect = locateTightFabaoRect(cellRgba, w, h, false);
  const searchRect = scaledRect(iconRect, 32 / 36, w, h);
  const cellGrid = buildFabaoGrid(cellRgba, w, h, searchRect, 36);
  const bestByItem = new Map<string, TemplateMatchCandidate>();

  for (const tmpl of templates) {
    let best = 0;
    for (const g of tmpl.scales) {
      const sc = scoreFabaoPair(cellGrid, g);
      if (sc > best) best = sc;
    }
    const eff = Math.min(1, best + (tmpl.source === 'custom' ? 0.02 : 0));
    const prev = bestByItem.get(tmpl.itemName);
    if (!prev || eff > prev.confidence) {
      bestByItem.set(tmpl.itemName, {
        itemName: tmpl.itemName,
        category: '法宝',
        confidence: Math.round(eff * 10000) / 10000,
        source: tmpl.source,
      });
    }
  }

  return Array.from(bestByItem.values())
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, topK);
}

// ============================================================================
// Browser Icon Template Cache (Official 57 PNGs + Cloud Custom Templates)
// ============================================================================

async function decodeImageUrlToRgba(
  url: string,
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null> {
  if (typeof document === 'undefined') return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (w <= 0 || h <= 0) {
          resolve(null);
          return;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, w, h);
        resolve({ rgba: data.data, width: w, height: h });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

let cachedOfficialNeidan: Promise<NeidanTemplateEntry[]> | null = null;
let cachedOfficialFabao: Promise<FabaoTemplateEntry[]> | null = null;
const customTemplateCache = new Map<string, NeidanTemplateEntry | FabaoTemplateEntry>();

export function loadOfficialNeidanTemplates(): Promise<NeidanTemplateEntry[]> {
  if (!cachedOfficialNeidan) {
    cachedOfficialNeidan = (async () => {
      const entries = await Promise.all(
        CANONICAL_NEIDAN_SLUGS.map(async ([itemName]) => {
          const url = resolveItemIconUrl('低级内丹', itemName);
          if (!url) return null;
          const decoded = await decodeImageUrlToRgba(url);
          if (!decoded) return null;
          return buildNeidanTemplateEntryFromRgba(
            itemName,
            'official',
            decoded.rgba,
            decoded.width,
            decoded.height,
          );
        }),
      );
      return entries.filter((e): e is NeidanTemplateEntry => e !== null);
    })();
  }
  return cachedOfficialNeidan;
}

export function loadOfficialFabaoTemplates(): Promise<FabaoTemplateEntry[]> {
  if (!cachedOfficialFabao) {
    cachedOfficialFabao = (async () => {
      const entries = await Promise.all(
        CANONICAL_FABAO_SLUGS.map(async ([itemName]) => {
          const url = resolveItemIconUrl('法宝', itemName);
          if (!url) return null;
          const decoded = await decodeImageUrlToRgba(url);
          if (!decoded) return null;
          return buildFabaoTemplateEntryFromRgba(
            itemName,
            'official',
            decoded.rgba,
            decoded.width,
            decoded.height,
          );
        }),
      );
      return entries.filter((e): e is FabaoTemplateEntry => e !== null);
    })();
  }
  return cachedOfficialFabao;
}

export async function loadAllNeidanTemplates(
  customRefs: readonly CloudCustomTemplateRef[] = [],
): Promise<NeidanTemplateEntry[]> {
  const official = await loadOfficialNeidanTemplates();
  const custom: NeidanTemplateEntry[] = [];
  for (const ref of customRefs) {
    if (ref.category !== '低级内丹') continue;
    const cacheKey = `neidan::${ref.id}::${ref.imageUrl}`;
    let entry = customTemplateCache.get(cacheKey) as NeidanTemplateEntry | undefined;
    if (!entry) {
      const decoded = await decodeImageUrlToRgba(ref.imageUrl);
      if (decoded) {
        entry = buildNeidanTemplateEntryFromRgba(
          ref.itemName,
          'custom',
          decoded.rgba,
          decoded.width,
          decoded.height,
        );
        customTemplateCache.set(cacheKey, entry);
      }
    }
    if (entry) custom.push(entry);
  }
  return [...official, ...custom];
}

export async function loadAllFabaoTemplates(
  customRefs: readonly CloudCustomTemplateRef[] = [],
): Promise<FabaoTemplateEntry[]> {
  const official = await loadOfficialFabaoTemplates();
  const custom: FabaoTemplateEntry[] = [];
  for (const ref of customRefs) {
    if (ref.category !== '法宝') continue;
    const cacheKey = `fabao::${ref.id}::${ref.imageUrl}`;
    let entry = customTemplateCache.get(cacheKey) as FabaoTemplateEntry | undefined;
    if (!entry) {
      const decoded = await decodeImageUrlToRgba(ref.imageUrl);
      if (decoded) {
        entry = buildFabaoTemplateEntryFromRgba(
          ref.itemName,
          'custom',
          decoded.rgba,
          decoded.width,
          decoded.height,
        );
        customTemplateCache.set(cacheKey, entry);
      }
    }
    if (entry) custom.push(entry);
  }
  return [...official, ...custom];
}
