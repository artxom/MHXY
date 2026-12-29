/**
 * Resolution- & aspect-ratio-agnostic MHXY warehouse/bag grid detector & cell pixel stats.
 *
 * Pure RGBA pixel math (zero DOM dependency) so it runs identically in browsers
 * (Windows Chrome/Edge, iPhone Safari, macOS) and in Node/Vitest tests.
 *
 * Handles:
 *  - Windows official PC Desktop full-window (16:9 / arbitrary resized window)
 *  - Windows Win+Shift+S / WeChat cropped warehouse panels or arbitrary M×N grids
 *  - iPhone raw landscape full-screen screenshots (19.5:9 widescreen with Dynamic Island,
 *    notch, dark scenic side margins, and bottom Home Indicator)
 *  - macOS iOS-on-Mac full-window (4:3 / 1.38 aspect)
 */

export interface NormBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DetectedCellRect extends NormBox {
  row: number;
  col: number;
}

export interface GridDetectionResult {
  found: boolean;
  rows: number;
  cols: number;
  cells: DetectedCellRect[];
  score: number;
}

export interface GridCellSpec extends NormBox {
  id: string;
  grid: 'warehouse' | 'bag' | 'cropped';
  row: number;
  col: number;
  slotIndex: number;
}

export interface AdaptiveLayoutResult {
  width: number;
  height: number;
  layoutMode: 'full_window' | 'cropped_grid';
  cells: GridCellSpec[];
  tabPillRoi: NormBox | null;
  paginationRoi: NormBox | null;
  modalBounds: NormBox | null;
}

export interface CellPixelStats {
  meanR: number;
  meanG: number;
  meanB: number;
  stdRgb: number;
  stdLuma: number;
  blueOrbRatio: number;
  deepBlueRatio: number;
  cyanRingRatio: number;
  whiteGlyphRatio: number;
  warmRatio: number;
  scrollPaperRatio: number;
  greenRibbonRatio: number;
  qtyWhiteRatio: number;
  qtyOutlinedCount: number;
}

function round4(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

/** True if pixel belongs to the warm cream/beige MHXY warehouse panel gap between cells. */
function isWarmBeigeGapPixel(r: number, g: number, b: number): boolean {
  const isCrispWhiteBorder = r >= 242 && g >= 236 && b >= 220;
  if (isCrispWhiteBorder) return false;
  return (
    r >= 198 &&
    g >= 174 &&
    b >= 134 &&
    r >= g - 6 &&
    g >= b - 6 &&
    r - b <= 84
  );
}

/** True if pixel belongs to the overall warm parchment/beige warehouse modal surface. */
function isWarehouseModalPixel(r: number, g: number, b: number): boolean {
  return (
    r >= 158 &&
    g >= 132 &&
    b >= 96 &&
    r >= g - 5 &&
    g >= b - 8 &&
    r - b >= 14 &&
    r - b <= 98
  );
}

function smooth1D(arr: Float64Array): Float64Array {
  const n = arr.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    let s = 0;
    for (let j = a; j <= b; j += 1) s += arr[j];
    out[i] = s / (b - a + 1);
  }
  return out;
}

function extractRuns(
  profile: Float64Array,
  threshold: number,
  minLen: number,
): Array<[number, number]> {
  const sm = smooth1D(profile);
  const runs: Array<[number, number]> = [];
  let inRun = false;
  let start = 0;
  for (let i = 0; i < sm.length; i += 1) {
    const isCell = sm[i] < threshold;
    if (isCell && !inRun) {
      inRun = true;
      start = i;
    } else if (!isCell && inRun) {
      inRun = false;
      if (i - start >= minLen) {
        runs.push([start, i]);
      }
    }
  }
  if (inRun && sm.length - start >= minLen) {
    runs.push([start, sm.length]);
  }
  return runs;
}

function filterConsistentRuns(runs: Array<[number, number]>): Array<[number, number]> {
  if (runs.length < 2) return runs;
  const lengths = runs.map((r) => r[1] - r[0]).sort((a, b) => a - b);
  const med = lengths[Math.floor(lengths.length / 2)];
  if (med < 18) return [];
  return runs.filter((r) => {
    const len = r[1] - r[0];
    return len >= med * 0.65 && len <= med * 1.42;
  });
}

function medianSpan(runs: Array<[number, number]>): number {
  const lengths = runs.map((r) => r[1] - r[0]).sort((a, b) => a - b);
  return lengths[Math.floor(lengths.length / 2)] || 1;
}

