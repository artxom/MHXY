import type {
  AdjustInventoryItemInput,
  ApplyInventoryItemsInput,
  ClearInventoryInput,
  InventoryParseResult,
  SquadSlotNumber,
  StallCatalogDto,
  StallCategoryName,
  StallInventoryAccount,
  StallInventoryState,
  StallMonitorLatestResult,
  StallMonitorRuntimeStatus,
  StallSellableHolder,
  StallSellableMatch,
  StallVacancyHit,
} from '@shared/types';
import { SQUAD_INVENTORY_SLOTS, getSquadSlotMeta } from '@/assets/squad-backdrops';

// ============================================================================
// Canonical 102-Item Catalog Fallback (mirrors electron/services/stall-monitor)
// ============================================================================

export const CATEGORY_OPTIONS: Array<{
  value: StallCategoryName;
  label: string;
  count: number;
  note?: string;
}> = [
  { value: '低级兽诀', label: '低级兽诀', count: 45 },
  { value: '低级内丹', label: '低级内丹', count: 23 },
  { value: '法宝', label: '法宝精华', count: 34, note: '默认排除法宝碎片' },
];

export const CANONICAL_CATEGORIES: readonly StallCategoryName[] = [
  '低级兽诀',
  '低级内丹',
  '法宝',
];

const LOW_SHOUJUE_ITEMS: readonly string[] = [
  '必杀',
  '连击',
  '强力',
  '突进',
  '偷袭',
  '法术暴击',
  '法术连击',
  '法术波动',
  '魔之心',
  '会心',
  '冥思',
  '吸血',
  '再生',
  '神佑复生',
  '招架',
  '反震',
  '神迹',
  '反击',
  '敏捷',
  '防御',
  '固法',
  '幸运',
  '迟钝',
  '雷属性吸收',
  '土属性吸收',
  '水属性吸收',
  '火属性吸收',
  '鬼魂',
  '驱鬼',
  '永恒',
  '精神集中',
  '雷击',
  '落岩',
  '水攻',
  '烈火',
  '隐身',
  '感知',
  '强壮',
  '毒',
  '协力',
  '跃进',
  '法术跃进',
  '先发',
  '法术招架',
  '协防',
];

const LOW_NEIDAN_ITEMS: readonly string[] = [
  '迅敏',
  '狂怒',
  '阴伤',
  '连环',
  '勘破',
  '无畏',
  '愤恨',
  '奇袭',
  '焦渴',
  '静岳',
  '擅咒',
  '灵光',
  '灵身',
  '狙刺',
  '圣洁',
  '顺势',
  '矫健',
  '御法',
  '坚甲',
  '慧心',
  '自然',
  '护佑',
  '了然',
];

const FABAO_JINGHUA_ITEMS: readonly string[] = [
  '碧玉葫芦·精华',
  '飞剑·精华',
  '风袋·精华',
  '附灵玉·精华',
  '九黎战鼓·精华',
  '盘龙壁·精华',
  '神行飞剑·精华',
  '汇灵盏·精华',
  '八阵旗·精华',
  '琉璃罩·精华',
  '九梵清莲·精华',
  '金甲仙衣·精华',
  '无相灵印·精华',
  '落雨金钱·精华',
  '招魂幡·精华',
  '醒神笔·精华',
  '两仪灵鼓·精华',
  '降魔斗篷·精华',
  '七宝玲珑灯·精华',
  '乾坤玄火塔·精华',
  '苍白纸人·精华',
  '无尘扇·精华',
  '无魂傀儡·精华',
  '番天印·精华',
  '惊魂铃·精华',
  '混元伞·精华',
  '捆仙绳·精华',
  '暴雨梨花·精华',
  '通灵号·精华',
  '无量经·精华',
  '安魂咒·精华',
  '玄武甲·精华',
  '朱雀盾·精华',
  '清心咒·精华',
];

