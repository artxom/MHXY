import { afterEach, describe, expect, it, vi } from 'vitest';
import { recalculateCbgGoldValuation } from '@/dashboard/CbgGoldTab';
import {
  resolveEffectivePageTotal,
  sortMarketItems,
} from '@/dashboard/MarketExplorer';
import { applyUpdatedInventoryToSnapshot } from '@/dashboard/bridgeClient';
import {
  createDemoCbgGoldSnapshot,
  createDemoSnapshot,
} from '@/dashboard/demoSnapshot';
import { fetchCbgGoldSnapshot } from '@/dashboard/snapshotClient';
import {
  analyzeCellPixelStats,
  detectAdaptiveGridLayout,
  isCellOccupied,
  isNeidanOrbProfile,
  isShoujueScrollProfile,
} from '@/dashboard/parser/gridDetector';
import {
  buildFabaoTemplateEntryFromRgba,
  buildNeidanTemplateEntryFromRgba,
  matchFabaoCell,
  matchNeidanCell,
} from '@/dashboard/parser/templateMatcher';
import {
  inferCategoryFromTabText,
  matchFabaoOcrTexts,
  matchShoujueOcrTexts,
  parseStackQuantity,
} from '@/dashboard/parser/textMatcher';
import type { PublicScanItem } from '@/dashboard/types';

// ============================================================================
// Helper: Synthetic MHXY Warehouse RGBA Renderer (Windows 16:9, iPhone 19.5:9, Crops)
// ============================================================================

function fillRect(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(imgW, Math.round(x + w));
  const y1 = Math.min(imgH, Math.round(y + h));
  for (let yy = y0; yy < y1; yy += 1) {
    const rowOff = yy * imgW * 4;
    for (let xx = x0; xx < x1; xx += 1) {
      const off = rowOff + xx * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = 255;
    }
  }
}

function drawSyntheticWarehouseScreen(opts: {
  width: number;
  height: number;
  modalX: number;
  modalY: number;
  modalW: number;
  modalH: number;
  drawDynamicIsland?: boolean;
  drawHomeIndicator?: boolean;
  rows?: number;
  cols?: number;
  dualPanel?: boolean;
}): Uint8ClampedArray {
  const { width, height, modalX, modalY, modalW, modalH } = opts;
  const rows = opts.rows ?? 5;
  const cols = opts.cols ?? 5;
  const dualPanel = opts.dualPanel ?? true;
  const rgba = new Uint8ClampedArray(width * height * 4);

  // Dark bluish-slate game world background outside modal
  fillRect(rgba, width, height, 0, 0, width, height, 28, 38, 52);

  // Warm cream/beige warehouse modal panel
  fillRect(rgba, width, height, modalX, modalY, modalW, modalH, 224, 204, 170);

  const drawGrid = (panelX: number, panelY: number, panelW: number, panelH: number) => {
    const gap = Math.max(6, Math.round(panelW * 0.025));
    const cellW = Math.floor((panelW - gap * (cols + 1)) / cols);
    const cellH = Math.floor((panelH - gap * (rows + 1)) / rows);
    const side = Math.min(cellW, cellH);

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const cx = Math.round(panelX + gap + c * (side + gap));
        const cy = Math.round(panelY + gap + r * (side + gap));
        // Darker warm-brown item slot interior (non-beige so gap projection isolates cells cleanly)
        fillRect(rgba, width, height, cx, cy, side, side, 138, 108, 78);
        // Put a glowing blue neidan orb inside cell (0,0) for pixel stats verification
        if (r === 0 && c === 0) {
          const midX = cx + side / 2;
          const midY = cy + side / 2;
          const rad = side * 0.46;
          for (let yy = cy; yy < cy + side; yy += 1) {
            for (let xx = cx; xx < cx + side; xx += 1) {
              const d2 = (xx - midX) ** 2 + (yy - midY) ** 2;
              if (d2 <= rad * rad) {
                const off = (yy * width + xx) * 4;
                const isGlyph = d2 <= (rad * 0.45) ** 2 && Math.abs(xx - midX) < side * 0.14;
                rgba[off] = isGlyph ? 172 : 42;
                rgba[off + 1] = isGlyph ? 205 : 120;
                rgba[off + 2] = 255;
                rgba[off + 3] = 255;
              }
            }
          }
        }
      }
    }
  };

  if (dualPanel) {
    const gridY = modalY + modalH * 0.18;
    const gridH = modalH * 0.68;
    const leftX = modalX + modalW * 0.04;
    const panelW = modalW * 0.44;
    const rightX = modalX + modalW * 0.52;
    drawGrid(leftX, gridY, panelW, gridH);
    drawGrid(rightX, gridY, panelW, gridH);
  } else {
    drawGrid(modalX, modalY, modalW, modalH);
  }

  // Simulate iPhone left Dynamic Island black pill + bottom white Home Indicator bar
  if (opts.drawDynamicIsland) {
    fillRect(rgba, width, height, 18, height * 0.36, 42, height * 0.28, 0, 0, 0);
  }
  if (opts.drawHomeIndicator) {
    fillRect(rgba, width, height, width * 0.34, height - 18, width * 0.32, 8, 250, 250, 250);
  }

  return rgba;
}