/**
 * Port of `detectBeigeGridInRegion` from `mhxy_helper.swift`.
 * Detects M×N square item slots separated by warm cream/beige warehouse borders.
 */
export function detectBeigeGridInRegion(
  rgba: Uint8Array | Uint8ClampedArray,
  imgW: number,
  imgH: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): GridDetectionResult {
  const x0 = Math.max(0, Math.min(imgW - 1, Math.floor(rx)));
  const y0 = Math.max(0, Math.min(imgH - 1, Math.floor(ry)));
  const x1 = Math.max(x0 + 1, Math.min(imgW, Math.round(rx + rw)));
  const y1 = Math.max(y0 + 1, Math.min(imgH, Math.round(ry + rh)));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 40 || h < 40) {
    return { found: false, rows: 0, cols: 0, cells: [], score: -1 };
  }

  const colGap = new Float64Array(w);
  const rowGap = new Float64Array(h);
  const stride = imgW * 4;

  for (let yy = 0; yy < h; yy += 1) {
    const rowOff = (y0 + yy) * stride;
    let rHits = 0;
    for (let xx = 0; xx < w; xx += 1) {
      const off = rowOff + (x0 + xx) * 4;
      if (isWarmBeigeGapPixel(rgba[off], rgba[off + 1], rgba[off + 2])) {
        rHits += 1;
        colGap[xx] += 1;
      }
    }
    rowGap[yy] = rHits / w;
  }
  for (let xx = 0; xx < w; xx += 1) {
    colGap[xx] /= h;
  }

  const minCellPx = Math.max(20, Math.round(Math.min(w, h) * 0.075));
  let bestCols: Array<[number, number]> = [];
  let bestRows: Array<[number, number]> = [];
  let bestScore = -1;

  for (const thresh of [0.58, 0.50, 0.66, 0.42, 0.36]) {
    const cols = filterConsistentRuns(extractRuns(colGap, thresh, minCellPx));
    const rows = filterConsistentRuns(extractRuns(rowGap, thresh, minCellPx));
    if (cols.length === 0 || rows.length === 0 || cols.length > 6 || rows.length > 6) {
      continue;
    }

    const medW = medianSpan(cols);
    const medH = medianSpan(rows);
    const aspect = medW / Math.max(1, medH);
    if (aspect < 0.72 || aspect > 1.38) continue;

    // Verify uniform inter-cell spacing when multiple columns/rows are present
    let spacingPenalty = 0;
    if (cols.length >= 3) {
      const gaps: number[] = [];
      for (let i = 1; i < cols.length; i += 1) {
        gaps.push(cols[i][0] - cols[i - 1][1]);
      }
      const maxGap = Math.max(...gaps);
      const minGap = Math.min(...gaps);
      if (maxGap > medW * 0.6) continue;
      if (maxGap - minGap > medW * 0.35) spacingPenalty += 4;
    }

    const aspectPenalty = Math.abs(1.0 - aspect) * 5.0;
    const countBonus =
      cols.length * rows.length + (cols.length === 5 && rows.length === 5 ? 12.0 : 0.0);
    const score = countBonus - aspectPenalty - spacingPenalty;
    if (score > bestScore) {
      bestScore = score;
      bestCols = cols;
      bestRows = rows;
    }
  }

  if (bestCols.length === 0 || bestRows.length === 0) {
    return { found: false, rows: 0, cols: 0, cells: [], score: -1 };
  }

  const cells: DetectedCellRect[] = [];
  for (let rIdx = 0; rIdx < bestRows.length; rIdx += 1) {
    const rSpan = bestRows[rIdx];
    for (let cIdx = 0; cIdx < bestCols.length; cIdx += 1) {
      const cSpan = bestCols[cIdx];
      const rawW = cSpan[1] - cSpan[0];
      const rawH = rSpan[1] - rSpan[0];
      const padX = rawW * 0.045;
      const padY = rawH * 0.045;
      const px0 = Math.max(0, x0 + cSpan[0] - padX);
      const py0 = Math.max(0, y0 + rSpan[0] - padY);
      const px1 = Math.min(imgW, x0 + cSpan[1] + padX);
      const py1 = Math.min(imgH, y0 + rSpan[1] + padY);
      cells.push({
        row: rIdx,
        col: cIdx,
        x: round4(px0 / imgW),
        y: round4(py0 / imgH),
        w: round4((px1 - px0) / imgW),
        h: round4((py1 - py0) / imgH),
      });
    }
  }

  return {
    found: true,
    rows: bestRows.length,
    cols: bestCols.length,
    cells,
    score: bestScore,
  };
}

