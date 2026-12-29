/**
 * Main browser-side MHXY warehouse/bag screenshot parser.
 *
 * Zero macOS / Electron dependency: runs cleanly on Windows Chrome/Edge,
 * iPhone Safari, and macOS browsers right inside GitHub Pages.
 */

import type {
  InventoryParseCandidate,
  InventoryParsedCell,
  InventoryParseResult,
  InventoryParseSummaryItem,
  StallCategoryName,
} from '@shared/types';
import {
  CANONICAL_CATEGORIES,
  FALLBACK_STALL_CATALOG,
} from '@/components/stall-monitor/previewData';
import {
  createIsolatedQtyDigitCanvas,
  createOutlinedWhiteTextMaskCanvas,
  createPaddedCropCanvas,
  ocrChineseCanvas,
  ocrDigitsCanvas,
  type OcrProgressCallback,
} from './browserOcr';
import {
  analyzeCellPixelStats,
  detectAdaptiveGridLayout,
  isCellOccupied,
  isNeidanOrbProfile,
  isShoujueScrollProfile,
  type CellPixelStats,
  type GridCellSpec,
  type NormBox,
} from './gridDetector';
import {
  loadAllFabaoTemplates,
  loadAllNeidanTemplates,
  matchFabaoCell,
  matchNeidanCell,
  type CloudCustomTemplateRef,
  type FabaoTemplateEntry,
  type NeidanTemplateEntry,
} from './templateMatcher';
import {
  cleanTabPillText,
  extractPagination,
  inferCategoryFromTabText,
  matchFabaoOcrTexts,
  matchShoujueOcrTexts,
  parseStackQuantity,
} from './textMatcher';

const DEFAULT_LABEL_SUBRECT: NormBox = { x: 0.0, y: 0.60, w: 1.0, h: 0.40 };
const DEFAULT_QTY_SUBRECT: NormBox = { x: 0.38, y: 0.60, w: 0.62, h: 0.40 };

const SHOUJUE_MATCH_THRESHOLD = 0.80;
const SHOUJUE_LOW_THRESHOLD = 0.52;
const NEIDAN_MATCH_THRESHOLD = 0.68;
const NEIDAN_LOW_THRESHOLD = 0.45;
const FABAO_MATCH_THRESHOLD = 0.66;
const FABAO_LOW_THRESHOLD = 0.44;

const FABAO_SET = new Set(
  FALLBACK_STALL_CATALOG.categories.find((c) => c.key === '法宝')?.items ?? [],
);
const NEIDAN_SET = new Set(
  FALLBACK_STALL_CATALOG.categories.find((c) => c.key === '低级内丹')?.items ?? [],
);

export interface BrowserParseOptions {
  categoryHint?: 'auto' | StallCategoryName;
  includeBag?: boolean;
  customTemplates?: readonly CloudCustomTemplateRef[];
  onProgress?: OcrProgressCallback;
}

interface DecodedCanvasImage {
  canvas: HTMLCanvasElement;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  sourceDataUrl: string;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取图片文件'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
    reader.readAsDataURL(blob);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('浏览器无法解码此图片'));
    img.src = src;
  });
}

/**
 * Decode File / Blob / DataURL into an HTMLCanvasElement + RGBA buffer.
 * Handles PNG/JPEG/WebP universally, plus native HEIC decoding on iPhone/macOS Safari.
 */