// ============================================================================
// 1. MarketExplorer Price & Page Sorting Tests
// ============================================================================

describe('MarketExplorer sorting (price & page_total)', () => {
  const sampleItems: PublicScanItem[] = [
    {
      category: '低级兽诀',
      category_display: '低级兽诀',
      item_name: '必杀',
      is_vacant: true,
      occupied_slots: 6,
      empty_slots: 2,
      page_current: 1,
      page_total: 1,
      pagination_text: '1/1',
      prices: [8200],
      min_price: 8200,
      max_price: 8900,
      stack_counts: [],
      is_new: true,
    },
    {
      category: '低级兽诀',
      category_display: '低级兽诀',
      item_name: '水属性吸收',
      is_vacant: false,
      occupied_slots: 8,
      empty_slots: 0,
      page_current: 1,
      page_total: 16,
      pagination_text: '1/16',
      prices: [1200],
      min_price: 1200,
      max_price: 1500,
      stack_counts: [],
      is_new: false,
    },
    {
      category: '低级兽诀',
      category_display: '低级兽诀',
      item_name: '落岩',
      is_vacant: false,
      occupied_slots: 8,
      empty_slots: 0,
      page_current: 1,
      page_total: null,
      pagination_text: '1/9',
      prices: [1200],
      min_price: 1200,
      max_price: 1400,
      stack_counts: [],
      is_new: false,
    },
    {
      category: '法宝',
      category_display: '法宝精华',
      item_name: '飞剑·精华',
      is_vacant: true,
      occupied_slots: 0,
      empty_slots: 8,
      page_current: 0,
      page_total: 0,
      pagination_text: '0/0',
      prices: [],
      min_price: null,
      max_price: null,
      stack_counts: [],
      is_new: false,
    },
  ];

  it('extracts effective page total from pagination_text when page_total is null', () => {
    expect(resolveEffectivePageTotal(sampleItems[2])).toBe(9);
    expect(resolveEffectivePageTotal(sampleItems[3])).toBe(0);
  });

  it('sorts cheapest first (price_asc), tie-breaking by most crowded pages, pushing null prices last', () => {
    const sorted = sortMarketItems(sampleItems, 'price_asc');
    expect(sorted.map((x) => x.item_name)).toEqual([
      '水属性吸收', // 1200, 16 pages
      '落岩', // 1200, 9 pages
      '必杀', // 8200, 1 page
      '飞剑·精华', // null price -> last
    ]);
  });

  it('sorts most crowded pages first (pages_desc) so hardest-to-sell items float to top', () => {
    const sorted = sortMarketItems(sampleItems, 'pages_desc');
    expect(sorted.map((x) => x.item_name)).toEqual([
      '水属性吸收', // 16 pages
      '落岩', // 9 pages
      '必杀', // 1 page
      '飞剑·精华', // 0 pages
    ]);
  });

  it('sorts fewest pages first (pages_asc) for easiest-to-sell items', () => {
    const sorted = sortMarketItems(sampleItems, 'pages_asc');
    expect(sorted.map((x) => x.item_name)).toEqual([
      '飞剑·精华', // 0 pages
      '必杀', // 1 page
      '落岩', // 9 pages
      '水属性吸收', // 16 pages
    ]);
  });
});

// ============================================================================
// 2. Adaptive Multi-Device Grid Detector Tests (Windows 16:9, iPhone 19.5:9, Crops)
// ============================================================================

