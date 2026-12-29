/**
 * Browser Canvas OCR preprocessing & lazy Tesseract.js worker management.
 *
 * Ports the dark-outlined white-text extractor and bottom-right stack-digit
 * isolator from `mhxy_helper.swift` to HTML5 Canvas, then runs lazy-loaded
 * Tesseract.js workers (cached in browser IndexedDB after first load).
 */

import type { NormBox } from './gridDetector';

export type OcrProgressCallback = (message: string, ratio?: number) => void;

type TesseractModule = typeof import('tesseract.js');
type TesseractWorker = import('tesseract.js').Worker;

let tesseractModPromise: Promise<TesseractModule> | null = null;
let digitWorkerPromise: Promise<TesseractWorker> | null = null;
let chineseWorkerPromise: Promise<TesseractWorker> | null = null;

async function loadTesseractModule(): Promise<TesseractModule> {
  if (!tesseractModPromise) {
    tesseractModPromise = import('tesseract.js');
  }
  return tesseractModPromise;
}

async function getDigitWorker(onProgress?: OcrProgressCallback): Promise<TesseractWorker> {
  if (!digitWorkerPromise) {
    digitWorkerPromise = (async () => {
      onProgress?.('首次初始化轻量数字 OCR 引擎…', 0.1);
      const T = await loadTesseractModule();
      const worker = await T.createWorker('eng', 1, {
        logger: (m) => {
          if (m.status === 'loading language traineddata') {
            onProgress?.(
              `下载数字 OCR 模型 ${Math.round((m.progress || 0) * 100)}%…`,
              m.progress,
            );
          }
        },
      });
      await worker.setParameters({
        tessedit_char_whitelist: '0123456789/',
        tessedit_pageseg_mode: T.PSM.SINGLE_LINE,
      });
      return worker;
    })().catch((err) => {
      digitWorkerPromise = null;
      throw err;
    });
  }
  return digitWorkerPromise;
}

async function getChineseWorker(onProgress?: OcrProgressCallback): Promise<TesseractWorker> {
  if (!chineseWorkerPromise) {
    chineseWorkerPromise = (async () => {
      onProgress?.('首次下载浏览器中文 OCR 模型（下载后本地缓存）…', 0.05);
      const T = await loadTesseractModule();
      const worker = await T.createWorker('chi_sim', 1, {
        logger: (m) => {
          if (m.status === 'loading language traineddata') {
            onProgress?.(
              `首次加载中文 OCR 模型 ${Math.round((m.progress || 0) * 100)}%…`,
              m.progress,
            );
          }
        },
      });
      await worker.setParameters({
        tessedit_pageseg_mode: T.PSM.SINGLE_LINE,
        preserve_interword_spaces: '0',
      });
      return worker;
    })().catch((err) => {
      chineseWorkerPromise = null;
      throw err;
    });
  }
  return chineseWorkerPromise;
}

/**
 * Extract an upscaled padded RGB crop from a source canvas/image.
 */
export function createPaddedCropCanvas(
  source: HTMLCanvasElement,
  roi: NormBox,
  scale = 3.0,
  padPx = 14,
): HTMLCanvasElement | null {
  const sx = Math.max(0, Math.floor(roi.x * source.width));
  const sy = Math.max(0, Math.floor(roi.y * source.height));
  const sw = Math.max(2, Math.min(source.width - sx, Math.round(roi.w * source.width)));
  const sh = Math.max(2, Math.min(source.height - sy, Math.round(roi.h * source.height)));
  if (sw < 4 || sh < 4) return null;

  const dstW = Math.max(8, Math.round(sw * scale));
  const dstH = Math.max(8, Math.round(sh * scale));

  const out = document.createElement('canvas');
  out.width = dstW + padPx * 2;
  out.height = dstH + padPx * 2;
  const ctx = out.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#5c4b3a';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, padPx, padPx, dstW, dstH);
  return out;
}

/**
 * Port of `createOutlinedWhiteTextMask`: isolates MHXY's bright white game font
 * with dark/brown stroke onto pure black-on-white canvas for crisp OCR.
 */