export async function decodeScreenshotInput(
  input: File | Blob | string,
): Promise<DecodedCanvasImage> {
  const isHeicHint =
    input instanceof File && /\.(heic|heif)$/i.test(input.name || '');

  let sourceDataUrl: string;
  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;

  if (typeof input === 'string') {
    sourceDataUrl = input;
    try {
      imgEl = await loadHtmlImage(input);
    } catch {
      throw new Error('图片格式无法解码，请确认是有效的 PNG / JPG / WebP 截图');
    }
  } else {
    sourceDataUrl = await readBlobAsDataUrl(input);
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(input);
      } catch {
        bitmap = null;
      }
    }
    if (!bitmap) {
      try {
        imgEl = await loadHtmlImage(sourceDataUrl);
      } catch {
        if (isHeicHint) {
          throw new Error(
            '当前桌面浏览器不支持直接解码 iPhone 原始 HEIC 文件；请在 iPhone Safari 直接上传，或用截图/JPG 格式上传。',
          );
        }
        throw new Error('无法解码所选图片，请确认是有效的 PNG / JPG 截图');
      }
    }
  }

  const origW = bitmap ? bitmap.width : imgEl!.naturalWidth || imgEl!.width;
  const origH = bitmap ? bitmap.height : imgEl!.naturalHeight || imgEl!.height;
  if (origW < 16 || origH < 16) {
    bitmap?.close();
    throw new Error('图片尺寸过小，请上传清晰的仓库截图');
  }

  // Cap huge screenshots at max 2200px width for crisp speed & mobile Safari memory safety
  const maxDim = 2200;
  const scale = origW > maxDim ? maxDim / origW : 1;
  const width = Math.max(16, Math.round(origW * scale));
  const height = Math.max(16, Math.round(origH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    bitmap?.close();
    throw new Error('浏览器不支持 Canvas 2D');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (bitmap) {
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
  } else if (imgEl) {
    ctx.drawImage(imgEl, 0, 0, width, height);
  }

  const imgData = ctx.getImageData(0, 0, width, height);
  // If input was HEIC decoded natively by Safari, export a PNG/JPEG dataURL so thumbnails & VLM work everywhere
  if (isHeicHint || sourceDataUrl.startsWith('data:image/heic')) {
    sourceDataUrl = canvas.toDataURL('image/jpeg', 0.9);
  }

  return {
    canvas,
    rgba: imgData.data,
    width,
    height,
    sourceDataUrl,
  };
}

function cropCellCanvas(
  fullCanvas: HTMLCanvasElement,
  spec: GridCellSpec,
): { canvas: HTMLCanvasElement; rgba: Uint8ClampedArray; w: number; h: number } {
  const px = Math.max(0, Math.min(fullCanvas.width - 1, Math.floor(spec.x * fullCanvas.width)));
  const py = Math.max(0, Math.min(fullCanvas.height - 1, Math.floor(spec.y * fullCanvas.height)));
  const pw = Math.max(2, Math.min(fullCanvas.width - px, Math.round(spec.w * fullCanvas.width)));
  const ph = Math.max(2, Math.min(fullCanvas.height - py, Math.round(spec.h * fullCanvas.height)));

  const c = document.createElement('canvas');
  c.width = pw;
  c.height = ph;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(fullCanvas, px, py, pw, ph, 0, 0, pw, ph);
  const data = ctx.getImageData(0, 0, pw, ph).data;
  return { canvas: c, rgba: data, w: pw, h: ph };
}

function encodeThumbnailDataUrl(cellCanvas: HTMLCanvasElement, size = 76): string {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return '';
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cellCanvas, 0, 0, size, size);
  return c.toDataURL('image/png');
}

interface OccupiedCellBundle {
  spec: GridCellSpec;
  stats: CellPixelStats;
  cellCanvas: HTMLCanvasElement;
  rgba: Uint8ClampedArray;
  w: number;
  h: number;
  cropDataUrl: string;
}

function inferCategoryFromVisualVotes(bundles: readonly OccupiedCellBundle[]): StallCategoryName {
  let shoujueVotes = 0;
  let neidanVotes = 0;
  let fabaoVotes = 0;
  for (const b of bundles) {
    if (isShoujueScrollProfile(b.stats)) {
      shoujueVotes += 1;
    } else if (isNeidanOrbProfile(b.stats)) {
      neidanVotes += 1;
    } else {
      fabaoVotes += 1;
    }
  }
  const ranked: Array<[StallCategoryName, number]> = [
    ['低级兽诀', shoujueVotes],
    ['低级内丹', neidanVotes],
    ['法宝', fabaoVotes],
  ];
  ranked.sort((a, b) => b[1] - a[1]);
  return ranked[0][1] > 0 ? ranked[0][0] : '法宝';
}