describe('detectAdaptiveGridLayout across Windows 16:9, iPhone 19.5:9, and cropped grids', () => {
  it('detects both 5x5 warehouse & bag panels on Windows 16:9 PC Desktop screenshot', () => {
    const w = 1280;
    const h = 720;
    const rgba = drawSyntheticWarehouseScreen({
      width: w,
      height: h,
      modalX: Math.round(w * 0.11),
      modalY: Math.round(h * 0.10),
      modalW: Math.round(w * 0.78),
      modalH: Math.round(h * 0.80),
      dualPanel: true,
    });

    const layout = detectAdaptiveGridLayout(rgba, w, h, { includeBag: true });
    expect(layout.layoutMode).toBe('full_window');
    expect(layout.cells.filter((c) => c.grid === 'warehouse')).toHaveLength(25);
    expect(layout.cells.filter((c) => c.grid === 'bag')).toHaveLength(25);
    expect(layout.tabPillRoi).not.toBeNull();
    expect(layout.paginationRoi).not.toBeNull();

    // Verify cell (0,0) blue neidan orb pixel stats
    const first = layout.cells[0];
    const stats = analyzeCellPixelStats(
      rgba,
      w,
      h,
      Math.floor(first.x * w),
      Math.floor(first.y * h),
      Math.round(first.w * w),
      Math.round(first.h * h),
    );
    expect(isCellOccupied(stats)).toBe(true);
    expect(isNeidanOrbProfile(stats)).toBe(true);
    expect(isShoujueScrollProfile(stats)).toBe(false);
  });

  it('detects 5x5 warehouse grid on iPhone 19.5:9 landscape full-screen with Dynamic Island & side margins', () => {
    const w = 1560; // 2340 scaled
    const h = 720; // 1080 scaled (~19.5:9 aspect = 2.167)
    const rgba = drawSyntheticWarehouseScreen({
      width: w,
      height: h,
      modalX: Math.round(w * 0.18),
      modalY: Math.round(h * 0.08),
      modalW: Math.round(w * 0.64),
      modalH: Math.round(h * 0.82),
      drawDynamicIsland: true,
      drawHomeIndicator: true,
      dualPanel: true,
    });

    const layout = detectAdaptiveGridLayout(rgba, w, h, { includeBag: false });
    expect(layout.layoutMode).toBe('full_window');
    expect(layout.cells.filter((c) => c.grid === 'warehouse')).toHaveLength(25);
    expect(layout.modalBounds).not.toBeNull();
    expect(layout.modalBounds!.x).toBeGreaterThan(0.12);
    expect(layout.tabPillRoi).not.toBeNull();
  });

  it('detects cropped 3x5 Windows Win+Shift+S warehouse grid slice', () => {
    const w = 520;
    const h = 320;
    const rgba = drawSyntheticWarehouseScreen({
      width: w,
      height: h,
      modalX: 0,
      modalY: 0,
      modalW: w,
      modalH: h,
      rows: 3,
      cols: 5,
      dualPanel: false,
    });

    const layout = detectAdaptiveGridLayout(rgba, w, h);
    expect(layout.layoutMode).toBe('cropped_grid');
    expect(layout.cells).toHaveLength(15);
  });
});

// ============================================================================
// 3. Template Matcher & OCR Text Matcher Tests
// ============================================================================

describe('templateMatcher & textMatcher', () => {
  it('scores identical Neidan and Fabao patches near 1.0', () => {
    const size = 72;
    const orbRgba = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const off = (y * size + x) * 4;
        const dx = x - size / 2;
        const dy = y - size / 2;
        const r2 = dx * dx + dy * dy;
        const inOrb = r2 <= (size * 0.42) ** 2;
        const isRing = r2 > 140 && r2 < 260;
        orbRgba[off] = inOrb ? (isRing ? 240 : 40) : 138;
        orbRgba[off + 1] = inOrb ? (isRing ? 245 : 115) : 108;
        orbRgba[off + 2] = inOrb ? 245 : 78;
        orbRgba[off + 3] = 255;
      }
    }

    const nTmpl = buildNeidanTemplateEntryFromRgba('迅敏', 'official', orbRgba, size, size);
    const nMatches = matchNeidanCell(orbRgba, size, size, [nTmpl], 3);
    expect(nMatches[0]?.itemName).toBe('迅敏');
    expect(nMatches[0]?.confidence).toBeGreaterThan(0.95);

    const fTmpl = buildFabaoTemplateEntryFromRgba('风袋·精华', 'official', orbRgba, size, size);
    const fMatches = matchFabaoCell(orbRgba, size, size, [fTmpl], 3);
    expect(fMatches[0]?.itemName).toBe('风袋·精华');
    expect(fMatches[0]?.confidence).toBeGreaterThan(0.95);
  });

  it('corrects known OCR confusions for 低级兽诀, rejects 法宝碎片, and parses quantities', () => {
    expect(matchShoujueOcrTexts(['偷袋'], []).candidates[0]?.itemName).toBe('偷袭');
    expect(matchShoujueOcrTexts(['国法'], []).candidates[0]?.itemName).toBe('固法');
    expect(matchShoujueOcrTexts(['法术暴市'], []).candidates[0]?.itemName).toBe('法术暴击');

    expect(matchFabaoOcrTexts(['法宝碎片'], []).isSuipian).toBe(true);
    expect(matchFabaoOcrTexts(['风袋'], []).candidates[0]?.itemName).toBe('风袋·精华');

    expect(inferCategoryFromTabText('兽·决 V')).toBe('低级兽诀');
    expect(inferCategoryFromTabText('法术波动')).toBeNull();
    expect(parseStackQuantity(['12']).value).toBe(12);
    expect(parseStackQuantity(['abc']).value).toBeNull();
  });
});