export function createOutlinedWhiteTextMaskCanvas(
  source: HTMLCanvasElement,
  roi: NormBox,
  scale = 3.0,
  padPx = 16,
  requireDarkOutline = true,
): HTMLCanvasElement | null {
  const sx = Math.max(0, Math.floor(roi.x * source.width));
  const sy = Math.max(0, Math.floor(roi.y * source.height));
  const sw = Math.max(2, Math.min(source.width - sx, Math.round(roi.w * source.width)));
  const sh = Math.max(2, Math.min(source.height - sy, Math.round(roi.h * source.height)));
  if (sw < 4 || sh < 4) return null;

  const srcCtx = source.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return null;
  const imgData = srcCtx.getImageData(sx, sy, sw, sh);
  const data = imgData.data;

  const luma = new Float32Array(sw * sh);
  const sat = new Float32Array(sw * sh);
  const darkNeighbor = new Uint8Array(sw * sh);

  for (let i = 0; i < sw * sh; i += 1) {
    const off = i * 4;
    const r = data[off];
    const g = data[off + 1];
    const b = data[off + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = l;
    sat[i] = Math.max(r, g, b) - Math.min(r, g, b);
    const isBrown = l <= 148 && r >= 75 && r - b >= 28 && g <= r + 10;
    if (l <= 95 || isBrown) {
      darkNeighbor[i] = 1;
    }
  }

  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = sw;
  maskCanvas.height = sh;
  const maskCtx = maskCanvas.getContext('2d');
  if (!maskCtx) return null;
  const maskData = maskCtx.createImageData(sw, sh);
  const dst = maskData.data;

  let inkCount = 0;
  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      const idx = y * sw + x;
      let isInk = luma[idx] >= 188 && sat[idx] <= 75;
      if (isInk && requireDarkOutline) {
        let foundDark = false;
        const y0 = Math.max(0, y - 3);
        const y1 = Math.min(sh - 1, y + 3);
        const x0 = Math.max(0, x - 3);
        const x1 = Math.min(sw - 1, x + 3);
        outer: for (let yy = y0; yy <= y1; yy += 1) {
          const rOff = yy * sw;
          for (let xx = x0; xx <= x1; xx += 1) {
            if (darkNeighbor[rOff + xx] === 1) {
              foundDark = true;
              break outer;
            }
          }
        }
        isInk = foundDark;
      }
      const outOff = idx * 4;
      const v = isInk ? 0 : 255;
      if (isInk) inkCount += 1;
      dst[outOff] = v;
      dst[outOff + 1] = v;
      dst[outOff + 2] = v;
      dst[outOff + 3] = 255;
    }
  }

  if (inkCount < 8) return null;
  maskCtx.putImageData(maskData, 0, 0);

  const dstW = Math.max(8, Math.round(sw * scale));
  const dstH = Math.max(8, Math.round(sh * scale));
  const out = document.createElement('canvas');
  out.width = dstW + padPx * 2;
  out.height = dstH + padPx * 2;
  const outCtx = out.getContext('2d');
  if (!outCtx) return null;
  outCtx.fillStyle = '#ffffff';
  outCtx.fillRect(0, 0, out.width, out.height);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(maskCanvas, 0, 0, sw, sh, padPx, padPx, dstW, dstH);
  return out;
}

/**
 * Isolate the rightmost outlined-white digit cluster in a bottom-right stack badge ROI.
 */