export const FALLBACK_STALL_CATALOG: StallCatalogDto = {
  totalItems:
    LOW_SHOUJUE_ITEMS.length + LOW_NEIDAN_ITEMS.length + FABAO_JINGHUA_ITEMS.length,
  categories: [
    {
      key: '低级兽诀',
      displayName: '低级兽诀',
      isStackable: false,
      items: [...LOW_SHOUJUE_ITEMS],
    },
    {
      key: '低级内丹',
      displayName: '低级内丹',
      isStackable: false,
      items: [...LOW_NEIDAN_ITEMS],
    },
    {
      key: '法宝',
      displayName: '法宝精华',
      isStackable: true,
      items: [...FABAO_JINGHUA_ITEMS],
    },
  ],
};

// ============================================================================
// Shared Normalization & Formatting Utilities
// ============================================================================

export function normalizeCategoryKey(category: string): StallCategoryName {
  const trimmed = category.trim();
  if (
    trimmed === '低级兽决' ||
    trimmed === '低级兽诀' ||
    trimmed === '兽诀' ||
    trimmed === '兽决'
  ) {
    return '低级兽诀';
  }
  if (trimmed === '低级内丹' || trimmed === '内丹') {
    return '低级内丹';
  }
  if (trimmed === '法宝' || trimmed === '法宝精华') {
    return '法宝';
  }
  return '低级兽诀';
}

export function formatCategoryDisplay(category: string): string {
  const key = normalizeCategoryKey(category);
  if (key === '法宝') return '法宝精华';
  return key;
}

export function compactItemNameKey(name: string): string {
  return name
    .trim()
    .replace(/兽决/g, '兽诀')
    .replace(/[\s·•・‧.。\-_]+/g, '');
}

export function formatPriceRange(hit: {
  category: string;
  occupiedSlots: number;
  minPrice: number | null;
  maxPrice: number | null;
}): string {
  const prefix = hit.category === '法宝' || hit.category === '法宝精华' ? '单价 ' : '';
  if (hit.occupiedSlots === 0 || (hit.minPrice === null && hit.maxPrice === null)) {
    return '暂无上架';
  }
  if (hit.minPrice !== null && hit.maxPrice !== null) {
    if (hit.minPrice === hit.maxPrice) {
      return `${prefix}${hit.minPrice.toLocaleString('zh-CN')}`;
    }
    return `${prefix}${hit.minPrice.toLocaleString('zh-CN')} ~ ${hit.maxPrice.toLocaleString('zh-CN')}`;
  }
  const single = hit.minPrice ?? hit.maxPrice;
  return single !== null ? `${prefix}${single.toLocaleString('zh-CN')}` : '暂无上架';
}

// ============================================================================
// Local Inventory & Cross-Match Helpers (used by Preview Mode + Optimistic Lookups)
// ============================================================================

export function createEmptyInventoryState(): StallInventoryState {
  const accounts = {} as Record<SquadSlotNumber, StallInventoryAccount>;
  for (const meta of SQUAD_INVENTORY_SLOTS) {
    accounts[meta.slot] = {
      slot: meta.slot,
      speedLabel: meta.speedLabel,
      roleLabel: meta.roleLabel,
      sect: meta.sect,
      shortSect: meta.shortSect,
      characterName: meta.characterName,
      shortLabel: meta.shortBadge.replace('·', ''),
      displayName: meta.displayTitle,
      updatedAt: null,
      items: {
        低级兽诀: {},
        低级内丹: {},
        法宝: {},
      },
      totalCount: 0,
      distinctItemCount: 0,
    };
  }
  return {
    inventoryPath: 'tools/stall-monitor/state/inventory.json',
    version: 1,
    updatedAt: null,
    totalItems: 0,
    accounts,
  };
}