// ============================================================================
// 4. Bridge Live Sellable Match Recomputation Test
// ============================================================================

describe('applyUpdatedInventoryToSnapshot', () => {
  it('recomputes sellable_matches immediately when inventory changes', () => {
    const snap = createDemoSnapshot();
    const initialCount = snap.sellable_matches.length;
    expect(initialCount).toBeGreaterThan(0);

    // Clear all 5 accounts -> sellable_matches should drop immediately to 0
    const clearedInv = structuredClone(snap.inventory);
    clearedInv.total_items = 0;
    for (const slot of ['1', '2', '3', '4', '5']) {
      clearedInv.accounts[slot].items = { 低级兽诀: {}, 低级内丹: {}, 法宝: {} };
      clearedInv.accounts[slot].total_count = 0;
      clearedInv.accounts[slot].distinct_item_count = 0;
    }

    const updated = applyUpdatedInventoryToSnapshot(snap, clearedInv);
    expect(updated.sellable_matches).toHaveLength(0);
    expect(updated.inventory.total_items).toBe(0);
  });
});

// ============================================================================
// 5. CBG Gold Local Price Simulator Valuation & 3-Tier Snapshot Fallback Tests
// ============================================================================

describe('recalculateCbgGoldValuation (parity with cbg_gold_valuation.py)', () => {
  it('computes exact after-tax gold, frozen gold, ratios, and threshold matching contract #8', () => {
    const demo = createDemoCbgGoldSnapshot();

    // Item listing (69级, ¥3100, raw_gold=680k, 112 tradable 神兜兜, temp_locked/bound ignored)
    const itemVal = recalculateCbgGoldValuation(
      demo.listings[0],
      37_000,
      27_000,
      0.09,
      demo.alert_thresholds,
    );
    expect(itemVal.shendoudou_gold_after_tax).toBe(3_771_040);
    expect(itemVal.item_gold_after_tax).toBe(3_771_040);
    expect(itemVal.total_effective_gold).toBe(4_451_040);
    expect(itemVal.frozen_gold).toBe(0);
    expect(itemVal.unfrozen_raw_gold).toBe(680_000);
    expect(itemVal.immediately_usable_gold).toBe(4_451_040);
    expect(itemVal.total_ratio).toBe(1435.8);
    expect(itemVal.usable_ratio).toBe(1435.8);
    expect(itemVal.applied_threshold).toBe(1200);
    expect(itemVal.meets_threshold).toBe(true);

    // Gold listing with frozen gold (69级, ¥6200, raw_gold=8.4M -> cap=69^2*100+6200*1000=6,676,100)
    const goldVal = recalculateCbgGoldValuation(
      demo.listings[2],
      37_000,
      27_000,
      0.09,
      demo.alert_thresholds,
    );
    expect(goldVal.frozen_gold).toBe(1_723_900);
    expect(goldVal.unfrozen_raw_gold).toBe(6_676_100);
    expect(goldVal.immediately_usable_gold).toBe(6_676_100);
    expect(goldVal.total_ratio).toBe(1354.8);
    expect(goldVal.usable_ratio).toBe(1076.8);
    expect(goldVal.applied_threshold).toBe(1400);
    expect(goldVal.meets_threshold).toBe(false);
  });

  it('avoids float drift on non-0.09 tax rates, preserves negative raw_gold, and enforces price_rmb > 0', () => {
    const demo = createDemoCbgGoldSnapshot();

    // Non-0.09 tax rate: 100 * (1 - 0.07) must equal 93, not 92 from IEEE-754 0.9299999999999999
    const taxListing = structuredClone(demo.listings[0]);
    taxListing.assets.shendoudou_tradable = 1;
    taxListing.assets.baoshichui_tradable = 0;
    taxListing.assets.raw_gold = 0;
    const taxVal = recalculateCbgGoldValuation(taxListing, 100, 0, 0.07, {
      item_ratio_threshold: 0,
      gold_ratio_threshold: 0,
    });
    expect(taxVal.shendoudou_gold_after_tax).toBe(93);
    expect(taxVal.item_gold_after_tax).toBe(93);

    // Negative raw_gold preserved in total_effective_gold & immediately_usable_gold; frozen/unfrozen clamped >= 0
    const negListing = structuredClone(demo.listings[2]);
    negListing.assets.raw_gold = -50_000;
    negListing.assets.shendoudou_tradable = 0;
    negListing.assets.baoshichui_tradable = 0;
    negListing.price_rmb = 1000;
    const negVal = recalculateCbgGoldValuation(negListing, 37_000, 27_000, 0.09, {
      item_ratio_threshold: 1200,
      gold_ratio_threshold: 1400,
    });
    expect(negVal.frozen_gold).toBe(0);
    expect(negVal.unfrozen_raw_gold).toBe(0);
    expect(negVal.total_effective_gold).toBe(-50_000);
    expect(negVal.immediately_usable_gold).toBe(-50_000);
    expect(negVal.total_ratio).toBe(-50);
    expect(negVal.usable_ratio).toBe(-50);
    expect(negVal.meets_threshold).toBe(false);

    // Zero price_rmb must never meet threshold even if threshold is 0
    const zeroPriceListing = structuredClone(demo.listings[0]);
    zeroPriceListing.price_rmb = 0;
    const zeroVal = recalculateCbgGoldValuation(zeroPriceListing, 37_000, 27_000, 0.09, {
      item_ratio_threshold: 0,
      gold_ratio_threshold: 0,
    });
    expect(zeroVal.total_ratio).toBe(0);
    expect(zeroVal.usable_ratio).toBe(0);
    expect(zeroVal.meets_threshold).toBe(false);
  });
});