export function createIsolatedQtyDigitCanvas(
  source: HTMLCanvasElement,
  roi: NormBox,
  scale = 4.0,
): HTMLCanvasElement | null {
  const sx = Math.max(0, Math.floor(roi.x * source.width));
  const sy = Math.max(0, Math.floor(roi.y * source.height));
  const sw = Math.max(4, Math.min(source.width - sx, Math.round(roi.w * source.width)));
  const sh = Math.max(4, Math.min(source.height - sy, Math.round(roi.h * source.height)));

  const srcCtx = source.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return null;
  const imgData = srcCtx.getImageData(sx, sy, sw, sh);
  const data = imgData.data;

  const total = sw * sh;
  const luma = new Float32Array(total);
  const isDark = new Uint8Array(total);
  const whiteMask = new Uint8Array(total);

  for (let i = 0; i < total; i += 1) {
    const off = i * 4;
    const r = data[off];
    const g = data[off + 1];
    const b = data[off + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = l;
    const isBrown = l <= 148 && r >= 75 && r - b >= 28 && g <= r + 10;
    if (l <= 92 || isBrown) isDark[i] = 1;
  }

  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      const idx = y * sw + x;
      const off = idx * 4;
      const r = data[off];
      const g = data[off + 1];
      const b = data[off + 2];
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (luma[idx] < 192 || sat > 70) continue;

      let hasDark = false;
      const y0 = Math.max(0, y - 3);
      const y1 = Math.min(sh - 1, y + 3);
      const x0 = Math.max(0, x - 3);
      const x1 = Math.min(sw - 1, x + 3);
      outer: for (let yy = y0; yy <= y1; yy += 1) {
        const rOff = yy * sw;
        for (let xx = x0; xx <= x1; xx += 1) {
          if (isDark[rOff + xx] === 1) {
            hasDark = true;
            break outer;
          }
        }
      }
      if (hasDark) whiteMask[idx] = 1;
    }
  }

  // Connected components to keep only the bottom-right digit cluster
  const visited = new Uint8Array(total);
  interface Comp {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    pixels: number[];
  }
  const comps: Comp[] = [];
  const queue: number[] = [];

  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      const start = y * sw + x;
      if (whiteMask[start] === 0 || visited[start] === 1) continue;
      visited[start] = 1;
      queue.length = 0;
      queue.push(start);
      let head = 0;
      let x0 = x;
      let x1 = x;
      let y0 = y;
      let y1 = y;
      const pixels: number[] = [];

      while (head < queue.length) {
        const cur = queue[head++];
        pixels.push(cur);
        const cx = cur % sw;
        const cy = Math.floor(cur / sw);
        if (cx < x0) x0 = cx;
        if (cx > x1) x1 = cx;
        if (cy < y0) y0 = cy;
        if (cy > y1) y1 = cy;
        for (let ny = Math.max(0, cy - 1); ny <= Math.min(sh - 1, cy + 1); ny += 1) {
          for (let nx = Math.max(0, cx - 1); nx <= Math.min(sw - 1, cx + 1); nx += 1) {
            const ni = ny * sw + nx;
            if (whiteMask[ni] === 1 && visited[ni] === 0) {
              visited[ni] = 1;
              queue.push(ni);
            }
          }
        }
      }

      const bw = x1 - x0 + 1;
      const bh = y1 - y0 + 1;
      if (pixels.length >= 4 && bh >= 5 && bw <= sw * 0.7 && bh <= sh * 0.85) {
        comps.push({ x0, y0, x1, y1, pixels });
      }
    }
  }

  if (comps.length === 0) return null;

  // Anchor on rightmost bottom component and pull adjacent digits on the same baseline
  comps.sort((a, b) => b.x1 - a.x1);
  const kept: Comp[] = [comps[0]];
  let clusterMinX = comps[0].x0;
  let clusterY1 = comps[0].y1;
  const maxGapX = Math.max(6, Math.round(sw * 0.24));

  for (let i = 1; i < comps.length; i += 1) {
    const c = comps[i];
    if (
      clusterMinX - c.x1 <= maxGapX &&
      Math.abs(c.y1 - clusterY1) <= Math.max(5, Math.round(sh * 0.24))
    ) {
      kept.push(c);
      if (c.x0 < clusterMinX) clusterMinX = c.x0;
      if (c.y1 > clusterY1) clusterY1 = c.y1;
    }
  }

  let minX = sw;
  let maxX = -1;
  let minY = sh;
  let maxY = -1;
  const digitMask = new Uint8Array(total);
  for (const c of kept) {
    for (const p of c.pixels) digitMask[p] = 1;
    if (c.x0 < minX) minX = c.x0;
    if (c.x1 > maxX) maxX = c.x1;
    if (c.y0 < minY) minY = c.y0;
    if (c.y1 > maxY) maxY = c.y1;
  }

  const bx0 = Math.max(0, minX - 2);
  const by0 = Math.max(0, minY - 2);
  const bx1 = Math.min(sw, maxX + 3);
  const by1 = Math.min(sh, maxY + 3);
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  if (bw < 3 || bh < 6) return null;

  const patch = document.createElement('canvas');
  patch.width = bw;
  patch.height = bh;
  const pCtx = patch.getContext('2d');
  if (!pCtx) return null;
  const pImg = pCtx.createImageData(bw, bh);
  for (let yy = 0; yy < bh; yy += 1) {
    for (let xx = 0; xx < bw; xx += 1) {
      const srcIdx = (by0 + yy) * sw + (bx0 + xx);
      const dstOff = (yy * bw + xx) * 4;
      const v = digitMask[srcIdx] === 1 ? 0 : 255;
      pImg.data[dstOff] = v;
      pImg.data[dstOff + 1] = v;
      pImg.data[dstOff + 2] = v;
      pImg.data[dstOff + 3] = 255;
    }
  }
  pCtx.putImageData(pImg, 0, 0);

  const dstW = Math.max(8, Math.round(bw * scale));
  const dstH = Math.max(12, Math.round(bh * scale));
  const pad = 20;
  const out = document.createElement('canvas');
  out.width = dstW + pad * 2;
  out.height = dstH + pad * 2;
  const outCtx = out.getContext('2d');
  if (!outCtx) return null;
  outCtx.fillStyle = '#ffffff';
  outCtx.fillRect(0, 0, out.width, out.height);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(patch, 0, 0, bw, bh, pad, pad, dstW, dstH);
  return out;
}

export async function ocrDigitsCanvas(
  canvas: HTMLCanvasElement,
  onProgress?: OcrProgressCallback,
): Promise<string[]> {
  try {
    const worker = await getDigitWorker(onProgress);
    const res = await worker.recognize(canvas);
    const text = (res.data?.text ?? '').trim();
    if (!text) return [];
    return text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function ocrChineseCanvas(
  canvas: HTMLCanvasElement,
  onProgress?: OcrProgressCallback,
): Promise<string[]> {
  try {
    const worker = await getChineseWorker(onProgress);
    const res = await worker.recognize(canvas);
    const text = (res.data?.text ?? '').trim();
    if (!text) return [];
    return text
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}
