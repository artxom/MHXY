export type CanonicalCategory = '低级兽诀' | '低级内丹' | '法宝';
export type SquadSlot = 1 | 2 | 3 | 4 | 5;

export const CATEGORY_ORDER: readonly CanonicalCategory[] = [
  '低级兽诀',
  '低级内丹',
  '法宝',
];

export const CATEGORY_DISPLAY_NAMES: Record<CanonicalCategory, string> = {
  低级兽诀: '低级兽诀',
  低级内丹: '低级内丹',
  法宝: '法宝精华',
};

export const CATEGORY_SLUG: Record<CanonicalCategory, string> = {
  低级兽诀: 'shoujue',
  低级内丹: 'neidan',
  法宝: 'fabao',
};

export const LOW_SHOUJUE_ITEMS: readonly string[] = [
  '必杀', '连击', '强力', '突进', '偷袭',
  '法术暴击', '法术连击', '法术波动', '魔之心', '会心',
  '冥思', '吸血', '再生', '神佑复生', '招架',
  '反震', '神迹', '反击', '敏捷', '防御',
  '固法', '幸运', '迟钝', '雷属性吸收', '土属性吸收',
  '水属性吸收', '火属性吸收', '鬼魂', '驱鬼', '永恒',
  '精神集中', '雷击', '落岩', '水攻', '烈火',
  '隐身', '感知', '强壮', '毒', '协力',
  '跃进', '法术跃进', '先发', '法术招架', '协防',
];

export const LOW_NEIDAN_ITEMS: readonly string[] = [
  '迅敏', '狂怒', '阴伤', '连环', '勘破',
  '无畏', '愤恨', '奇袭', '焦渴', '静岳',
  '擅咒', '灵光', '灵身', '狙刺', '圣洁',
  '顺势', '矫健', '御法', '坚甲', '慧心',
  '自然', '护佑', '了然',
];

export const FABAO_JINGHUA_ITEMS: readonly string[] = [
  '碧玉葫芦·精华', '飞剑·精华', '风袋·精华', '附灵玉·精华', '九黎战鼓·精华',
  '盘龙壁·精华', '神行飞剑·精华', '汇灵盏·精华', '八阵旗·精华', '琉璃罩·精华',
  '九梵清莲·精华', '金甲仙衣·精华', '无相灵印·精华', '落雨金钱·精华', '招魂幡·精华',
  '醒神笔·精华', '两仪灵鼓·精华', '降魔斗篷·精华', '七宝玲珑灯·精华', '乾坤玄火塔·精华',
  '苍白纸人·精华', '无尘扇·精华', '无魂傀儡·精华', '番天印·精华', '惊魂铃·精华',
  '混元伞·精华', '捆仙绳·精华', '暴雨梨花·精华', '通灵号·精华', '无量经·精华',
  '安魂咒·精华', '玄武甲·精华', '朱雀盾·精华', '清心咒·精华',
];

export interface SquadAccountMeta {
  slot: SquadSlot;
  speed_label: string;
  role_label: string;
  sect: string;
  short_sect: string;
  character_name: string;
  short_label: string;
  display_name: string;
}

export const SQUAD_SLOTS: readonly SquadAccountMeta[] = [
  {
    slot: 1,
    speed_label: '一速',
    role_label: '封系',
    sect: '女儿村',
    short_sect: '女儿村',
    character_name: '长孙静',
    short_label: '1速女儿',
    display_name: '一速（封系）· 女儿村 长孙静',
  },
  {
    slot: 2,
    speed_label: '二速',
    role_label: '辅助',
    sect: '阴曹地府',
    short_sect: '地府',
    character_name: '喵千岁',
    short_label: '2速地府',
    display_name: '二速（辅助）· 地府 喵千岁',
  },
  {
    slot: 3,
    speed_label: '三速',
    role_label: '治疗',
    sect: '普陀山',
    short_sect: '普陀山',
    character_name: '神天兵',
    short_label: '3速普陀',
    display_name: '三速（治疗）· 普陀山 神天兵',
  },
  {
    slot: 4,
    speed_label: '四速',
    role_label: '物理',
    sect: '花果山',
    short_sect: '花果山',
    character_name: '龙太子',
    short_label: '4速花果',
    display_name: '四速（物理）· 花果山 龙太子',
  },
  {
    slot: 5,
    speed_label: '五速',
    role_label: '法系',
    sect: '魔王寨',
    short_sect: '魔王',
    character_name: '巨魔王',
    short_label: '5速魔王',
    display_name: '五速（法系）· 魔王 巨魔王',
  },
];