async function recognizeCellQuantity(
  bundle: OccupiedCellBundle,
  onProgress?: OcrProgressCallback,
): Promise<{ value: number | null; raw: string }> {
  if (bundle.stats.qtyOutlinedCount < 6) {
    return { value: null, raw: '' };
  }
  const isolated = createIsolatedQtyDigitCanvas(bundle.cellCanvas, DEFAULT_QTY_SUBRECT, 4.0);
  if (!isolated) return { value: null, raw: '' };
  const texts = await ocrDigitsCanvas(isolated, onProgress);
  return parseStackQuantity(texts);
}

async function recognizeShoujueCell(
  bundle: OccupiedCellBundle,
  strictBagFilter: boolean,
  onProgress?: OcrProgressCallback,
): Promise<InventoryParsedCell> {
  const isScroll = isShoujueScrollProfile(bundle.stats);
  if (!isScroll && strictBagFilter) {
    return {
      grid: bundle.spec.grid,
      row: bundle.spec.row,
      col: bundle.spec.col,
      slotIndex: bundle.spec.slotIndex,
      occupied: true,
      category: '低级兽诀',
      itemName: null,
      quantity: 0,
      confidence: 0,
      status: 'ignored_non_target',
      needsReview: false,
      ignoreReason: '包裹内非目标摆摊物品',
      candidates: [],
      cropDataUrl: bundle.cropDataUrl,
    };
  }

  const maskCanvas = createOutlinedWhiteTextMaskCanvas(
    bundle.cellCanvas,
    DEFAULT_LABEL_SUBRECT,
    3.2,
    18,
    true,
  );
  const primTexts = maskCanvas ? await ocrChineseCanvas(maskCanvas, onProgress) : [];
  let altTexts: string[] = [];

  // Only run second pass on raw RGB upscaled crop if primary masked OCR wasn't a high-confidence hit
  const firstCheck = matchShoujueOcrTexts(primTexts, []);
  if (!firstCheck.candidates[0] || firstCheck.candidates[0].confidence < SHOUJUE_MATCH_THRESHOLD) {
    const rawUp = createPaddedCropCanvas(bundle.cellCanvas, DEFAULT_LABEL_SUBRECT, 3.0, 14);
    if (rawUp) {
      altTexts = await ocrChineseCanvas(rawUp, onProgress);
    }
  }

  const { candidates, rawText } = matchShoujueOcrTexts(primTexts, altTexts);
  const top = candidates[0];
  const topConf = top?.confidence ?? 0;

  if (
    (!isScroll && topConf < 0.85) ||
    (strictBagFilter && topConf < 0.78)
  ) {
    return {
      grid: bundle.spec.grid,
      row: bundle.spec.row,
      col: bundle.spec.col,
      slotIndex: bundle.spec.slotIndex,
      occupied: true,
      category: '低级兽诀',
      itemName: null,
      quantity: 0,
      confidence: 0,
      status: 'ignored_non_target',
      needsReview: false,
      rawOcrText: rawText,
      ignoreReason: strictBagFilter ? '包裹内非目标摆摊物品' : '图标与文字特征非低级兽诀',
      candidates: [],
      cropDataUrl: bundle.cropDataUrl,
    };
  }

  let status: InventoryParsedCell['status'];
  let needsReview: boolean;
  let topName: string | null = top?.itemName ?? null;

  if (topName && topConf >= SHOUJUE_MATCH_THRESHOLD) {
    status = 'matched';
    needsReview = false;
  } else if (topName && topConf >= SHOUJUE_LOW_THRESHOLD) {
    status = 'low_confidence';
    needsReview = true;
  } else {
    status = 'unrecognized';
    needsReview = true;
    topName = null;
  }

  return {
    grid: bundle.spec.grid,
    row: bundle.spec.row,
    col: bundle.spec.col,
    slotIndex: bundle.spec.slotIndex,
    occupied: true,
    category: '低级兽诀',
    itemName: topName,
    quantity: topName ? 1 : 0,
    confidence: Math.round(topConf * 10000) / 10000,
    status,
    needsReview,
    rawOcrText: rawText,
    candidates: candidates.slice(0, 3),
    cropDataUrl: bundle.cropDataUrl,
  };
}