export function recomputeInventoryTotals(state: StallInventoryState): StallInventoryState {
  let grandTotal = 0;
  const nextAccounts = {} as Record<SquadSlotNumber, StallInventoryAccount>;

  for (const slot of [1, 2, 3, 4, 5] as SquadSlotNumber[]) {
    const acc = state.accounts[slot];
    let totalCount = 0;
    let distinctItemCount = 0;
    const cleanItems: Record<StallCategoryName, Record<string, number>> = {
      低级兽诀: {},
      低级内丹: {},
      法宝: {},
    };

    for (const cat of CANONICAL_CATEGORIES) {
      const catMap = acc.items[cat] ?? {};
      for (const [name, rawQty] of Object.entries(catMap)) {
        const qty = Math.floor(Number(rawQty) || 0);
        if (qty > 0) {
          cleanItems[cat][name] = qty;
          totalCount += qty;
          distinctItemCount += 1;
        }
      }
    }

    grandTotal += totalCount;
    nextAccounts[slot] = {
      ...acc,
      items: cleanItems,
      totalCount,
      distinctItemCount,
    };
  }

  return {
    ...state,
    totalItems: grandTotal,
    accounts: nextAccounts,
  };
}

export function computeSellableMatchesLocal(
  vacancies: StallVacancyHit[],
  inventory: StallInventoryState,
): StallSellableMatch[] {
  const matches: StallSellableMatch[] = [];

  for (const hit of vacancies) {
    if (!hit.isVacant) continue;
    const cat = normalizeCategoryKey(hit.category);
    const targetCompact = compactItemNameKey(hit.itemName);

    const holders: StallSellableHolder[] = [];
    let totalOwned = 0;

    for (const slot of [1, 2, 3, 4, 5] as SquadSlotNumber[]) {
      const acc = inventory.accounts[slot];
      if (!acc) continue;
      const catItems = acc.items[cat] ?? {};
      let matchedQty = 0;
      for (const [ownedName, qty] of Object.entries(catItems)) {
        if (qty > 0 && compactItemNameKey(ownedName) === targetCompact) {
          matchedQty += qty;
        }
      }
      if (matchedQty > 0) {
        totalOwned += matchedQty;
        holders.push({
          slot,
          speedLabel: acc.speedLabel,
          roleLabel: acc.roleLabel,
          sect: acc.sect,
          shortSect: acc.shortSect,
          characterName: acc.characterName,
          shortLabel: acc.shortLabel,
          quantity: matchedQty,
        });
      }
    }

    if (holders.length > 0) {
      matches.push({
        category: cat,
        categoryDisplayName: formatCategoryDisplay(cat),
        itemName: hit.itemName,
        isNew: hit.isNew,
        occupiedSlots: hit.occupiedSlots,
        emptySlots: hit.emptySlots,
        paginationText: hit.paginationText,
        minPrice: hit.minPrice,
        maxPrice: hit.maxPrice,
        totalOwned,
        holders,
      });
    }
  }

  return matches;
}

export function applyInventoryItemsLocal(
  current: StallInventoryState,
  input: ApplyInventoryItemsInput,
): StallInventoryState {
  const nowIso = new Date().toISOString();
  const next = structuredClone(current);
  const acc = next.accounts[input.slot];

  if (input.mode === 'replace_slot') {
    acc.items = { 低级兽诀: {}, 低级内丹: {}, 法宝: {} };
  } else if (input.mode === 'replace_category') {
    const targetCat =
      input.category ??
      (input.items.length > 0 ? normalizeCategoryKey(input.items[0].category) : undefined);
    if (targetCat) {
      acc.items[targetCat] = {};
    }
  }

  for (const patch of input.items) {
    const cat = normalizeCategoryKey(patch.category);
    const qty = Math.floor(Number(patch.quantity) || 0);
    if (!patch.itemName.trim() || qty <= 0) continue;
    const prevQty = acc.items[cat][patch.itemName] ?? 0;
    acc.items[cat][patch.itemName] = prevQty + qty;
  }

  acc.updatedAt = nowIso;
  next.updatedAt = nowIso;
  return recomputeInventoryTotals(next);
}