export interface CloudInventoryAccount extends SquadAccountMeta {
  updated_at: string | null;
  total_count: number;
  distinct_item_count: number;
  items: Record<CanonicalCategory, Record<string, number>>;
}

export interface CloudInventoryState {
  version: number;
  updated_at: string | null;
  total_items: number;
  accounts: Record<string, CloudInventoryAccount>;
}

const CATEGORY_ALIASES: Record<string, CanonicalCategory> = {
  低级兽诀: '低级兽诀',
  低级兽决: '低级兽诀',
  低级魔兽要诀: '低级兽诀',
  魔兽要诀: '低级兽诀',
  兽诀: '低级兽诀',
  兽决: '低级兽诀',
  shoujue: '低级兽诀',
  低级内丹: '低级内丹',
  内丹: '低级内丹',
  neidan: '低级内丹',
  法宝: '法宝',
  法宝精华: '法宝',
  fabao: '法宝',
};

export function compactKey(text: string): string {
  return text
    .trim()
    .replace(/兽决/g, '兽诀')
    .replace(/[\s·•・‧.。\-_]+/g, '');
}

const ITEM_LOOKUPS: Record<
  CanonicalCategory,
  { compact: Map<string, string>; base: Map<string, string> }
> = {
  低级兽诀: { compact: new Map(), base: new Map() },
  低级内丹: { compact: new Map(), base: new Map() },
  法宝: { compact: new Map(), base: new Map() },
};

const ALL_ITEMS_BY_CAT: Record<CanonicalCategory, readonly string[]> = {
  低级兽诀: LOW_SHOUJUE_ITEMS,
  低级内丹: LOW_NEIDAN_ITEMS,
  法宝: FABAO_JINGHUA_ITEMS,
};

for (const cat of CATEGORY_ORDER) {
  for (const item of ALL_ITEMS_BY_CAT[cat]) {
    ITEM_LOOKUPS[cat].compact.set(compactKey(item), item);
    if (cat === '法宝' && item.endsWith('·精华')) {
      ITEM_LOOKUPS[cat].base.set(compactKey(item.slice(0, -3)), item);
    }
  }
}

export function normalizeCategory(raw: unknown): CanonicalCategory | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[\s>〉》›»]+/g, '');
  if (!cleaned) return null;
  return CATEGORY_ALIASES[cleaned] ?? CATEGORY_ALIASES[cleaned.toLowerCase()] ?? null;
}

export function normalizeCanonicalItem(
  rawCategory: unknown,
  rawName: unknown,
): { category: CanonicalCategory; itemName: string } | null {
  const cat = normalizeCategory(rawCategory);
  if (!cat || typeof rawName !== 'string') return null;
  const key = compactKey(rawName);
  if (!key) return null;
  const bucket = ITEM_LOOKUPS[cat];
  const exact = bucket.compact.get(key);
  if (exact) return { category: cat, itemName: exact };
  if (cat === '法宝') {
    const base = bucket.base.get(key);
    if (base) return { category: cat, itemName: base };
    if (key.endsWith('精华')) {
      const stripped = bucket.base.get(key.slice(0, -2));
      if (stripped) return { category: cat, itemName: stripped };
    }
  }
  return null;
}

export function normalizeSlot(raw: unknown): SquadSlot | null {
  const n = Number(raw);
  if (n === 1 || n === 2 || n === 3 || n === 4 || n === 5) return n;
  return null;
}

export function createEmptyInventory(): CloudInventoryState {
  const accounts: Record<string, CloudInventoryAccount> = {};
  for (const meta of SQUAD_SLOTS) {
    accounts[String(meta.slot)] = {
      ...meta,
      updated_at: null,
      total_count: 0,
      distinct_item_count: 0,
      items: {
        低级兽诀: {},
        低级内丹: {},
        法宝: {},
      },
    };
  }
  return {
    version: 1,
    updated_at: null,
    total_items: 0,
    accounts,
  };
}