async function recognizeNeidanCell(
  bundle: OccupiedCellBundle,
  templates: readonly NeidanTemplateEntry[],
  onProgress?: OcrProgressCallback,
): Promise<InventoryParsedCell> {
  // Reject stacked items if bottom-right white digit badge is clearly present
  if (bundle.stats.qtyOutlinedCount >= 10) {
    const qtyRes = await recognizeCellQuantity(bundle, onProgress);
    if (qtyRes.value !== null) {
      return {
        grid: bundle.spec.grid,
        row: bundle.spec.row,
        col: bundle.spec.col,
        slotIndex: bundle.spec.slotIndex,
        occupied: true,
        category: '低级内丹',
        itemName: null,
        quantity: 0,
        confidence: 0,
        status: 'ignored_non_target',
        needsReview: false,
        rawQuantityText: String(qtyRes.value),
        ignoreReason: `检测到堆叠角标(${qtyRes.value})，非低级内丹`,
        candidates: [],
        cropDataUrl: bundle.cropDataUrl,
      };
    }
  }

  if (!isNeidanOrbProfile(bundle.stats)) {
    return {
      grid: bundle.spec.grid,
      row: bundle.spec.row,
      col: bundle.spec.col,
      slotIndex: bundle.spec.slotIndex,
      occupied: true,
      category: '低级内丹',
      itemName: null,
      quantity: 0,
      confidence: 0,
      status: 'ignored_non_target',
      needsReview: false,
      ignoreReason: '颜色特征非低级内丹蓝色灵珠',
      candidates: [],
      cropDataUrl: bundle.cropDataUrl,
    };
  }

  const rawMatches = matchNeidanCell(bundle.rgba, bundle.w, bundle.h, templates, 5);
  const candidates: InventoryParseCandidate[] = rawMatches
    .filter((m) => NEIDAN_SET.has(m.itemName))
    .slice(0, 3)
    .map((m) => ({
      category: '低级内丹',
      itemName: m.itemName,
      confidence: m.confidence,
    }));

  const top = candidates[0];
  const topConf = top?.confidence ?? 0;
  const secondConf = candidates[1]?.confidence ?? 0;
  const margin = topConf - secondConf;

  let status: InventoryParsedCell['status'];
  let needsReview: boolean;
  let topName: string | null = top?.itemName ?? null;

  if (topName && (topConf >= NEIDAN_MATCH_THRESHOLD || (topConf >= 0.60 && margin >= 0.08))) {
    status = 'matched';
    needsReview = false;
  } else if (topName && topConf >= NEIDAN_LOW_THRESHOLD) {
    status = 'low_confidence';
    needsReview = true;
  } else {
    status = 'unrecognized';
    needsReview = true;
    topName = null;
  }

  return {
    grid: bundle.spec.grid,
    row: bundle.spec.row,
    col: bundle.spec.col,
    slotIndex: bundle.spec.slotIndex,
    occupied: true,
    category: '低级内丹',
    itemName: topName,
    quantity: topName ? 1 : 0,
    confidence: Math.round(topConf * 10000) / 10000,
    status,
    needsReview,
    candidates,
    cropDataUrl: bundle.cropDataUrl,
  };
}