export function adjustInventoryItemLocal(
  current: StallInventoryState,
  input: AdjustInventoryItemInput,
): StallInventoryState {
  const nowIso = new Date().toISOString();
  const next = structuredClone(current);
  const acc = next.accounts[input.slot];
  const cat = normalizeCategoryKey(input.category);
  const prevQty = acc.items[cat][input.itemName] ?? 0;
  const nextQty =
    input.quantity !== undefined
      ? Math.max(0, Math.floor(input.quantity))
      : Math.max(0, prevQty + Math.floor(input.delta ?? 0));

  if (nextQty <= 0) {
    delete acc.items[cat][input.itemName];
  } else {
    acc.items[cat][input.itemName] = nextQty;
  }

  acc.updatedAt = nowIso;
  next.updatedAt = nowIso;
  return recomputeInventoryTotals(next);
}

export function clearInventoryLocal(
  current: StallInventoryState,
  input: ClearInventoryInput,
): StallInventoryState {
  const nowIso = new Date().toISOString();
  const next = structuredClone(current);
  const acc = next.accounts[input.slot];
  if (input.category) {
    acc.items[normalizeCategoryKey(input.category)] = {};
  } else {
    acc.items = { 低级兽诀: {}, 低级内丹: {}, 法宝: {} };
  }
  acc.updatedAt = nowIso;
  next.updatedAt = nowIso;
  return recomputeInventoryTotals(next);
}

// ============================================================================
// Rich Browser Preview Mode Fixtures
// ============================================================================

export function createPreviewInventory(): StallInventoryState {
  const nowIso = new Date(Date.now() - 18 * 60_000).toISOString();
  const base = createEmptyInventoryState();
  base.updatedAt = nowIso;

  base.accounts[1].items = {
    低级兽诀: { 偷袭: 2, 迟钝: 1, 法术暴击: 1, 驱鬼: 2 },
    低级内丹: { 静岳: 2, 矫健: 1 },
    法宝: { '风袋·精华': 4, '清心咒·精华': 3 },
  };
  base.accounts[1].updatedAt = nowIso;

  base.accounts[2].items = {
    低级兽诀: { 神佑复生: 1, 防御: 2 },
    低级内丹: { 迅敏: 3, 狂怒: 1, 静岳: 1 },
    法宝: { '金甲仙衣·精华': 5, '碧玉葫芦·精华': 2 },
  };
  base.accounts[2].updatedAt = nowIso;

  base.accounts[3].items = {
    低级兽诀: { 再生: 2, 冥思: 1 },
    低级内丹: { 矫健: 2, 护佑: 1 },
    法宝: { '风袋·精华': 5, '九梵清莲·精华': 3, '降魔斗篷·精华': 2 },
  };
  base.accounts[3].updatedAt = nowIso;

  base.accounts[4].items = {
    低级兽诀: { 偷袭: 1, 必杀: 2, 连击: 1, 吸血: 1 },
    低级内丹: { 迅敏: 1, 连环: 2 },
    法宝: { '飞剑·精华': 6, '九黎战鼓·精华': 3 },
  };
  base.accounts[4].updatedAt = nowIso;

  base.accounts[5].items = {
    低级兽诀: { 魔之心: 2, 法术暴击: 1, 迟钝: 2 },
    低级内丹: { 灵光: 2, 擅咒: 1 },
    法宝: { '附灵玉·精华': 4, '风袋·精华': 2, '乾坤玄火塔·精华': 3 },
  };
  base.accounts[5].updatedAt = nowIso;

  return recomputeInventoryTotals(base);
}