export function normalizeInventoryState(raw: unknown): CloudInventoryState {
  const base = createEmptyInventory();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.updated_at === 'string' && obj.updated_at.trim()) {
    base.updated_at = obj.updated_at.trim();
  }
  const rawAccounts = obj.accounts;
  if (!rawAccounts || typeof rawAccounts !== 'object') return base;

  let grandTotal = 0;
  for (const meta of SQUAD_SLOTS) {
    const slotKey = String(meta.slot);
    const src = (rawAccounts as Record<string, unknown>)[slotKey];
    const target = base.accounts[slotKey];
    if (!src || typeof src !== 'object') continue;
    const srcObj = src as Record<string, unknown>;
    if (typeof srcObj.updated_at === 'string' && srcObj.updated_at.trim()) {
      target.updated_at = srcObj.updated_at.trim();
    }
    const rawItems = srcObj.items;
    if (rawItems && typeof rawItems === 'object') {
      for (const [rawCat, rawBucket] of Object.entries(rawItems as Record<string, unknown>)) {
        const cat = normalizeCategory(rawCat);
        if (!cat || !rawBucket || typeof rawBucket !== 'object') continue;
        for (const [rawItem, rawQty] of Object.entries(rawBucket as Record<string, unknown>)) {
          const qty = Math.floor(Number(rawQty) || 0);
          if (qty <= 0) continue;
          const norm = normalizeCanonicalItem(cat, rawItem);
          const finalName = norm ? norm.itemName : rawItem.trim();
          if (!finalName || finalName === '法宝碎片') continue;
          target.items[cat][finalName] = (target.items[cat][finalName] ?? 0) + qty;
        }
      }
    }

    let accTotal = 0;
    let accDistinct = 0;
    for (const cat of CATEGORY_ORDER) {
      for (const qty of Object.values(target.items[cat])) {
        if (qty > 0) {
          accTotal += qty;
          accDistinct += 1;
        }
      }
    }
    target.total_count = accTotal;
    target.distinct_item_count = accDistinct;
    grandTotal += accTotal;
  }

  base.total_items = grandTotal;
  return base;
}

export function computeSellableMatches(
  vacancies: Array<Record<string, unknown>>,
  inventory: CloudInventoryState,
): Array<Record<string, unknown>> {
  const matches: Array<Record<string, unknown>> = [];
  const seen = new Set<string>();

  for (const vac of vacancies) {
    if (vac.is_vacant === false) continue;
    const cat = normalizeCategory(vac.category);
    const rawName = String(vac.item_name ?? '').trim();
    if (!cat || !rawName) continue;
    const norm = normalizeCanonicalItem(cat, rawName);
    const itemName = norm ? norm.itemName : rawName;
    const dedupeKey = `${cat}::${compactKey(itemName)}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const holders: Array<Record<string, unknown>> = [];
    for (const meta of SQUAD_SLOTS) {
      const acc = inventory.accounts[String(meta.slot)];
      if (!acc) continue;
      const bucket = acc.items[cat] ?? {};
      let qty = 0;
      for (const [ownedName, ownedQty] of Object.entries(bucket)) {
        if (ownedQty > 0 && compactKey(ownedName) === compactKey(itemName)) {
          qty += ownedQty;
        }
      }
      if (qty > 0) {
        holders.push({
          slot: meta.slot,
          speed_label: acc.speed_label,
          role_label: acc.role_label,
          sect: acc.sect,
          short_sect: acc.short_sect,
          character_name: acc.character_name,
          short_label: acc.short_label,
          quantity: qty,
        });
      }
    }

    if (holders.length > 0) {
      matches.push({
        category: cat,
        category_display: CATEGORY_DISPLAY_NAMES[cat],
        item_name: itemName,
        is_new: Boolean(vac.is_new),
        occupied_slots: Number(vac.occupied_slots ?? 0),
        empty_slots: Number(vac.empty_slots ?? 0),
        pagination_text: String(vac.pagination_text ?? ''),
        min_price: vac.min_price ?? null,
        max_price: vac.max_price ?? null,
        total_owned: holders.reduce((s, h) => s + Number(h.quantity ?? 0), 0),
        holders,
      });
    }
  }

  matches.sort((a, b) => {
    const newDiff = Number(Boolean(b.is_new)) - Number(Boolean(a.is_new));
    if (newDiff !== 0) return newDiff;
    const emptyDiff = Number(b.empty_slots ?? 0) - Number(a.empty_slots ?? 0);
    if (emptyDiff !== 0) return emptyDiff;
    return String(a.item_name ?? '').localeCompare(String(b.item_name ?? ''), 'zh-CN');
  });

  return matches;
}