/**
 * Locate the dominant warm-beige warehouse modal bounding box anywhere in the frame.
 * Automatically ignores iPhone Dynamic Island / black side margins / Windows titlebars.
 */
export function locateWarehouseModalRegion(
  rgba: Uint8Array | Uint8ClampedArray,
  imgW: number,
  imgH: number,
): NormBox | null {
  if (imgW < 200 || imgH < 150) return null;

  const stepX = Math.max(1, Math.floor(imgW / 320));
  const stepY = Math.max(1, Math.floor(imgH / 200));
  const sw = Math.ceil(imgW / stepX);
  const sh = Math.ceil(imgH / stepY);

  const rowDensity = new Float64Array(sh);
  const colDensity = new Float64Array(sw);
  const stride = imgW * 4;

  for (let sy = 0; sy < sh; sy += 1) {
    const y = Math.min(imgH - 1, sy * stepY);
    const rowOff = y * stride;
    let rHits = 0;
    for (let sx = 0; sx < sw; sx += 1) {
      const x = Math.min(imgW - 1, sx * stepX);
      const off = rowOff + x * 4;
      if (isWarehouseModalPixel(rgba[off], rgba[off + 1], rgba[off + 2])) {
        rHits += 1;
        colDensity[sx] += 1;
      }
    }
    rowDensity[sy] = rHits / sw;
  }

  // First find vertical span of modal (rows with significant beige presence)
  let bestY0 = -1;
  let bestY1 = -1;
  let curStart = -1;
  for (let sy = 0; sy < sh; sy += 1) {
    if (rowDensity[sy] >= 0.14) {
      if (curStart < 0) curStart = sy;
    } else if (curStart >= 0) {
      if (sy - curStart > bestY1 - bestY0) {
        bestY0 = curStart;
        bestY1 = sy;
      }
      curStart = -1;
    }
  }
  if (curStart >= 0 && sh - curStart > bestY1 - bestY0) {
    bestY0 = curStart;
    bestY1 = sh;
  }
  if (bestY0 < 0 || (bestY1 - bestY0) / sh < 0.38) {
    return null;
  }

  // Recompute column density strictly inside [bestY0, bestY1) for sharp left/right modal edges
  const refinedCol = new Float64Array(sw);
  const spanH = Math.max(1, bestY1 - bestY0);
  for (let sy = bestY0; sy < bestY1; sy += 1) {
    const y = Math.min(imgH - 1, sy * stepY);
    const rowOff = y * stride;
    for (let sx = 0; sx < sw; sx += 1) {
      const x = Math.min(imgW - 1, sx * stepX);
      const off = rowOff + x * 4;
      if (isWarehouseModalPixel(rgba[off], rgba[off + 1], rgba[off + 2])) {
        refinedCol[sx] += 1;
      }
    }
  }
  for (let sx = 0; sx < sw; sx += 1) {
    refinedCol[sx] /= spanH;
  }

  let bestX0 = -1;
  let bestX1 = -1;
  curStart = -1;
  for (let sx = 0; sx < sw; sx += 1) {
    if (refinedCol[sx] >= 0.16) {
      if (curStart < 0) curStart = sx;
    } else if (curStart >= 0) {
      if (sx - curStart > bestX1 - bestX0) {
        bestX0 = curStart;
        bestX1 = sx;
      }
      curStart = -1;
    }
  }
  if (curStart >= 0 && sw - curStart > bestX1 - bestX0) {
    bestX0 = curStart;
    bestX1 = sw;
  }

  if (bestX0 < 0 || (bestX1 - bestX0) / sw < 0.35) {
    return null;
  }

  return {
    x: round4((bestX0 * stepX) / imgW),
    y: round4((bestY0 * stepY) / imgH),
    w: round4(Math.min(1, ((bestX1 - bestX0) * stepX) / imgW)),
    h: round4(Math.min(1, ((bestY1 - bestY0) * stepY) / imgH)),
  };
}