async function recognizeFabaoCell(
  bundle: OccupiedCellBundle,
  templates: readonly FabaoTemplateEntry[],
  strictBagFilter: boolean,
  onProgress?: OcrProgressCallback,
): Promise<InventoryParsedCell> {
  const tmplMatches = matchFabaoCell(bundle.rgba, bundle.w, bundle.h, templates, 5);
  const qtyRes = await recognizeCellQuantity(bundle, onProgress);
  const quantity = qtyRes.value ?? 1;

  // Check if template match explicitly hit 法宝碎片
  if (tmplMatches[0]?.itemName === '法宝碎片' && tmplMatches[0].confidence >= 0.65) {
    return {
      grid: bundle.spec.grid,
      row: bundle.spec.row,
      col: bundle.spec.col,
      slotIndex: bundle.spec.slotIndex,
      occupied: true,
      category: '法宝',
      itemName: null,
      quantity: 0,
      confidence: 0,
      status: 'ignored_non_target',
      needsReview: false,
      rawOcrText: '法宝碎片',
      rawQuantityText: qtyRes.value !== null ? String(qtyRes.value) : '',
      ignoreReason: '法宝碎片（默认排除，非目标法宝精华）',
      candidates: [],
      cropDataUrl: bundle.cropDataUrl,
    };
  }

  const merged = new Map<string, number>();
  for (const m of tmplMatches) {
    if (!FABAO_SET.has(m.itemName)) continue;
    merged.set(m.itemName, Math.max(merged.get(m.itemName) ?? 0, m.confidence));
  }

  // Only invoke optional label check when template match is weak (avoids loading Chinese OCR for clear Fabao!)
  let rawOcr = '';
  const bestTmpl = tmplMatches[0]?.confidence ?? 0;
  if (bestTmpl < FABAO_MATCH_THRESHOLD && !strictBagFilter) {
    const maskCanvas = createOutlinedWhiteTextMaskCanvas(
      bundle.cellCanvas,
      DEFAULT_LABEL_SUBRECT,
      3.0,
      14,
      true,
    );
    if (maskCanvas) {
      // Only run Chinese OCR here if the Chinese worker is already warm or cell has clear text
      const texts = await ocrChineseCanvas(maskCanvas, onProgress);
      const fbOcr = matchFabaoOcrTexts(texts, []);
      rawOcr = fbOcr.rawText;
      if (fbOcr.isSuipian) {
        return {
          grid: bundle.spec.grid,
          row: bundle.spec.row,
          col: bundle.spec.col,
          slotIndex: bundle.spec.slotIndex,
          occupied: true,
          category: '法宝',
          itemName: null,
          quantity: 0,
          confidence: 0,
          status: 'ignored_non_target',
          needsReview: false,
          rawOcrText: rawOcr || '法宝碎片',
          rawQuantityText: qtyRes.value !== null ? String(qtyRes.value) : '',
          ignoreReason: '法宝碎片（默认排除，非目标法宝精华）',
          candidates: [],
          cropDataUrl: bundle.cropDataUrl,
        };
      }
      for (const c of fbOcr.candidates) {
        if (!FABAO_SET.has(c.itemName)) continue;
        const prev = merged.get(c.itemName);
        if (prev !== undefined) {
          merged.set(c.itemName, Math.min(0.995, Math.max(prev, c.confidence) + 0.04));
        } else {
          merged.set(c.itemName, c.confidence);
        }
      }
    }
  }

  const candidates: InventoryParseCandidate[] = Array.from(merged.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .slice(0, 3)
    .map(([itemName, confidence]) => ({
      category: '法宝',
      itemName,
      confidence: Math.round(confidence * 10000) / 10000,
    }));

  const top = candidates[0];
  const topConf = top?.confidence ?? 0;

  if (strictBagFilter && topConf < 0.78) {
    return {
      grid: bundle.spec.grid,
      row: bundle.spec.row,
      col: bundle.spec.col,
      slotIndex: bundle.spec.slotIndex,
      occupied: true,
      category: '法宝',
      itemName: null,
      quantity: 0,
      confidence: Math.round(topConf * 10000) / 10000,
      status: 'ignored_non_target',
      needsReview: false,
      rawOcrText: rawOcr,
      rawQuantityText: qtyRes.value !== null ? String(qtyRes.value) : '',
      ignoreReason: '包裹内非目标摆摊物品',
      candidates: [],
      cropDataUrl: bundle.cropDataUrl,
    };
  }

  let status: InventoryParsedCell['status'];
  let needsReview: boolean;
  let topName: string | null = top?.itemName ?? null;

  if (topName && topConf >= FABAO_MATCH_THRESHOLD) {
    status = 'matched';
    needsReview = false;
  } else if (topName && topConf >= FABAO_LOW_THRESHOLD) {
    status = 'low_confidence';
    needsReview = true;
  } else {
    status = 'unrecognized';
    needsReview = true;
    topName = null;
  }

  return {
    grid: bundle.spec.grid,
    row: bundle.spec.row,
    col: bundle.spec.col,
    slotIndex: bundle.spec.slotIndex,
    occupied: true,
    category: '法宝',
    itemName: topName,
    quantity: topName ? quantity : 0,
    confidence: Math.round(topConf * 10000) / 10000,
    status,
    needsReview,
    rawOcrText: rawOcr,
    rawQuantityText: qtyRes.value !== null ? String(qtyRes.value) : qtyRes.raw,
    candidates,
    cropDataUrl: bundle.cropDataUrl,
  };
}

export function aggregateCellsToSummary(
  cells: readonly InventoryParsedCell[],
): {
  summary: InventoryParseSummaryItem[];
  matchedCells: number;
  lowConfidenceCells: number;
  unrecognizedCells: number;
  ignoredCells: number;
} {
  let matchedCells = 0;
  let lowConfidenceCells = 0;
  let unrecognizedCells = 0;
  let ignoredCells = 0;

  const agg = new Map<
    string,
    {
      category: StallCategoryName;
      itemName: string;
      quantity: number;
      slotCount: number;
      minConfidence: number;
      sumConfidence: number;
    }
  >();

  for (const cell of cells) {
    if (cell.status === 'matched') matchedCells += 1;
    else if (cell.status === 'low_confidence') lowConfidenceCells += 1;
    else if (cell.status === 'unrecognized') unrecognizedCells += 1;
    else if (cell.status === 'ignored_non_target') ignoredCells += 1;

    if (
      cell.category &&
      cell.itemName &&
      (cell.status === 'matched' || cell.status === 'low_confidence') &&
      cell.quantity > 0
    ) {
      const key = `${cell.category}::${cell.itemName}`;
      const prev = agg.get(key);
      if (prev) {
        prev.quantity += cell.quantity;
        prev.slotCount += 1;
        prev.minConfidence = Math.min(prev.minConfidence, cell.confidence);
        prev.sumConfidence += cell.confidence;
      } else {
        agg.set(key, {
          category: cell.category,
          itemName: cell.itemName,
          quantity: cell.quantity,
          slotCount: 1,
          minConfidence: cell.confidence,
          sumConfidence: cell.confidence,
        });
      }
    }
  }

  const catRank: Record<StallCategoryName, number> = {
    低级兽诀: 0,
    低级内丹: 1,
    法宝: 2,
  };
  const summary: InventoryParseSummaryItem[] = Array.from(agg.values())
    .sort((a, b) => {
      const cd = (catRank[a.category] ?? 9) - (catRank[b.category] ?? 9);
      if (cd !== 0) return cd;
      return a.itemName.localeCompare(b.itemName, 'zh-CN');
    })
    .map((b) => ({
      category: b.category,
      itemName: b.itemName,
      quantity: b.quantity,
      slotCount: b.slotCount,
      minConfidence: Math.round(b.minConfidence * 10000) / 10000,
      avgConfidence: Math.round((b.sumConfidence / Math.max(1, b.slotCount)) * 10000) / 10000,
    }));

  return {
    summary,
    matchedCells,
    lowConfidenceCells,
    unrecognizedCells,
    ignoredCells,
  };
}

/**
 * Parse a Windows / iPhone / macOS MHXY warehouse screenshot directly in the browser.
 */
export async function parseWarehouseScreenshot(
  input: File | Blob | string,
  options?: BrowserParseOptions,
): Promise<{ result: InventoryParseResult; sourceDataUrl: string }> {
  const t0 = performance.now();
  const includeBag = Boolean(options?.includeBag);
  const categoryHint = options?.categoryHint ?? 'auto';
  const customTemplates = options?.customTemplates ?? [];
  const onProgress = options?.onProgress;

  onProgress?.('正在解码截图并定位仓库网格…', 0.05);
  const decoded = await decodeScreenshotInput(input);

  const layout = detectAdaptiveGridLayout(decoded.rgba, decoded.width, decoded.height, {
    includeBag,
  });

  const primarySpecs = layout.cells.filter((c) => c.grid !== 'bag');
  const bagSpecs = layout.cells.filter((c) => c.grid === 'bag');

  const extractOccupied = (specs: GridCellSpec[]): OccupiedCellBundle[] => {
    const out: OccupiedCellBundle[] = [];
    for (const spec of specs) {
      const px = Math.max(0, Math.min(decoded.width - 1, Math.floor(spec.x * decoded.width)));
      const py = Math.max(0, Math.min(decoded.height - 1, Math.floor(spec.y * decoded.height)));
      const pw = Math.max(2, Math.min(decoded.width - px, Math.round(spec.w * decoded.width)));
      const ph = Math.max(2, Math.min(decoded.height - py, Math.round(spec.h * decoded.height)));
      const stats = analyzeCellPixelStats(
        decoded.rgba,
        decoded.width,
        decoded.height,
        px,
        py,
        pw,
        ph,
      );
      if (!isCellOccupied(stats)) continue;
      const cropped = cropCellCanvas(decoded.canvas, spec);
      out.push({
        spec,
        stats,
        cellCanvas: cropped.canvas,
        rgba: cropped.rgba,
        w: cropped.w,
        h: cropped.h,
        cropDataUrl: encodeThumbnailDataUrl(cropped.canvas, 76),
      });
    }
    return out;
  };

  const primaryBundles = extractOccupied(primarySpecs);
  const bagBundles = includeBag ? extractOccupied(bagSpecs) : [];
  const warnings: string[] = [];

  // Infer category cleanly: explicit hint > visual pixel profile votes (fast & zero-OCR for Neidan/Shoujue!)
  let detectedCategory: StallCategoryName | null =
    categoryHint !== 'auto' && CANONICAL_CATEGORIES.includes(categoryHint)
      ? categoryHint
      : null;

  let warehouseTabText = '';
  let paginationText = '';

  if (layout.paginationRoi) {
    const pagCanvas = createPaddedCropCanvas(decoded.canvas, layout.paginationRoi, 2.5, 10);
    if (pagCanvas) {
      const pagTexts = await ocrDigitsCanvas(pagCanvas);
      paginationText = extractPagination(pagTexts);
    }
  }

  if (!detectedCategory && primaryBundles.length > 0) {
    detectedCategory = inferCategoryFromVisualVotes(primaryBundles);
  }

  // Only inspect tab pill text with Chinese OCR if category is still ambiguous (or already low_shoujue)
  if (!detectedCategory && layout.tabPillRoi) {
    const tabMask =
      createOutlinedWhiteTextMaskCanvas(decoded.canvas, layout.tabPillRoi, 2.5, 12, false) ??
      createPaddedCropCanvas(decoded.canvas, layout.tabPillRoi, 2.5, 12);
    if (tabMask) {
      const tabTexts = await ocrChineseCanvas(tabMask, onProgress);
      warehouseTabText = cleanTabPillText(tabTexts);
      detectedCategory = inferCategoryFromTabText(warehouseTabText);
    }
  }

  const parsedCells: InventoryParsedCell[] = [];
  const effCat: StallCategoryName = detectedCategory ?? '法宝';

  if (primaryBundles.length > 0) {
    if (effCat === '低级兽诀') {
      onProgress?.(`正在离线识别 ${primaryBundles.length} 格低级兽诀名称…`, 0.25);
      for (let i = 0; i < primaryBundles.length; i += 1) {
        onProgress?.(
          `识别低级兽诀 (${i + 1}/${primaryBundles.length})…`,
          0.25 + (0.65 * (i + 1)) / primaryBundles.length,
        );
        parsedCells.push(
          await recognizeShoujueCell(primaryBundles[i], false, onProgress),
        );
      }
    } else if (effCat === '低级内丹') {
      onProgress?.(`正在比对 ${primaryBundles.length} 格低级内丹图腾…`, 0.35);
      const templates = await loadAllNeidanTemplates(customTemplates);
      if (templates.length === 0) {
        warnings.push('未能加载低级内丹内置图标模板。');
      }
      for (let i = 0; i < primaryBundles.length; i += 1) {
        parsedCells.push(
          await recognizeNeidanCell(primaryBundles[i], templates, onProgress),
        );
      }
    } else {
      onProgress?.(`正在比对 ${primaryBundles.length} 格法宝精华图标与堆叠数…`, 0.35);
      const templates = await loadAllFabaoTemplates(customTemplates);
      if (templates.length === 0) {
        warnings.push('未能加载法宝精华内置图标模板。');
      }
      for (let i = 0; i < primaryBundles.length; i += 1) {
        onProgress?.(
          `识别法宝精华 (${i + 1}/${primaryBundles.length})…`,
          0.35 + (0.55 * (i + 1)) / primaryBundles.length,
        );
        parsedCells.push(
          await recognizeFabaoCell(primaryBundles[i], templates, false, onProgress),
        );
      }
    }
  } else {
    warnings.push('未在仓库区域检测到非空格子，可尝试框选仓库网格重传或点击「AI 重识整图」。');
  }

  // Optional right-panel `我的包裹` parsing (strictly filters non-target items)
  if (includeBag && bagBundles.length > 0) {
    onProgress?.(`正在扫描右侧包裹 (${bagBundles.length} 格)…`, 0.9);
    const [neidanTemplates, fabaoTemplates] = await Promise.all([
      loadAllNeidanTemplates(customTemplates),
      loadAllFabaoTemplates(customTemplates),
    ]);

    for (const bundle of bagBundles) {
      if (isShoujueScrollProfile(bundle.stats)) {
        parsedCells.push(await recognizeShoujueCell(bundle, true, onProgress));
      } else if (isNeidanOrbProfile(bundle.stats)) {
        parsedCells.push(await recognizeNeidanCell(bundle, neidanTemplates, onProgress));
      } else {
        parsedCells.push(await recognizeFabaoCell(bundle, fabaoTemplates, true, onProgress));
      }
    }
  }

  const agg = aggregateCellsToSummary(parsedCells);
  const elapsedMs = Math.round(performance.now() - t0);

  if (effCat === '低级兽诀' && agg.lowConfidenceCells + agg.unrecognizedCells > 0) {
    warnings.push(
      `共有 ${agg.lowConfidenceCells + agg.unrecognizedCells} 格兽诀小字需要核对；如已配置 Worker 视觉模型，可一键点击「AI 补认待核对项」。`,
    );
  }

  return {
    sourceDataUrl: decoded.sourceDataUrl,
    result: {
      ok: true,
      imageWidth: decoded.width,
      imageHeight: decoded.height,
      layoutMode: layout.layoutMode,
      detectedCategory,
      warehouseTabText,
      paginationText,
      includeBag,
      elapsedMs,
      cells: parsedCells,
      summary: agg.summary,
      stats: {
        totalCellsScanned: layout.cells.length,
        occupiedCells: parsedCells.length,
        matchedCells: agg.matchedCells,
        lowConfidenceCells: agg.lowConfidenceCells,
        unrecognizedCells: agg.unrecognizedCells,
        ignoredCells: agg.ignoredCells,
      },
      warnings,
    },
  };
}