export function createPreviewVacancies(): StallVacancyHit[] {
  return [
    {
      category: '低级兽诀',
      itemName: '偷袭',
      isVacant: true,
      occupiedSlots: 5,
      emptySlots: 3,
      paginationText: '1/1',
      minPrice: 6200,
      maxPrice: 7100,
      prices: [6200, 6450, 6600, 6800, 7100],
      isNew: true,
    },
    {
      category: '低级兽诀',
      itemName: '迟钝',
      isVacant: true,
      occupiedSlots: 4,
      emptySlots: 4,
      paginationText: '1/1',
      minPrice: 4365,
      maxPrice: 5980,
      prices: [4365, 5100, 5600, 5980],
      isNew: true,
    },
    {
      category: '低级兽诀',
      itemName: '必杀',
      isVacant: true,
      occupiedSlots: 6,
      emptySlots: 2,
      paginationText: '1/1',
      minPrice: 7800,
      maxPrice: 8900,
      prices: [7800, 8100, 8250, 8500, 8700, 8900],
      isNew: false,
    },
    {
      category: '低级兽诀',
      itemName: '感知',
      isVacant: true,
      occupiedSlots: 7,
      emptySlots: 1,
      paginationText: '1/1',
      minPrice: 4100,
      maxPrice: 4950,
      prices: [4100, 4300, 4500, 4600, 4700, 4850, 4950],
      isNew: false,
    },
    {
      category: '低级内丹',
      itemName: '迅敏',
      isVacant: true,
      occupiedSlots: 5,
      emptySlots: 3,
      paginationText: '1/1',
      minPrice: 3600,
      maxPrice: 4200,
      prices: [3600, 3800, 3950, 4100, 4200],
      isNew: true,
    },
    {
      category: '低级内丹',
      itemName: '矫健',
      isVacant: true,
      occupiedSlots: 6,
      emptySlots: 2,
      paginationText: '1/1',
      minPrice: 3100,
      maxPrice: 3550,
      prices: [3100, 3250, 3300, 3400, 3500, 3550],
      isNew: false,
    },
    {
      category: '法宝',
      itemName: '风袋·精华',
      isVacant: true,
      occupiedSlots: 3,
      emptySlots: 5,
      paginationText: '1/1',
      minPrice: 12800,
      maxPrice: 14500,
      prices: [12800, 13600, 14500],
      isNew: true,
    },
    {
      category: '法宝',
      itemName: '金甲仙衣·精华',
      isVacant: true,
      occupiedSlots: 6,
      emptySlots: 2,
      paginationText: '1/1',
      minPrice: 11200,
      maxPrice: 12600,
      prices: [11200, 11500, 11800, 12000, 12300, 12600],
      isNew: false,
    },
    {
      category: '法宝',
      itemName: '混元伞·精华',
      isVacant: true,
      occupiedSlots: 7,
      emptySlots: 1,
      paginationText: '1/1',
      minPrice: 9800,
      maxPrice: 10900,
      prices: [9800, 10000, 10200, 10400, 10500, 10700, 10900],
      isNew: false,
    },
  ];
}

export function createPreviewLatestResult(
  inventory: StallInventoryState,
): StallMonitorLatestResult {
  const vacancies = createPreviewVacancies();
  const sellableMatches = computeSellableMatchesLocal(vacancies, inventory);
  return {
    status: 'ok',
    scannedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    durationSeconds: 38.4,
    totalScanned: 102,
    vacantCount: vacancies.length,
    newCount: vacancies.filter((v) => v.isNew).length,
    vacancies,
    sellableMatches,
    notificationResults: [
      { channel: 'bark[0]', ok: true, statusCode: 200, detail: '预览示例已送达' },
      { channel: 'macos', ok: true, statusCode: null, detail: '桌面横幅提醒' },
    ],
    errorCode: null,
    errorMessage: null,
  };
}

export function createPreviewStatus(): StallMonitorRuntimeStatus {
  const now = Date.now();
  return {
    supported: true,
    platform: 'darwin',
    pollingActive: false,
    scanning: false,
    intervalMinutes: 30,
    startedAt: null,
    nextRunAt: null,
    lastRunAt: new Date(now - 4 * 60_000).toISOString(),
    lastError: null,
    recentLogs: [
      {
        id: 'preview-log-1',
        timestamp: new Date(now - 4 * 60_000 - 38_000).toISOString(),
        level: 'info',
        message: '[预览模式] 开始扫描本服摆摊第一页（低级兽诀 / 低级内丹 / 法宝精华）…',
      },
      {
        id: 'preview-log-2',
        timestamp: new Date(now - 4 * 60_000 - 21_000).toISOString(),
        level: 'success',
        message: '[低级兽诀] 偷袭 vacant=True (5/8, 空3位) · 命中五开库存：1速女儿×2、4速花果×1',
      },
      {
        id: 'preview-log-3',
        timestamp: new Date(now - 4 * 60_000 - 9_000).toISOString(),
        level: 'success',
        message: '[法宝精华] 风袋·精华 vacant=True (3/8, 空5位) · 命中五开库存：1速女儿×4、3速普陀×5、5速魔王×2',
      },
      {
        id: 'preview-log-4',
        timestamp: new Date(now - 4 * 60_000).toISOString(),
        level: 'info',
        message: '[预览模式] 扫描完成：102 项中发现 9 个空位，可立即上架出货 7 项。按 1-5 切换账号体验背景联动与库存编辑！',
      },
    ],
  };
}