function boundingBoxOfCells(cells: DetectedCellRect[]): NormBox {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const c of cells) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x + c.w > maxX) maxX = c.x + c.w;
    if (c.y + c.h > maxY) maxY = c.y + c.h;
  }
  return {
    x: round4(minX),
    y: round4(minY),
    w: round4(Math.max(0.01, maxX - minX)),
    h: round4(Math.max(0.01, maxY - minY)),
  };
}

function buildRelativeRoisFromWarehouseGrid(gridBox: NormBox): {
  tabPillRoi: NormBox | null;
  paginationRoi: NormBox | null;
} {
  const tabY = Math.max(0, gridBox.y - gridBox.h * 0.165);
  const tabH = Math.max(0, gridBox.y - tabY);
  const tabPillRoi: NormBox | null =
    tabH >= 0.025
      ? {
          x: round4(Math.max(0, gridBox.x + gridBox.w * 0.12)),
          y: round4(tabY),
          w: round4(Math.min(1 - (gridBox.x + gridBox.w * 0.12), gridBox.w * 0.72)),
          h: round4(tabH),
        }
      : null;

  const pagY = Math.min(0.99, gridBox.y + gridBox.h);
  const pagH = Math.min(1 - pagY, gridBox.h * 0.16);
  const paginationRoi: NormBox | null =
    pagH >= 0.025
      ? {
          x: round4(Math.max(0, gridBox.x - gridBox.w * 0.02)),
          y: round4(pagY),
          w: round4(Math.min(1 - gridBox.x, gridBox.w * 0.48)),
          h: round4(pagH),
        }
      : null;

  return { tabPillRoi, paginationRoi };
}

function uniformGridCells(rows: number, cols: number, margin = 0.006): DetectedCellRect[] {
  const usableW = Math.max(0.1, 1 - 2 * margin);
  const usableH = Math.max(0.1, 1 - 2 * margin);
  const cw = usableW / Math.max(1, cols);
  const ch = usableH / Math.max(1, rows);
  const out: DetectedCellRect[] = [];
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      out.push({
        row: r,
        col: c,
        x: round4(margin + c * cw),
        y: round4(margin + r * ch),
        w: round4(cw),
        h: round4(ch),
      });
    }
  }
  return out;
}

function probeDualPanelCandidate(
  rgba: Uint8Array | Uint8ClampedArray,
  imgW: number,
  imgH: number,
  leftBox: NormBox,
  rightBox: NormBox,
): { left: GridDetectionResult; right: GridDetectionResult } {
  const left = detectBeigeGridInRegion(
    rgba,
    imgW,
    imgH,
    leftBox.x * imgW,
    leftBox.y * imgH,
    leftBox.w * imgW,
    leftBox.h * imgH,
  );
  const right = detectBeigeGridInRegion(
    rgba,
    imgW,
    imgH,
    rightBox.x * imgW,
    rightBox.y * imgH,
    rightBox.w * imgW,
    rightBox.h * imgH,
  );
  return { left, right };
}

/**
 * Adaptive full-window & cropped-grid detector supporting:
 *  - iPhone landscape full-screen (19.5:9 / 2532×1170 / 2796×1290)
 *  - Windows official PC Desktop (16:9 / 1920×1080 / custom window sizes)
 *  - macOS iOS-on-Mac (4:3 / 2000×1450)
 *  - Cropped warehouse grid screenshots (any M×N slice)
 */