describe('fetchCbgGoldSnapshot 3-tier resilient fallback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const testCoords = {
    owner: 'artxom',
    repo: 'MHXY',
    branch: 'cbg-gold-data',
    path: 'cbg-gold.json',
  };

  it('uses Cloudflare Worker /api/cbg-gold first and handles initialized:false gracefully', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          initialized: false,
          snapshot: null,
          sha: null,
          fetchedAt: '2026-12-29T12:00:00Z',
        }),
        { status: 200 },
      ),
    );

    const res = await fetchCbgGoldSnapshot({
      coords: testCoords,
      bridgeUrl: 'https://mhxy-api.example.com',
    });
    expect(res.initialized).toBe(false);
    expect(res.snapshot).toBeNull();
    expect(res.channel).toBe('bridge_worker');
  });

  it('falls back Worker -> GitHub Contents API -> raw.githubusercontent.com and handles 404 as uninitialized', async () => {
    const demo = createDemoCbgGoldSnapshot();
    const calls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push(url);
      if (url.includes('/api/cbg-gold')) {
        return new Response('worker error', { status: 502 });
      }
      if (url.includes('api.github.com')) {
        return new Response('rate limit', { status: 403 });
      }
      if (url.includes('raw.githubusercontent.com')) {
        return new Response(JSON.stringify(demo), { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const okRes = await fetchCbgGoldSnapshot({
      coords: testCoords,
      bridgeUrl: 'https://mhxy-api.example.com',
      bypassEtag: true,
    });
    expect(okRes.initialized).toBe(true);
    expect(okRes.channel).toBe('github_raw');
    expect(okRes.snapshot?.server.server_id).toBe(213);
    expect(calls).toHaveLength(3);

    // 404 on GitHub API returns uninitialized cleanly without throwing
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 }),
    );
    const missingRes = await fetchCbgGoldSnapshot({
      coords: testCoords,
      bypassEtag: true,
    });
    expect(missingRes.initialized).toBe(false);
    expect(missingRes.snapshot).toBeNull();
    expect(missingRes.channel).toBe('github_api');
  });
});