function makeInlineIconSvgDataUrl(label: string, bgStart: string, bgEnd: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bgStart}"/>
        <stop offset="100%" stop-color="${bgEnd}"/>
      </linearGradient>
    </defs>
    <rect width="96" height="96" rx="14" fill="url(#g)"/>
    <rect x="6" y="6" width="84" height="84" rx="10" fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="2"/>
    <circle cx="48" cy="36" r="18" fill="rgba(255,255,255,0.22)"/>
    <text x="48" y="42" text-anchor="middle" fill="#ffffff" font-size="16" font-weight="bold" font-family="sans-serif">${label.slice(0, 2)}</text>
    <text x="48" y="76" text-anchor="middle" fill="rgba(255,255,255,0.9)" font-size="11" font-family="sans-serif">预览图标</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function createSimulatedParseResult(
  _imageDataUrl: string,
  categoryHint: 'auto' | StallCategoryName,
  includeBag: boolean,
): InventoryParseResult {
  const detected: StallCategoryName =
    categoryHint === 'auto' ? '低级内丹' : categoryHint;

  if (detected === '低级兽诀') {
    return {
      ok: true,
      imageWidth: 1707,
      imageHeight: 1067,
      layoutMode: 'full_window',
      detectedCategory: '低级兽诀',
      warehouseTabText: '兽·决',
      paginationText: '5/19',
      includeBag,
      elapsedMs: 312,
      cells: [
        {
          grid: 'warehouse',
          row: 0,
          col: 0,
          slotIndex: 0,
          occupied: true,
          category: '低级兽诀',
          itemName: '偷袭',
          quantity: 1,
          confidence: 0.97,
          status: 'matched',
          needsReview: false,
          rawOcrText: '偷袭',
          candidates: [{ category: '低级兽诀', itemName: '偷袭', confidence: 0.97 }],
          cropDataUrl: makeInlineIconSvgDataUrl('偷袭', '#f59e0b', '#b45309'),
        },
        {
          grid: 'warehouse',
          row: 0,
          col: 1,
          slotIndex: 1,
          occupied: true,
          category: '低级兽诀',
          itemName: '必杀',
          quantity: 1,
          confidence: 0.95,
          status: 'matched',
          needsReview: false,
          rawOcrText: '必杀',
          candidates: [{ category: '低级兽诀', itemName: '必杀', confidence: 0.95 }],
          cropDataUrl: makeInlineIconSvgDataUrl('必杀', '#ef4444', '#991b1b'),
        },
        {
          grid: 'warehouse',
          row: 1,
          col: 2,
          slotIndex: 7,
          occupied: true,
          category: '低级兽诀',
          itemName: '迟钝',
          quantity: 1,
          confidence: 0.64,
          status: 'low_confidence',
          needsReview: true,
          rawOcrText: '迟纯',
          candidates: [
            { category: '低级兽诀', itemName: '迟钝', confidence: 0.64 },
            { category: '低级兽诀', itemName: '敏捷', confidence: 0.31 },
            { category: '低级兽诀', itemName: '招架', confidence: 0.22 },
          ],
          cropDataUrl: makeInlineIconSvgDataUrl('迟钝', '#0ea5e9', '#0369a1'),
        },
      ],
      summary: [
        {
          category: '低级兽诀',
          itemName: '偷袭',
          quantity: 1,
          slotCount: 1,
          minConfidence: 0.97,
          avgConfidence: 0.97,
        },
        {
          category: '低级兽诀',
          itemName: '必杀',
          quantity: 1,
          slotCount: 1,
          minConfidence: 0.95,
          avgConfidence: 0.95,
        },
      ],
      stats: {
        totalCellsScanned: includeBag ? 50 : 25,
        occupiedCells: 3,
        matchedCells: 2,
        lowConfidenceCells: 1,
        unrecognizedCells: 0,
        ignoredCells: 0,
      },
      warnings: ['[预览模拟] 检测到 1 格低置信度兽诀 OCR，请在下方一键确认。'],
    };
  }

  if (detected === '法宝') {
    return {
      ok: true,
      imageWidth: 1707,
      imageHeight: 1067,
      layoutMode: 'full_window',
      detectedCategory: '法宝',
      warehouseTabText: '法·宝',
      paginationText: '8/19',
      includeBag,
      elapsedMs: 368,
      cells: [
        {
          grid: 'warehouse',
          row: 0,
          col: 0,
          slotIndex: 0,
          occupied: true,
          category: '法宝',
          itemName: '风袋·精华',
          quantity: 3,
          confidence: 0.94,
          status: 'matched',
          needsReview: false,
          rawQuantityText: '3',
          candidates: [{ category: '法宝', itemName: '风袋·精华', confidence: 0.94 }],
          cropDataUrl: makeInlineIconSvgDataUrl('风袋', '#06b6d4', '#0e7490'),
        },
        {
          grid: 'warehouse',
          row: 0,
          col: 2,
          slotIndex: 2,
          occupied: true,
          category: '法宝',
          itemName: '金甲仙衣·精华',
          quantity: 2,
          confidence: 0.61,
          status: 'low_confidence',
          needsReview: true,
          rawOcrText: '金甲',
          rawQuantityText: '2',
          candidates: [
            { category: '法宝', itemName: '金甲仙衣·精华', confidence: 0.61 },
            { category: '法宝', itemName: '玄武甲·精华', confidence: 0.44 },
            { category: '法宝', itemName: '降魔斗篷·精华', confidence: 0.31 },
          ],
          cropDataUrl: makeInlineIconSvgDataUrl('金甲', '#eab308', '#a16207'),
        },
        {
          grid: 'warehouse',
          row: 2,
          col: 1,
          slotIndex: 11,
          occupied: true,
          category: null,
          itemName: null,
          quantity: 18,
          confidence: 0.14,
          status: 'ignored_non_target',
          needsReview: false,
          rawOcrText: '法宝碎片',
          rawQuantityText: '18',
          ignoreReason: '黑名单物品：法宝碎片（默认排除）',
          candidates: [],
          cropDataUrl: makeInlineIconSvgDataUrl('碎片', '#64748b', '#334155'),
        },
      ],
      summary: [
        {
          category: '法宝',
          itemName: '风袋·精华',
          quantity: 3,
          slotCount: 1,
          minConfidence: 0.94,
          avgConfidence: 0.94,
        },
      ],
      stats: {
        totalCellsScanned: includeBag ? 50 : 25,
        occupiedCells: 3,
        matchedCells: 1,
        lowConfidenceCells: 1,
        unrecognizedCells: 0,
        ignoredCells: 1,
      },
      warnings: ['[预览模拟] 已自动忽略 1 格「法宝碎片」；1 格法宝精华待人工确认并可学习模板。'],
    };
  }

  // Default: 低级内丹
  return {
    ok: true,
    imageWidth: 1707,
    imageHeight: 1067,
    layoutMode: 'full_window',
    detectedCategory: '低级内丹',
    warehouseTabText: '内·丹',
    paginationText: '6/19',
    includeBag,
    elapsedMs: 345,
    cells: [
      {
        grid: 'warehouse',
        row: 0,
        col: 0,
        slotIndex: 0,
        occupied: true,
        category: '低级内丹',
        itemName: '迅敏',
        quantity: 1,
        confidence: 0.96,
        status: 'matched',
        needsReview: false,
        candidates: [{ category: '低级内丹', itemName: '迅敏', confidence: 0.96 }],
        cropDataUrl: makeInlineIconSvgDataUrl('迅敏', '#10b981', '#047857'),
      },
      {
        grid: 'warehouse',
        row: 0,
        col: 1,
        slotIndex: 1,
        occupied: true,
        category: '低级内丹',
        itemName: '迅敏',
        quantity: 1,
        confidence: 0.93,
        status: 'matched',
        needsReview: false,
        candidates: [{ category: '低级内丹', itemName: '迅敏', confidence: 0.93 }],
        cropDataUrl: makeInlineIconSvgDataUrl('迅敏', '#10b981', '#047857'),
      },
      {
        grid: 'warehouse',
        row: 0,
        col: 3,
        slotIndex: 3,
        occupied: true,
        category: '低级内丹',
        itemName: '矫健',
        quantity: 1,
        confidence: 0.91,
        status: 'matched',
        needsReview: false,
        candidates: [{ category: '低级内丹', itemName: '矫健', confidence: 0.91 }],
        cropDataUrl: makeInlineIconSvgDataUrl('矫健', '#3b82f6', '#1d4ed8'),
      },
      {
        grid: 'warehouse',
        row: 1,
        col: 4,
        slotIndex: 9,
        occupied: true,
        category: '低级内丹',
        itemName: '静岳',
        quantity: 1,
        confidence: 0.63,
        status: 'low_confidence',
        needsReview: true,
        rawOcrText: '静岳?',
        candidates: [
          { category: '低级内丹', itemName: '静岳', confidence: 0.63 },
          { category: '低级内丹', itemName: '灵光', confidence: 0.49 },
          { category: '低级内丹', itemName: '擅咒', confidence: 0.35 },
        ],
        cropDataUrl: makeInlineIconSvgDataUrl('静岳', '#8b5cf6', '#5b21b6'),
      },
      {
        grid: 'warehouse',
        row: 2,
        col: 0,
        slotIndex: 10,
        occupied: true,
        category: null,
        itemName: null,
        quantity: 1,
        confidence: 0.28,
        status: 'unrecognized',
        needsReview: true,
        rawOcrText: '',
        candidates: [
          { category: '低级内丹', itemName: '狂怒', confidence: 0.38 },
          { category: '低级内丹', itemName: '连环', confidence: 0.32 },
          { category: '低级内丹', itemName: '阴伤', confidence: 0.27 },
        ],
        cropDataUrl: makeInlineIconSvgDataUrl('未知', '#ec4899', '#9d174d'),
      },
      {
        grid: 'warehouse',
        row: 4,
        col: 0,
        slotIndex: 20,
        occupied: true,
        category: null,
        itemName: null,
        quantity: 10,
        confidence: 0.12,
        status: 'ignored_non_target',
        needsReview: false,
        rawQuantityText: '10',
        ignoreReason: '非低级内丹物品（检测到堆叠数量 ×10）',
        candidates: [],
        cropDataUrl: makeInlineIconSvgDataUrl('杂物', '#64748b', '#334155'),
      },
    ],
    summary: [
      {
        category: '低级内丹',
        itemName: '迅敏',
        quantity: 2,
        slotCount: 2,
        minConfidence: 0.93,
        avgConfidence: 0.945,
      },
      {
        category: '低级内丹',
        itemName: '矫健',
        quantity: 1,
        slotCount: 1,
        minConfidence: 0.91,
        avgConfidence: 0.91,
      },
    ],
    stats: {
      totalCellsScanned: includeBag ? 50 : 25,
      occupiedCells: 6,
      matchedCells: 3,
      lowConfidenceCells: 1,
      unrecognizedCells: 1,
      ignoredCells: 1,
    },
    warnings: ['[预览模拟] 2 个内丹格子置信度偏低，确认后勾选「记住此图标模板」下次即可自动识别。'],
  };
}

export function getSlotShortBadge(slot: SquadSlotNumber): string {
  return getSquadSlotMeta(slot).shortBadge;
}