export function detectAdaptiveGridLayout(
  rgba: Uint8Array | Uint8ClampedArray,
  imgW: number,
  imgH: number,
  options?: { includeBag?: boolean },
): AdaptiveLayoutResult {
  const includeBag = Boolean(options?.includeBag);
  const aspect = imgW / Math.max(1, imgH);
  const modalBox = locateWarehouseModalRegion(rgba, imgW, imgH);

  // Build candidate (left, right) dual-panel windows:
  // 1. Dynamically derived from detected warm-beige modal box (handles iPhone 19.5:9, Windows 16:9, custom aspect!)
  // 2. Classic macOS 4:3 reference fallback
  // 3. Standard centered 16:9 Windows fallback
  const dualCandidates: Array<{ left: NormBox; right: NormBox }> = [];

  if (modalBox && modalBox.w >= 0.42 && modalBox.h >= 0.40) {
    // Inside the modal, the top ~12-20% holds the title/tab bar and bottom ~10% holds buttons
    const yStart = modalBox.y + modalBox.h * 0.14;
    const panelH = Math.min(1 - yStart, modalBox.h * 0.78);
    const halfW = modalBox.w * 0.50;
    dualCandidates.push({
      left: { x: modalBox.x, y: yStart, w: halfW, h: panelH },
      right: { x: modalBox.x + modalBox.w * 0.48, y: yStart, w: halfW, h: panelH },
    });
    // Also probe slightly lower vertical offset (some PC/iOS skins have taller header tabs)
    const yStartLow = modalBox.y + modalBox.h * 0.20;
    const panelHLow = Math.min(1 - yStartLow, modalBox.h * 0.72);
    dualCandidates.push({
      left: { x: modalBox.x, y: yStartLow, w: halfW, h: panelHLow },
      right: { x: modalBox.x + modalBox.w * 0.48, y: yStartLow, w: halfW, h: panelHLow },
    });
  }

  // macOS reference (aspect ~1.38)
  dualCandidates.push({
    left: { x: 0.10, y: 0.27, w: 0.39, h: 0.54 },
    right: { x: 0.49, y: 0.27, w: 0.39, h: 0.54 },
  });

  // 16:9 / 19.5:9 centered widescreen heuristic fallback (e.g. when side scenery has warm sand/floor)
  if (aspect >= 1.55) {
    const modalWFrac = Math.min(0.84, (1.18 / aspect));
    const mx0 = (1 - modalWFrac) * 0.5;
    dualCandidates.push({
      left: { x: mx0, y: 0.22, w: modalWFrac * 0.50, h: 0.62 },
      right: { x: mx0 + modalWFrac * 0.49, y: 0.22, w: modalWFrac * 0.50, h: 0.62 },
    });
  }

  let bestLeft: GridDetectionResult | null = null;
  let bestRight: GridDetectionResult | null = null;
  let bestDualRank = -1;

  for (const cand of dualCandidates) {
    const { left, right } = probeDualPanelCandidate(rgba, imgW, imgH, cand.left, cand.right);
    const left5x5 = left.found && left.rows === 5 && left.cols === 5;
    const right5x5 = right.found && right.rows === 5 && right.cols === 5;
    if (!left5x5 && !right5x5) continue;

    // Validate horizontal separation if both found
    if (left5x5 && right5x5) {
      const lb = boundingBoxOfCells(left.cells);
      const rb = boundingBoxOfCells(right.cells);
      if (rb.x < lb.x + lb.w * 0.85) continue;
      const rank = 100 + left.score + right.score;
      if (rank > bestDualRank) {
        bestDualRank = rank;
        bestLeft = left;
        bestRight = right;
      }
    } else if (left5x5 && aspect >= 1.25) {
      const lb = boundingBoxOfCells(left.cells);
      // Left grid occupies roughly left half of a wide screenshot -> still full_window!
      if (lb.w <= 0.52 && lb.x + lb.w <= 0.62) {
        const rank = 40 + left.score;
        if (rank > bestDualRank) {
          bestDualRank = rank;
          bestLeft = left;
          bestRight = right.found ? right : null;
        }
      }
    }
  }

  if (bestLeft && bestLeft.found && bestLeft.rows === 5 && bestLeft.cols === 5) {
    const cells: GridCellSpec[] = bestLeft.cells.map((c, idx) => ({
      id: `warehouse_${c.row}_${c.col}`,
      grid: 'warehouse',
      row: c.row,
      col: c.col,
      slotIndex: idx,
      x: c.x,
      y: c.y,
      w: c.w,
      h: c.h,
    }));

    if (includeBag && bestRight && bestRight.found && bestRight.cells.length > 0) {
      bestRight.cells.forEach((c, idx) => {
        cells.push({
          id: `bag_${c.row}_${c.col}`,
          grid: 'bag',
          row: c.row,
          col: c.col,
          slotIndex: idx,
          x: c.x,
          y: c.y,
          w: c.w,
          h: c.h,
        });
      });
    }

    const leftBounds = boundingBoxOfCells(bestLeft.cells);
    const { tabPillRoi, paginationRoi } = buildRelativeRoisFromWarehouseGrid(leftBounds);

    return {
      width: imgW,
      height: imgH,
      layoutMode: 'full_window',
      cells,
      tabPillRoi,
      paginationRoi,
      modalBounds: modalBox,
    };
  }

  // Fallback: Cropped single-grid mode (Win+Shift+S / WeChat cropped warehouse panel or M×N slice)
  const fullGrid = detectBeigeGridInRegion(rgba, imgW, imgH, 0, 0, imgW, imgH);
  let rawCells: DetectedCellRect[];

  if (fullGrid.found && fullGrid.cells.length > 0) {
    rawCells = fullGrid.cells;
  } else if (imgW <= 180 && imgH <= 180 && aspect >= 0.72 && aspect <= 1.38) {
    rawCells = uniformGridCells(1, 1, 0);
  } else {
    const cols = 5;
    let rows = Math.max(1, Math.min(5, Math.round(cols / Math.max(0.2, aspect))));
    if (aspect >= 0.85 && aspect <= 1.18) {
      rows = 5;
    }
    rawCells = uniformGridCells(rows, cols, 0.005);
  }

  const gridBounds = boundingBoxOfCells(rawCells);
  const { tabPillRoi, paginationRoi } = buildRelativeRoisFromWarehouseGrid(gridBounds);

  const cells: GridCellSpec[] = rawCells.map((c, idx) => ({
    id: `cropped_${c.row}_${c.col}`,
    grid: 'cropped',
    row: c.row,
    col: c.col,
    slotIndex: idx,
    x: c.x,
    y: c.y,
    w: c.w,
    h: c.h,
  }));

  return {
    width: imgW,
    height: imgH,
    layoutMode: 'cropped_grid',
    cells,
    tabPillRoi,
    paginationRoi,
    modalBounds: modalBox,
  };
}

/**
 * Exact 1:1 port of `analyzeCellPixelStats` from `mhxy_helper.swift`.
 */
export function analyzeCellPixelStats(
  rgba: Uint8Array | Uint8ClampedArray,
  imgW: number,
  imgH: number,
  px: number,
  py: number,
  pw: number,
  ph: number,
): CellPixelStats {
  const ix0 = Math.max(0, Math.min(imgW - 1, px + Math.round(pw * 0.12)));
  const iy0 = Math.max(0, Math.min(imgH - 1, py + Math.round(ph * 0.12)));
  const ix1 = Math.max(ix0 + 1, Math.min(imgW, px + Math.round(pw * 0.88)));
  const iy1 = Math.max(iy0 + 1, Math.min(imgH, py + Math.round(ph * 0.88)));

  const cx = px + pw * 0.5;
  const cy = py + ph * 0.5;
  const minSide = Math.min(pw, ph);
  const orbR2 = minSide * 0.45 * (minSide * 0.45);
  const centerR2 = minSide * 0.34 * (minSide * 0.34);

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumL = 0;
  let sumR2 = 0;
  let sumG2 = 0;
  let sumB2 = 0;
  let sumL2 = 0;
  let count = 0;
  let orbPixels = 0;
  let blueOrbHits = 0;
  let deepBlueHits = 0;
  let cyanRingHits = 0;
  let centerPixels = 0;
  let whiteGlyphHits = 0;
  let warmHits = 0;
  let scrollPaperHits = 0;
  let greenRibbonHits = 0;

  const stride = imgW * 4;
  for (let y = iy0; y < iy1; y += 1) {
    const rowOff = y * stride;
    const dy = y - cy;
    for (let x = ix0; x < ix1; x += 1) {
      const off = rowOff + x * 4;
      const r = rgba[off];
      const g = rgba[off + 1];
      const b = rgba[off + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      sumR += r;
      sumG += g;
      sumB += b;
      sumL += luma;
      sumR2 += r * r;
      sumG2 += g * g;
      sumB2 += b * b;
      sumL2 += luma * luma;
      count += 1;

      if (r - b >= 35) warmHits += 1;
      if (r >= 155 && g >= 115 && b <= 140 && r - b >= 45) scrollPaperHits += 1;
      if (g >= 105 && g - r >= 12 && g - b >= 15) greenRibbonHits += 1;

      const dx = x - cx;
      const d2 = dx * dx + dy * dy;
      if (d2 <= orbR2) {
        orbPixels += 1;
        if (b >= 150 && b - r >= 45 && b >= g - 10) blueOrbHits += 1;
        if (b >= 175 && b - r >= 75) deepBlueHits += 1;
        if (g >= 155 && b >= 155 && g - r >= 30 && Math.abs(g - b) <= 35) {
          cyanRingHits += 1;
        }
      }
      if (d2 <= centerR2) {
        centerPixels += 1;
        if (r >= 165 && g >= 180 && b >= 200) whiteGlyphHits += 1;
      }
    }
  }

  // Detect outlined white stack-badge pixels in bottom-right corner [0.50..0.97, 0.60..0.97]
  const qx0 = Math.max(0, Math.min(imgW - 1, px + Math.round(pw * 0.50)));
  const qy0 = Math.max(0, Math.min(imgH - 1, py + Math.round(ph * 0.60)));
  const qx1 = Math.max(qx0 + 1, Math.min(imgW, px + Math.round(pw * 0.97)));
  const qy1 = Math.max(qy0 + 1, Math.min(imgH, py + Math.round(ph * 0.97)));
  let qtyOutlined = 0;
  let qtyWhite = 0;
  const qtyTotal = Math.max(1, (qx1 - qx0) * (qy1 - qy0));

  for (let y = qy0; y < qy1; y += 1) {
    const rowOff = y * stride;
    for (let x = qx0; x < qx1; x += 1) {
      const off = rowOff + x * 4;
      const r = rgba[off];
      const g = rgba[off + 1];
      const b = rgba[off + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      if (l >= 195 && sat <= 65) {
        qtyWhite += 1;
        const ny0 = Math.max(qy0, y - 3);
        const ny1 = Math.min(qy1 - 1, y + 3);
        const nx0 = Math.max(qx0, x - 3);
        const nx1 = Math.min(qx1 - 1, x + 3);
        let hasDark = false;
        outer: for (let yy = ny0; yy <= ny1; yy += 1) {
          const rOff = yy * stride;
          for (let xx = nx0; xx <= nx1; xx += 1) {
            const o2 = rOff + xx * 4;
            const r2 = rgba[o2];
            const g2 = rgba[o2 + 1];
            const b2 = rgba[o2 + 2];
            const l2 = 0.299 * r2 + 0.587 * g2 + 0.114 * b2;
            const isBrown = l2 <= 148 && r2 >= 75 && r2 - b2 >= 28 && g2 <= r2 + 10;
            if (l2 <= 90 || isBrown) {
              hasDark = true;
              break outer;
            }
          }
        }
        if (hasDark) qtyOutlined += 1;
      }
    }
  }

  const n = Math.max(1, count);
  const meanR = sumR / n;
  const meanG = sumG / n;
  const meanB = sumB / n;
  const meanL = sumL / n;
  const varR = Math.max(0, sumR2 / n - meanR * meanR);
  const varG = Math.max(0, sumG2 / n - meanG * meanG);
  const varB = Math.max(0, sumB2 / n - meanB * meanB);
  const varL = Math.max(0, sumL2 / n - meanL * meanL);
  const stdRgb = Math.sqrt((varR + varG + varB) / 3);
  const stdLuma = Math.sqrt(varL);

  const orbDen = Math.max(1, orbPixels);
  const centerDen = Math.max(1, centerPixels);

  return {
    meanR: round2(meanR),
    meanG: round2(meanG),
    meanB: round2(meanB),
    stdRgb: round2(stdRgb),
    stdLuma: round2(stdLuma),
    blueOrbRatio: round4(blueOrbHits / orbDen),
    deepBlueRatio: round4(deepBlueHits / orbDen),
    cyanRingRatio: round4(cyanRingHits / orbDen),
    whiteGlyphRatio: round4(whiteGlyphHits / centerDen),
    warmRatio: round4(warmHits / n),
    scrollPaperRatio: round4(scrollPaperHits / n),
    greenRibbonRatio: round4(greenRibbonHits / n),
    qtyWhiteRatio: round4(qtyWhite / qtyTotal),
    qtyOutlinedCount: qtyOutlined,
  };
}

export function isCellOccupied(
  stats: CellPixelStats,
  emptyStdRgb = 15.0,
  emptyStdLuma = 12.0,
): boolean {
  return stats.stdRgb >= emptyStdRgb || stats.stdLuma >= emptyStdLuma;
}

export function isNeidanOrbProfile(stats: CellPixelStats): boolean {
  return (
    stats.blueOrbRatio >= 0.72 &&
    stats.deepBlueRatio >= 0.59 &&
    stats.warmRatio <= 0.24 &&
    stats.whiteGlyphRatio >= 0.10
  );
}

export function isShoujueScrollProfile(stats: CellPixelStats): boolean {
  return (
    stats.scrollPaperRatio >= 0.33 &&
    stats.greenRibbonRatio >= 0.045 &&
    stats.blueOrbRatio <= 0.09
  );
}
